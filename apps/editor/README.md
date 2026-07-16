# lb-ide-app — the lean LiquidBounce script IDE

The **lean** mode of the dual-mode IDE (see [`../../README.md`](../../README.md)
for how it relates to the heavy editor): a **zero-backend** browser IDE for
writing [LiquidBounce](https://liquidbounce.net) (nextgen, MC 1.21+) TypeScript/JS
scripts. Monaco editor, full type-checking, and a real build — all client-side,
no server, no Docker, no accounts.

- Live: <https://obus-globus.github.io/lb-scripting/>
- Opened in-game inside LiquidBounce's CEF browser, it also builds and runs your
  scripts straight into the client (see the "In-client" features below).

![screenshot](docs/screenshot.png)

---

## Quick start

1. Open the live page (or run locally — see [Running locally](#running-locally)).
2. You start in a default TypeScript project. Edit `src/main.ts`; autocomplete
   and type-checking work immediately.
3. Click **build** → a self-contained `.mjs`. Click **download .mjs** and drop it
   into your LiquidBounce `scripts/` folder, or, if you opened the editor in-game,
   use **build & run in client**.

Everything is saved to your browser (IndexedDB) automatically — projects survive
a reload. No login.

---

## The interface

```
┌ project tabs ─────────────────────────────  [+ new] [open ▾] ┐
├ toolbar: build · download · export · format · share · ⚙ · theme · in-client… ┤
│ ┌ file tree ┐ ┌ editor (Monaco) ─────────────────┐ │
│ │ src/      │ │  open-file tabs                    │ │
│ │  main.ts  │ │  … your code …                     │ │
│ │ Type Libs │ │                                    │ │
│ └───────────┘ └────────────────────────────────────┘ │
├ log / REPL panel ────────────────────────────────────┤
└ status bar: type-check state · version ──────────────┘
```

- **Project tabs** (top): one per open project, each with its own files, saved
  independently. `+ new` and `open ▾` live here.
- **File tabs** (above the editor): open files in the current project. A
  single-click in the tree opens a *preview* tab (italic, reused); double-click or
  edit pins it. Read-only type-library files pin separately.
- **File tree**: your project files plus a **Type Libraries** section (the
  read-only `.d.ts` for the script API + lb-inject, browsable like `node_modules`).

---

## Features & usage

### Projects

- **New** — `+ new` opens the template picker (see [Templates](#templates)).
- **Open** — `open ▾` lists your other projects and, when connected in-client, the
  installed scripts in the LiquidBounce `scripts/` folder.
- **Rename** — the `rename` toolbar button.
- **Close / delete** — the `✕` on a project tab (removes it from the browser).
- **Switch** — click a project tab. Pending edits flush before switching.

### Templates

The `+ new` picker groups templates into **categories**, merged from three tiers
(later tiers shadow earlier ones by id, shown with an origin badge):

1. **Bundled** — `default-ts`, `plain-js`, `inject-ts`, `lb-ide-host`. Always
   present, offline.
2. **Fetched** — pulled from the repo's published `templates.json` (untrusted files
   are stripped on import); refresh from the template manager.
3. **User** — your own saved templates (needs an in-client connection).

Each category offers a **Blank project** plus one project per bundled **example**.
Manage templates from the picker: **Save current as template**, **Duplicate &
edit**, **fetch latest**, and delete your own.

### Files & navigation

- **New file / New folder** — the icons on the tree header or on any folder row;
  paths can be nested (`lib/util.ts`).
- **Rename** — the pencil icon on a file row (moves the file, its editor model,
  tabs, and type tracking; handles extension changes and moving into new folders).
- **Delete** — the trash icon (files delete immediately; folders confirm).
- **Import** — drag files/folders onto the sidebar or editor, or use "Import files".
- **Show supporting files** — the eye toggle reveals a template's build script,
  vendored lib, configs and types (dimmed, hidden by default).
- **Go to Definition** — `F12` or `Ctrl`/`Cmd`+click; jumps into project files or,
  for API symbols, the read-only Type Libraries.

### Editing & types

- **Autocomplete + live type-checking** for TypeScript and `// @ts-check` JS,
  against the ambient script globals (`mc`, `Client`, `Setting`, `registerScript`,
  typed `on("<event>", …)` handlers) and JVM-path imports.
- **Format** — the `format` button or `Shift`+`Alt`+`F`.
- **Explicit JVM-type imports** — `import { X } from "@wunk/lb-script-api-types/types/<fqcn>"`
  become `const X = Java.type("<fqcn>")` at build; `import type` is erased.
- **JVM type registries** (⚙ panel) — opt in per project to type bare
  `Java.type("…")` string literals from the class name alone:
  - **`lb`** — LiquidBounce (`net.ccbluex.*`)
  - **`via`** — ViaVersion / VFP (`com.viaversion.*`)

  Off by default (a bare `Java.type(...)` is `any`); enable the namespace your
  script reaches into. Stored as `jvmTypes` in `lbbuild.config.json`.
- **"Error on any" linter** (⚙ panel) — flags `any`-typed expressions and
  unregistered type chains (a stricter pass TypeScript has no built-in flag for).
  Stored as `antiAny`.

### Build & export

- **build** — bundles the multi-file project to one self-contained `.mjs` via
  [`@lb-ide/core`](../../packages/lb-ide-core/) (esbuild-wasm, in-tab). Applies the
  build conventions: JVM-type value imports → `Java.type(...)`, `lb-inject` inlined,
  type-only `@wunk` imports erased, local `./` imports inlined.
- **⚙ build config** — toggle minify, inline source map, keep-names, the JVM type
  registries and the anti-any linter; or edit `lbbuild.config.json` directly.
- **download .mjs** — the built script, ready to drop into `scripts/`.
- **export** — the current file, or the whole project as a `.zip`.
- **share** — encodes the project (gzipped) into a URL fragment (≤3 MB); open the
  link to import it. No server involved.

### In-client (only when opened in / connected to LiquidBounce)

These appear when a host bridge is detected (see [`../host/`](../host/)):

- **build & run in client** — build, then load and enable the script in the client.
- **hot-reload** — rebuild + reload on every edit (debounced).
- **debug** — load with the GraalJS inspector on `:9229` for breakpoints.
- **repl** — a typed snippet evaluator with live `log()` streaming.
- **open installed script** — edit a script already in `scripts/`.
- **open in heavy** — hand the current project to the [heavy editor](../editor-heavy/).

### Settings

- **Theme** — Dark or LiquidBounce.
- **Layout** — drag to resize the sidebar and log panel (persisted).
- **In-game translucency** — `?opacity=NN` (20–100) shows the game behind a blurred
  glass effect when opened in-client.

### Keyboard shortcuts

| Shortcut | Action |
| --- | --- |
| `F12` / `Ctrl`·`Cmd`+click | Go to Definition |
| `Shift`+`Alt`+`F` | Format current file |
| `Ctrl`·`Cmd`+`Enter` | Run the REPL snippet |

---

## Offline vs in-client

**Fully offline (no connection needed):** all editing, the file tree, projects &
tabs, templates (bundled + fetched), building, download/export/share, formatting,
go-to-definition, type-checking and the anti-any linter, themes and layout.

**Needs an in-client host bridge:** build & run, hot-reload, debug, the REPL and
log stream, opening installed scripts, saving user templates, and disk-backed
project persistence. Offline, everything still persists to the browser (IndexedDB).

---

## Running locally

```bash
npm install            # postinstall runs gen-typings → public/typings-bundle.json
npm run serve          # http://localhost:8085
npm run verify         # headless end-to-end smoke test (needs google-chrome)
```

`npm run gen-typings` regenerates the shipped typings closure (the representative
slice of the `@wunk/lb-script-api-types` package the worker loads).

> Dev note: `public/vs`, `public/esbuild.js`, `public/esbuild.wasm` are symlinks
> into `node_modules` for local dev; a production build copies them in and serves
> same-origin.

---

## Architecture

```
public/
  index.html            layout (toolbar, sidebar, editor, log)
  main.js               Monaco + typings + file mgmt + esbuild build + IndexedDB + UI
  ts-anyworker.js       the "error on any" TS-worker pass
  typings-bundle.json   generated: the .d.ts closure shipped to the TS worker
  typings-registry-lb.json / typings-via.json   opt-in JVM registries (lazy-loaded)
  templates.json        generated: bundled templates
  vs/ esbuild.*         Monaco + esbuild-wasm assets (symlinked in dev)
scripts/                gen-typings, gen-templates, build-dist, gen-version, …
serve.mjs               dev static server
verify.mjs              headless end-to-end assertions
```

The build pipeline is **shared** with the heavy editor via
[`@lb-ide/core`](../../packages/lb-ide-core/), consumed buildlessly here through
dynamic `import()`.

## Out of scope (browser-sandbox limits)

A real `npm install` and a terminal can't run in a tab. **Running and debugging**
happen in the client: the build is in-tab, then the host bridge loads it (and, for
debug, the client runs GraalJS with the inspector on `:9229`). The editor triggers
that and shows the attach info — it doesn't execute the script itself.

## Next steps (not yet built)

- Lazy-load `.d.ts` on demand so arbitrary JVM-class imports get types beyond the
  shipped closure and the opt-in registries.
