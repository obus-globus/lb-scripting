// LB heavy-mode glue extension (web). The thin layer wiring VS Code's command/UI
// to the SHARED @lb-ide/core pipeline - it consumes core, never reimplements it.
// Brings the heavy editor to parity with the lean editor's in-client dev features:
// build-and-run, hot-reload, a REPL, a live-log stream, and build-and-debug
// (GraalJS inspector on :9229) - all over the @lb-ide/core bridge (HTTP or WS).
import * as vscode from "vscode";
import * as esbuild from "esbuild-wasm";
import { runBuild, DEFAULT_BUILD } from "@lb-ide/core/build";
import { createBridge } from "@lb-ide/core/bridge";

const BUILD_FILE = "lbbuild.config.json"; // per-project build config (matches the lean editor)
const assetUri = (context, name) => vscode.Uri.joinPath(context.extensionUri, "dist", name);
const dec = new TextDecoder();

let esbuildReady = null;
async function initEsbuild(context) {
  if (!esbuildReady) {
    esbuildReady = (async () => {
      const wasmBytes = await vscode.workspace.fs.readFile(assetUri(context, "esbuild.wasm"));
      await esbuild.initialize({ wasmModule: await WebAssembly.compile(wasmBytes), worker: false });
    })();
  }
  return esbuildReady;
}
async function readAsset(context, name) { return dec.decode(await vscode.workspace.fs.readFile(assetUri(context, name))); }

// Recursively read the workspace's buildable sources into a { relpath → content } map.
async function readWorkspaceFiles(root) {
  const files = {};
  async function walk(dir, prefix) {
    for (const [name, type] of await vscode.workspace.fs.readDirectory(dir)) {
      if (name === "node_modules" || name.startsWith(".")) continue;
      const uri = vscode.Uri.joinPath(dir, name);
      const rel = prefix ? prefix + "/" + name : name;
      if (type === vscode.FileType.Directory) { await walk(uri, rel); continue; }
      if (name.endsWith(".d.ts")) continue;            // typings aren't build inputs
      if (/\.(ts|js|json)$/.test(name)) files[rel] = dec.decode(await vscode.workspace.fs.readFile(uri));
    }
  }
  await walk(root, "");
  return files;
}

// The shared ScriptManager bridge (base/token from lb.hostBase/hostToken; lb-fs
// injects the resolved absolute base). Memoized by {base,token} so commands +
// hot-reload reuse ONE connection (a WS bridge opens a socket; a fresh bridge per
// call would leak sockets). null when no host is configured.
let _bridge = null, _bridgeKey = "";
function getBridge() {
  const cfg = vscode.workspace.getConfiguration("lb");
  const base = cfg.get("hostBase", ""), token = cfg.get("hostToken", "");
  if (!base) return null;
  const key = base + "\u0000" + token;
  if (key !== _bridgeKey) { try { _bridge && _bridge.close && _bridge.close(); } catch { /* */ } _bridge = createBridge({ base, token }); _bridgeKey = key; }
  return _bridge;
}
let hotTimer = null;

