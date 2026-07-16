# editor-heavy — the heavy editor mode

The opt-in **heavy** mode: the real microsoft/vscode "for web", built from source,
as a full IDE for [LiquidBounce](https://liquidbounce.net) scripts. You get the
complete VS Code experience — multi-file editing, real tsserver IntelliSense,
find/replace, refactoring, the Command Palette — wired to the same project store,
build pipeline, and in-client bridge the [lean editor](../editor/) uses.

Web-only for now. It needs cross-origin isolation (`SharedArrayBuffer` for the web
tsserver), so it must be served with COOP/COEP headers and can't go on a
header-less static host like GitHub Pages.

- Live (static, currently a **read-only demo**, no bridge): <https://cb.2d.rocks/liquid-ide/>

---

## Quick start

1. Open the deployed editor (or a locally served build — see [Layout](#layout) and
   [`host/DEPLOY.md`](host/DEPLOY.md)).
2. When connected to a host (the in-client server or a dev bridge), open the
   **Command Palette** (`Ctrl`/`Cmd`+`Shift`+`P`) and run **`LB: New Project from
   Template`** — or `LB: Open Project or Installed Script` to pick an existing one.
3. Edit with full IntelliSense, then **`LB: Build & Run in Client`**.

Everything under `LB:` is contributed by the **lb-glue** extension; the workspace
files come from the **lb-fs** provider (`lbfs://<project-id>/`), backed by the host.

---

## Features & usage

All commands are in the Command Palette under **`LB:`**.

### Projects & templates (parity with the lean editor)

| Command | What it does |
| --- | --- |
| `LB: New Project from Template` | Pick a bundled template (`default-ts` / `plain-js` / `inject-ts` / `lb-ide-host`) or one of your saved templates — including per-template examples — then name it. Creates it on the host and opens it. |
| `LB: Open Project or Installed Script` | Switch to another host project, or open a file from the LiquidBounce `scripts/` folder. |
| `LB: Save Project as Template` | Save the current workspace as a reusable user template (source split from supporting files). |
| `LB: Rename Project` | Rename a host project's display name. |
| `LB: Duplicate Project` | Copy a project under a new id + name, then open the copy. |
| `LB: Delete Project` | Delete a project from the host (modal confirm; irreversible). |

Project docs use the same shape as the lean editor, so a project created in either
editor opens in the other.

### Editing & types

- **Full VS Code IntelliSense** from the real web tsserver: autocomplete, hover
  docs, find-all-references, rename symbol, cross-file navigation, find/replace.
- Typings are provisioned into the workspace (`barrel.d.ts` + `ambient.d.ts`), so
  the ambient globals and `@wunk` JVM-path imports resolve with no per-file probing.
- **`LB: JVM Type Registries`** — a multi-select to type bare `Java.type("…")`
  string literals per project:
  - **LiquidBounce** (`net.ccbluex.*`)
  - **ViaVersion / VFP** (`com.viaversion.*`)

  This writes the same `jvmTypes` field in `lbbuild.config.json` the lean editor
  uses; lb-fs seeds the matching registry on load, so **reload to apply**.

### Build, run & debug (needs a host bridge)

| Command | What it does |
| --- | --- |
| `LB: Build & Run in Client` | Build the workspace to one `.mjs` (esbuild-wasm, in the extension host) and load + enable it in the client. |
| `LB: Build & Debug in Client (inspector :9229)` | Same, with an inline source map, and writes `.vscode/launch.json` ("LB: Attach to client") so editor breakpoints bind to your `.ts`. |
| `LB: Toggle Hot-Reload` | Rebuild + reload on every save (debounced). Status-bar indicator. |
| `LB: REPL (eval in client)` | Evaluate a snippet in the running client. |
| `LB: Toggle Live Log Stream` | Stream the client's `log(...)` output into the "LB Logs" output channel. |

Configure the bridge via `lb.hostBase` / `lb.hostToken` settings (the in-client
server and the dev host inject these automatically).

### File management

Standard VS Code file explorer over the `lbfs://` workspace: create, rename,
delete, move. Writes mirror back to the host automatically (debounced).
Note: empty directories are session-local (the bridge's file model is flat), and
provisioned typings/config files are excluded from writeback.

---

## What works without a bridge

The live deploy is currently a **read-only demo**: you can browse and edit a baked
example project with full IntelliSense, but the `LB:` project/build/run commands
need a configured host (the in-client server, or a dev bridge). Wiring a live
bridge into the hosted deploy is a follow-up (see [Status](#status)).

---

## Layout

```
host/         the static deploy build (build-static.mjs) + a dev-only node host
              that serves the vscode-web bundle under COI. See host/DEPLOY.md.
lb-glue/      web extension: builds the project via @lb-ide/core (esbuild-wasm
              in-thread, survives COEP) and talks to the host bridge. Contributes
              all the LB: commands — the in-client dev loop (build & run, hot-reload,
              REPL, log, debug), project/template management, and JVM type registries.
lb-fs/        web extension: an `lbfs:/` FileSystemProvider that provisions a
              workspace from the bridge (project files + barrel typings + opt-in
              Java.type registries) and mirrors writes back.
server-java/  a dependency-free (JDK-only) server that serves the bundle under
              COI and exposes the bridge over HTTP + WebSocket, runnable headlessly
              in-client. See server-java/README.md.
```

Typings use a build-time ambient-module barrel (`@lb-ide/core`'s `gen-barrel.mjs`)
so deep `@wunk` imports resolve without per-file tsserver probing. The build itself
reuses [`@lb-ide/core`](../../packages/lb-ide-core/) (same pipeline as lean).

The from-source vscode-web bundle (~194 MB, ~9.3 MB gz core) is built outside the
repo and is reproducible; the build recipe and deploy steps are in
[`host/DEPLOY.md`](host/DEPLOY.md).

## Status

The web path is proven end-to-end on this VM (render under COI, barrel IntelliSense,
build via core, bridge round-trip over HTTP and WS). Not yet verified in a live
LiquidBounce client: the in-LB-client wiring of the Java server, the hosted-deploy
live bridge, and webviews under the shared-domain path are follow-ups that need a
real client / dedicated origin. See `host/DEPLOY.md` and `server-java/README.md`.
