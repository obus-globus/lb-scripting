# Offloaded to the Hetzner Storage Box

## `vscode-build` — the from-source microsoft/vscode tree

Moved off the VM **2026-07-28** to reclaim root-disk space (`/` was at 99%, 4.9 GB
free). It was 1.7 GB / ~104k files at `/home/clawd/obus/vscode-build`.

- **Now at:** `/mnt/storagebox/projects/vscode-build/vscode-build.tar.zst`
  (299 MB zstd archive, extracts to `vscode-build/`)
- **What it is:** microsoft/vscode `code-oss-dev` 1.125.0, commit `fd0fbb3f`
  (2026-06-14, branch `main`) — the tree that builds the **heavy** editor
  (`apps/editor-heavy/`), plus the LB harness scripts (`gen-barrel.mjs`,
  `gen-bundle.mjs`, `profile-tsserver.mjs`, `dev-scriptmanager.mjs`, the `probe-*.mjs`
  set), `lb-barrel/`, `lb-ws/`, `lb-ws2/`, and `.build/node/v24.15.0`.
- **Box-side README:** `/mnt/storagebox/projects/vscode-build/README.md`

### The deploy path is unaffected

The packaged bundle `/home/clawd/obus/vscode-web` (120 MB) **stays on the VM** —
it's what `apps/editor-heavy/host/build-static.mjs` symlinks into (`LB_BUNDLE`), so
`host/dist` can still be regenerated without restoring the archive. Only rebuilding
the *bundle itself* needs it.

Unrelated pre-existing breakage, noted while checking: the Caddy route for
`/liquid-ide/` roots at
`scriptsandstuff/lb-ide-explore/apps/editor-heavy/host/dist`, a path that no longer
exists (the project was renamed to `lb-scripting`, and `host/dist` isn't built), so
the URL 404s. Fixing it = build `dist` per `apps/editor-heavy/host/DEPLOY.md` and
update the `root` in `/etc/caddy/Caddyfile`.

### Restore

```bash
cd /home/clawd/obus
df -h /                       # needs ~1.7 GB free
zstd -dc /mnt/storagebox/projects/vscode-build/vscode-build.tar.zst | tar -x
```

Then `git checkout .` inside it — the tree was pruned after its last build, so
`git status` shows all of `build/`, `azure-pipelines/` etc. as deleted.

Referenced from `docs/dual-mode-state.md` §6 (Key paths / artifacts).