// Build the workspace to a single .mjs via @lb-ide/core (shared by run/hot-reload/debug).
// `debug` forces an inline source map so the client inspector can bind TS breakpoints.
async function buildWorkspace(context, ch, { debug = false } = {}) {
  const folders = vscode.workspace.workspaceFolders;
  if (!folders || !folders.length) throw new Error("no workspace folder open");
  const [files] = await Promise.all([readWorkspaceFiles(folders[0].uri), initEsbuild(context)]);
  let projCfg = {};
  if (BUILD_FILE in files) { try { projCfg = JSON.parse(files[BUILD_FILE]); } catch (e) { throw new Error(`${BUILD_FILE}: ${e.message}`); } }
  delete files[BUILD_FILE];
  const bcfg = { ...DEFAULT_BUILD, ...projCfg };
  let injectBundle = "";
  if (bcfg.inlineLbInject !== false && Object.values(files).some((c) => /from\s+["']lb-inject["']/.test(c))) injectBundle = await readAsset(context, "lb-inject-bundled.js");
  const built = await runBuild({ esbuild, files, cfg: bcfg, injectBundle, debug });
  ch.appendLine(`built ${built.name} - ${built.code.length} bytes` + (debug ? " (inline source map)" : ""));
  return built;
}

// Write .vscode/launch.json with an attach config to the GraalJS inspector. The
// sourceMapPathOverrides maps the inline map's `vfs:<rel>` sources back to the
// workspace's .ts/.js files so editor breakpoints bind to source, not compiled JS.
async function writeDebugAttachConfig(folderUri, port, ch) {
  const config = {
    version: "0.2.0",
    configurations: [{
      type: "node", request: "attach", name: `LB: Attach to client (:${port})`,
      address: "localhost", port, continueOnAttach: true, sourceMaps: true,
      // esbuild emits sources as "vfs:<relpath>" (the build plugin's vfs namespace);
      // ${workspaceFolder} is the lbfs:// project root, so this lands on the editor files.
      sourceMapPathOverrides: { "vfs:*": "${workspaceFolder}/*" },
    }],
  };
  const uri = vscode.Uri.joinPath(folderUri, ".vscode", "launch.json");
  try {
    await vscode.workspace.fs.writeFile(uri, new TextEncoder().encode(JSON.stringify(config, null, 2)));
    ch.appendLine("wrote " + uri.toString() + " (attach :" + port + ", sourceMapPathOverrides vfs:* → workspace)");
  } catch (e) { ch.appendLine("could not write launch.json: " + (e && e.message || e)); }
}

// Build + load into the client. `debug` loads with the GraalJS inspector.
async function buildAndLoad(context, ch, { debug = false, quiet = false } = {}) {
  let built;
  try { built = await buildWorkspace(context, ch, { debug }); }
  catch (e) {
    const errs = (e && e.errors) || [];
    if (errs.length) for (const er of errs) ch.appendLine("✗ " + (er.location ? er.location.file + ": " : "") + er.text);
    ch.appendLine("build failed: " + (e && (e.stack || e.message) || e));
    if (!quiet) vscode.window.showErrorMessage("LB build failed: " + (errs.length ? errs[0].text : (e && e.message || e)));
    return;
  }
  const bridge = getBridge();
  if (!bridge) { if (!quiet) vscode.window.showInformationMessage(`LB: built ${built.name} (${built.code.length} bytes; no host configured)`); return; }
  try {
    const res = await bridge.load({ name: built.name.replace(/\.mjs$/, ""), mjs: built.code, debug, userGesture: true });
    ch.appendLine("host load → " + JSON.stringify(res));
    if (debug && res && res.debugPort) {
      // Auto-configure a VS Code attach so editor breakpoints bind to the TS source
      // (the .mjs carries an inline map; the override maps its sources to the workspace).
      // We WRITE the attach config but don't auto-start it: vscode-web's browser
      // ext-host has no node debug adapter (startDebugging would pop "debug type
      // 'node' is not supported"). The user starts "LB: Attach to client" from the
      // Run & Debug view in a client that has a CDP/node adapter (the GraalJS inspector).
      const folders = vscode.workspace.workspaceFolders;
      if (folders && folders.length) await writeDebugAttachConfig(folders[0].uri, res.debugPort, ch);
      if (!quiet) vscode.window.showInformationMessage(`LB: loaded ${built.name} with inspector on :${res.debugPort}. Wrote .vscode/launch.json ("LB: Attach to client") mapping breakpoints to your .ts. Start it from Run & Debug — the attach→breakpoint loop needs a real client (GraalJS inspector); vscode-web has no debug adapter.`);
    } else if (!quiet) {
      vscode.window.showInformationMessage(`LB: loaded ${built.name} → ${JSON.stringify(res)}`);
    }
  } catch (e) { ch.appendLine("host load failed: " + (e && e.message || e)); if (!quiet) vscode.window.showErrorMessage("LB load failed: " + (e && e.message || e)); }
}

// A fresh project id (matches the lean editor's charset + the lbfs:// authority /
// server-side sanitizers: [a-zA-Z0-9_-]). No Date.now collisions worth guarding here.
const uid = () => "p-" + Math.random().toString(36).slice(2, 10) + Date.now().toString(36);

// Bundled template categories (default-ts/plain-js/inject-ts/lb-ide-host), staged
// into the extension by build.mjs — the same generated templates.json the lean editor
// bakes in. Cached after first read.
let _bundledCats = null;
async function bundledCategories(context) {
  if (!_bundledCats) { try { _bundledCats = (JSON.parse(await readAsset(context, "templates.json")).categories) || []; } catch { _bundledCats = []; } }
  return _bundledCats;
}
// Merge the user's saved templates (from the bridge) over the bundled ones, same
// precedence as the lean editor's mergedCategories (a user template shadows a bundled
// one with the same id).
function mergeCategories(bundled, userTemplates) {
  const out = bundled.map((c) => ({ ...c, _origin: "bundled" }));
  const byId = new Map(out.map((c, i) => [c.id, i]));
  for (const t of userTemplates || []) {
    if (!t || !t.id || !t.base || !t.base.files) continue;               // skip malformed docs
    const aux = (t.aux && typeof t.aux === "object" && !Array.isArray(t.aux)) ? t.aux : {};
    const entry = { ...t, examples: t.examples || [], aux, _origin: t.origin || "user" };
    if (byId.has(t.id)) out[byId.get(t.id)] = entry; else { byId.set(t.id, out.length); out.push(entry); }
  }
  return out;
}
// Reconstruct a project doc from a chosen category (+ optional example), mirroring the
// lean editor's createProject: files = template source ∪ aux; the extra lean fields
// (aux paths, openTabs, active) are included so a heavy-created project opens cleanly
// in the lean editor too.
function makeProject(cat, ex, name) {
  const srcFiles = ex ? ex.files : cat.base.files;
  const files = { ...JSON.parse(JSON.stringify(srcFiles)), ...JSON.parse(JSON.stringify(cat.aux || {})) };
  const entry = "main.ts" in srcFiles ? "main.ts" : "main.js" in srcFiles ? "main.js" : Object.keys(srcFiles)[0];
  return { id: uid(), name, templateId: cat.id, files, aux: Object.keys(cat.aux || {}), folders: [], openTabs: [entry], active: entry, updatedAt: Date.now() };
}
// QuickPick over the host's persisted projects → the selected full project doc (null if
// cancelled / none). Used by rename/duplicate/delete.
async function pickProject(bridge, placeHolder) {
  let projects = [];
  try { projects = (await bridge.projects()) || []; } catch (e) { vscode.window.showErrorMessage("LB: could not list projects: " + (e && e.message || e)); return null; }
  if (!projects.length) { vscode.window.showInformationMessage("LB: no saved projects on the host"); return null; }
  const pick = await vscode.window.showQuickPick(projects.map((p) => ({ label: p.name || p.id, description: p.id, _p: p })), { placeHolder });
  return pick ? pick._p : null;
}
const openProjectFolder = (id) => vscode.commands.executeCommand("vscode.openFolder", vscode.Uri.parse("lbfs://" + id + "/"), { forceReuseWindow: true });

export function activate(context) {
  const ch = vscode.window.createOutputChannel("LB Glue");
  const logCh = vscode.window.createOutputChannel("LB Logs");
  const reg = (id, fn) => context.subscriptions.push(vscode.commands.registerCommand(id, fn));

  reg("lb.buildAndRun", () => buildAndLoad(context, ch));
  reg("lb.buildAndDebug", () => buildAndLoad(context, ch, { debug: true }));

  // Hot-reload: rebuild + reload on save when on (debounced), like the lean editor.
  let hotReload = false;
  const status = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 0);
  status.command = "lb.toggleHotReload";
  const renderStatus = () => { status.text = "$(sync) LB hot-reload: " + (hotReload ? "on" : "off"); status.show(); };
  renderStatus();
  context.subscriptions.push(status);
  reg("lb.toggleHotReload", () => { hotReload = !hotReload; if (!hotReload) clearTimeout(hotTimer); renderStatus(); vscode.window.showInformationMessage("LB hot-reload " + (hotReload ? "on" : "off")); });
  context.subscriptions.push(vscode.workspace.onDidSaveTextDocument(() => {
    if (!hotReload || !getBridge()) return;
    clearTimeout(hotTimer);
    hotTimer = setTimeout(() => buildAndLoad(context, ch, { quiet: true }), 600);
  }));

  // REPL: eval a snippet in the client (explicit user action → userGesture).
  reg("lb.repl", async () => {
    const bridge = getBridge();
    if (!bridge) { vscode.window.showErrorMessage("LB REPL: no host configured"); return; }
    const code = await vscode.window.showInputBox({ prompt: "LB REPL — eval in client", placeHolder: "e.g. mc.player?.getName()?.getString()" });
    if (!code) return;
    try { const res = await bridge.repl(code, { userGesture: true }); ch.appendLine("repl> " + code); ch.appendLine("  = " + JSON.stringify(res)); ch.show(true); }
    catch (e) { vscode.window.showErrorMessage("LB REPL failed: " + (e && e.message || e)); }
  });

  // Live log stream: subscribe to the client's log(...) output.
  let unsubLog = null;
  context.subscriptions.push({ dispose: () => { if (unsubLog) unsubLog(); } });
  reg("lb.toggleLogStream", () => {
    if (unsubLog) { unsubLog(); unsubLog = null; logCh.appendLine("[log stream stopped]"); return; }
    const bridge = getBridge();
    if (!bridge || !bridge.subscribeLog) { vscode.window.showErrorMessage("LB logs: no host configured"); return; }
    logCh.show(true);
    unsubLog = bridge.subscribeLog((line) => logCh.appendLine(typeof line === "string" ? line : JSON.stringify(line)));
  });

  // Open: a QuickPick with two categories (mirrors the lean editor's Open menu) —
  // Projects (the host's saved lb-ide/projects sources; selecting one reopens the
  // workspace at lbfs://<id>/) and Installed scripts (the scripts/ folder; selecting
  // one opens its content as an editable document). Both sourced from the bridge.
  reg("lb.open", async () => {
    const bridge = getBridge();
    if (!bridge) { vscode.window.showErrorMessage("LB Open: no host configured"); return; }
    const qp = vscode.window.createQuickPick();
    qp.placeholder = "Open a project or installed script";
    qp.busy = true; qp.show();
    let projects = [], scripts = [];
    try { projects = (await bridge.projects()) || []; } catch (e) { ch.appendLine("open: projects failed — " + (e && e.message || e)); }
    try { scripts = (bridge.scripts ? (await bridge.scripts()) : []) || []; } catch (e) { ch.appendLine("open: scripts failed — " + (e && e.message || e)); }
    const items = [{ label: "Projects", kind: vscode.QuickPickItemKind.Separator }];
    for (const p of projects) items.push({ label: p.name || p.id, description: p.id, _kind: "project", _id: p.id });
    items.push({ label: "Installed scripts", kind: vscode.QuickPickItemKind.Separator });
    for (const name of scripts) items.push({ label: name, description: "scripts/", _kind: "script", _name: name });
    qp.items = items; qp.busy = false;
    qp.onDidAccept(async () => {
      const sel = qp.selectedItems[0]; qp.hide();
      if (!sel || !sel._kind) return;
      if (sel._kind === "project") {
        await vscode.commands.executeCommand("vscode.openFolder", vscode.Uri.parse("lbfs://" + sel._id + "/"), { forceReuseWindow: true });
      } else {
        try {
          const res = await bridge.script(sel._name);
          if (!res || !res.ok) { vscode.window.showErrorMessage("LB: could not read " + sel._name); return; }
          const language = /\.(js|mjs)$/.test(sel._name) ? "javascript" : "typescript";
          const doc = await vscode.workspace.openTextDocument({ content: res.content || "", language });
          await vscode.window.showTextDocument(doc);
        } catch (e) { vscode.window.showErrorMessage("LB Open failed: " + (e && e.message || e)); }
      }
    });
    qp.onDidHide(() => qp.dispose());
  });

  // New project from a template — brings the heavy editor to parity with the lean
  // editor's "+ new" picker. Bundled templates ship in the extension; the user's saved
  // templates merge in from the bridge. Creates the project on the host, then opens it.
  reg("lb.new", async () => {
    const bridge = getBridge();
    if (!bridge) { vscode.window.showErrorMessage("LB New: no host configured"); return; }
    let userTemplates = [];
    try { userTemplates = ((await bridge.templates()) || []).filter((t) => (t && t.origin || "user") !== "fetched"); } catch (e) { ch.appendLine("new: templates() failed — " + (e && e.message || e)); }
    const cats = mergeCategories(await bundledCategories(context), userTemplates);
    if (!cats.length) { vscode.window.showErrorMessage("LB New: no templates available"); return; }
    const items = [];
    for (const cat of cats) {
      items.push({ label: cat.name + (cat._origin === "user" ? " (yours)" : ""), kind: vscode.QuickPickItemKind.Separator });
      items.push({ label: "$(file-code) Blank " + cat.name, description: cat.description || "", _cat: cat, _ex: null });
      for (const ex of (cat.examples || [])) items.push({ label: "$(files) " + ex.name, description: cat.name + " example", _cat: cat, _ex: ex });
    }
    const pick = await vscode.window.showQuickPick(items, { placeHolder: "New project — pick a template or example", matchOnDescription: true });
    if (!pick || !pick._cat) return;
    const defName = pick._ex ? pick._cat.name + " — " + pick._ex.name : pick._cat.name;
    const name = (await vscode.window.showInputBox({ prompt: "Project name", value: defName }) || "").trim();
    if (!name) return;
    const project = makeProject(pick._cat, pick._ex, name);
    try {
      const res = await bridge.save(project);
      if (!res || res.ok === false) throw new Error("host rejected save: " + JSON.stringify(res));
      ch.appendLine("created project " + project.id + " (" + name + ", " + Object.keys(project.files).length + " files)");
      await openProjectFolder(project.id);
    } catch (e) { vscode.window.showErrorMessage("LB New failed: " + (e && e.message || e)); }
  });

  // Save the current workspace as a reusable user template (mirrors the lean editor's
  // "Save current as template"). Excludes the provisioned editor files (barrel/ambient
  // .d.ts are dropped by readWorkspaceFiles; the injected tsconfig.json is dropped here).
  reg("lb.saveAsTemplate", async () => {
    const bridge = getBridge();
    if (!bridge) { vscode.window.showErrorMessage("LB Save Template: no host configured"); return; }
    const folders = vscode.workspace.workspaceFolders;
    if (!folders || !folders.length) { vscode.window.showErrorMessage("LB Save Template: no workspace open"); return; }
    const files = await readWorkspaceFiles(folders[0].uri);
    delete files["tsconfig.json"];  // provisioned by lb-fs, not the user's script
    if (!Object.keys(files).length) { vscode.window.showErrorMessage("LB Save Template: workspace has no source files"); return; }
    const name = (await vscode.window.showInputBox({ prompt: "Template name", value: folders[0].name || "my-template" }) || "").trim();
    if (!name) return;
    const id = name.toLowerCase().replace(/[^a-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 48) || ("tpl-" + Date.now().toString(36));
    const lang = Object.keys(files).some((f) => f.endsWith(".ts")) ? "ts" : "js";
    // Split source files (base.files) from supporting/aux files, mirroring the lean
    // saveCurrentAsTemplate — the current project's aux path list rides in its host doc.
    let auxPaths = new Set();
    try { const doc0 = ((await bridge.projects()) || []).find((p) => p.id === folders[0].uri.authority); if (doc0 && Array.isArray(doc0.aux)) auxPaths = new Set(doc0.aux); } catch { /* no doc → all base.files */ }
    const baseFiles = {}, auxObj = {};
    for (const [p, c] of Object.entries(files)) (auxPaths.has(p) ? auxObj : baseFiles)[p] = c;
    const doc = { id, name, description: "saved from project", lang, base: { files: baseFiles }, examples: [], aux: auxObj, origin: "user", createdAt: Date.now(), updatedAt: Date.now() };
    try {
      const res = await bridge.saveTemplate(doc);
      if (!res || res.ok === false) throw new Error("host rejected: " + JSON.stringify(res));
      vscode.window.showInformationMessage("LB: saved template '" + name + "' (id " + (res.id || id) + ")");
    } catch (e) { vscode.window.showErrorMessage("LB Save Template failed: " + (e && e.message || e)); }
  });

  // Rename a host project (its display name; the id/workspace URL are unchanged).
  reg("lb.renameProject", async () => {
    const bridge = getBridge();
    if (!bridge) { vscode.window.showErrorMessage("LB Rename: no host configured"); return; }
    const proj = await pickProject(bridge, "Rename which project?");
    if (!proj) return;
    const name = (await vscode.window.showInputBox({ prompt: "New name", value: proj.name || proj.id }) || "").trim();
    if (!name || name === proj.name) return;
    try {
      const res = await bridge.save({ ...proj, name, updatedAt: Date.now() });
      if (!res || res.ok === false) throw new Error("host rejected: " + JSON.stringify(res));
      vscode.window.showInformationMessage("LB: renamed to '" + name + "'");
    } catch (e) { vscode.window.showErrorMessage("LB Rename failed: " + (e && e.message || e)); }
  });

  // Duplicate a host project under a new id + name, then open the copy.
  reg("lb.duplicateProject", async () => {
    const bridge = getBridge();
    if (!bridge) { vscode.window.showErrorMessage("LB Duplicate: no host configured"); return; }
    const proj = await pickProject(bridge, "Duplicate which project?");
    if (!proj) return;
    const name = (await vscode.window.showInputBox({ prompt: "New project name", value: (proj.name || proj.id) + " copy" }) || "").trim();
    if (!name) return;
    const copy = { ...JSON.parse(JSON.stringify(proj)), id: uid(), name, updatedAt: Date.now() };
    try {
      const res = await bridge.save(copy);
      if (!res || res.ok === false) throw new Error("host rejected: " + JSON.stringify(res));
      ch.appendLine("duplicated " + proj.id + " → " + copy.id + " (" + name + ")");
      await openProjectFolder(copy.id);
    } catch (e) { vscode.window.showErrorMessage("LB Duplicate failed: " + (e && e.message || e)); }
  });

  // Delete a host project (modal confirm; irreversible — removes the lb-ide/projects
  // JSON on the host). Uses the bridge deleteProject op added alongside these commands.
  reg("lb.deleteProject", async () => {
    const bridge = getBridge();
    if (!bridge) { vscode.window.showErrorMessage("LB Delete: no host configured"); return; }
    if (!bridge.deleteProject) { vscode.window.showErrorMessage("LB Delete: host does not support project delete"); return; }
    const proj = await pickProject(bridge, "Delete which project?");
    if (!proj) return;
    const confirm = await vscode.window.showWarningMessage(
      "Delete project '" + (proj.name || proj.id) + "'? This removes it from the host and can't be undone.",
      { modal: true }, "Delete");
    if (confirm !== "Delete") return;
    try {
      const res = await bridge.deleteProject(proj.id);
      if (!res || res.ok === false) throw new Error("host rejected: " + JSON.stringify(res));
      vscode.window.showInformationMessage("LB: deleted '" + (proj.name || proj.id) + "'" + (res.deleted === false ? " (was not on host)" : ""));
    } catch (e) { vscode.window.showErrorMessage("LB Delete failed: " + (e && e.message || e)); }
  });

  // JVM type registries — pick which Java.type("…") string-literal registries this
  // project uses (LiquidBounce / ViaVersion), the same per-project lbbuild.config.json
  // `jvmTypes` field the lean editor's checkboxes write. lb-fs provisions the matching
  // registry .d.ts on load, so a reload applies the change. User-friendly multi-select.
  reg("lb.jvmTypes", async () => {
    const folders = vscode.workspace.workspaceFolders;
    if (!folders || !folders.length) { vscode.window.showErrorMessage("LB JVM Types: no workspace open"); return; }
    const cfgUri = vscode.Uri.joinPath(folders[0].uri, BUILD_FILE);
    let cfg = {};
    try { cfg = JSON.parse(dec.decode(await vscode.workspace.fs.readFile(cfgUri))); } catch { /* none/invalid → start fresh */ }
    const raw = cfg.jvmTypes;
    const cur = new Set(Array.isArray(raw) ? raw : (typeof raw === "string" && raw !== "off" ? [raw] : []));
    const OPTIONS = [
      { key: "lb", label: "LiquidBounce", detail: 'Type Java.type("net.ccbluex…") strings (~2.6k classes)' },
      { key: "via", label: "ViaVersion / VFP", detail: 'Type Java.type("com.viaversion…") strings' },
    ];
    const picks = await vscode.window.showQuickPick(
      OPTIONS.map((o) => ({ label: o.label, detail: o.detail, key: o.key, picked: cur.has(o.key) })),
      { canPickMany: true, placeHolder: "JVM type registries for this project — off unless a script reaches into that namespace" });
    if (!picks) return; // cancelled (leave config untouched)
    const next = picks.map((p) => p.key);
    if (JSON.stringify(next) === JSON.stringify([...cur])) return; // unchanged
    cfg.jvmTypes = next;
    try { await vscode.workspace.fs.writeFile(cfgUri, new TextEncoder().encode(JSON.stringify(cfg, null, 2) + "\n")); }
    catch (e) { vscode.window.showErrorMessage("LB JVM Types: could not write " + BUILD_FILE + ": " + (e && e.message || e)); return; }
    // lb-fs mirrors the write to the host on a 600ms debounce, and a reload re-provisions
    // FROM the host — so wait out the debounce before offering reload, or the reload could
    // read the stale config and not apply the change.
    await new Promise((r) => setTimeout(r, 800));
    const choice = await vscode.window.showInformationMessage(
      "LB: JVM type registries set to [" + (next.join(", ") || "none") + "]. Reload to apply.", "Reload Window");
    if (choice === "Reload Window") await vscode.commands.executeCommand("workbench.action.reloadWindow");
  });

  // Help / README — open the heavy editor's README (bundled into the extension) as a
  // rendered Markdown preview, so features + usage are one command away. Falls back to
  // the raw doc if the preview webview isn't available (some hosted COI setups).
  reg("lb.help", async () => {
    try {
      const md = await readAsset(context, "README.md");
      const doc = await vscode.workspace.openTextDocument({ content: md, language: "markdown" });
      await vscode.window.showTextDocument(doc, { preview: true });
      try { await vscode.commands.executeCommand("markdown.showPreview"); } catch { /* keep the raw doc */ }
    } catch (e) { vscode.window.showErrorMessage("LB Help: could not open the README: " + (e && e.message || e)); }
  });
  // Show it once, automatically, on first activation (persisted so it doesn't nag).
  if (!context.globalState.get("lb.welcomeShown")) {
    context.globalState.update("lb.welcomeShown", true);
    setTimeout(() => vscode.commands.executeCommand("lb.help"), 1500);
  }

  // Headless self-test only (off by default): fire buildAndRun once so a probe can observe it.
  if (vscode.workspace.getConfiguration("lb").get("selfTestOnStartup", false)) {
    setTimeout(() => vscode.commands.executeCommand("lb.buildAndRun"), 3000);
  }
}

export function deactivate() {
  clearTimeout(hotTimer);
  try { _bridge && _bridge.close && _bridge.close(); } catch { /* */ }
}
