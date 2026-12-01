# Contributing to AI Code Lab

Thanks for your interest. Bug reports and pull requests are welcome; for larger changes, open an issue first so we can
agree on the approach.

AI Code Lab is licensed under the [PolyForm Noncommercial License 1.0.0](LICENSE), and the maintainer also offers
separate commercial licenses. By sending a contribution (a pull request or a patch), you agree that it may be
distributed under both: the PolyForm Noncommercial License 1.0.0 and the maintainer's commercial licenses.

## Requirements

- Windows 10/11 x64 or macOS 14+ on Apple Silicon.
- Node.js 24+ and npm 11+, Git.
- No native toolchain is needed: the only native module, `node-pty`, ships prebuilt N-API binaries, and SQLite is
  Node's built-in `node:sqlite`.

## Setup

```
powershell -File scripts\setup.ps1     # Windows
./scripts/setup.sh                     # macOS
```

The setup scripts run `npm ci` and then download Electron explicitly: npm 11 does not run package install scripts.
Behind a proxy, set `HTTPS_PROXY` (and `NO_PROXY`) first — the scripts pass it to the Electron downloader.

## Commands

| Command | What it does |
|---|---|
| `npm run dev` | development window (renderer dev server on port 5190) |
| `npm run build` | build `packages/app/out` |
| `npm run typecheck` | TypeScript, all workspaces |
| `npm test` | unit tests (`node:test` + `tsx`) |
| `npm run e2e` | build, then end-to-end tests with Playwright `_electron`, one file at a time |
| `npm run licenses` | licenses of what is actually bundled; writes `THIRD_PARTY_NOTICES` |
| `npm run corporate` | "corporate-free" check of the published tree and the bundle (see below) |
| `npm run check` | all of the above except e2e |
| `npm run pack` | unpacked app in `release/win-unpacked` (or `release/mac-arm64`) |
| `npm run dist` / `dist:msi` / `dist:mac` | NSIS installer / MSI / dmg |
| `npm run guide:shots` | screenshots for the built-in User Guide (RU and EN) |

Tests and e2e run everything in temporary folders (`EFPAT_DATA_DIR`): they never touch your real settings, keys or
Claude Code history. If you run them from a terminal inside the app, unset `EFPAT_LANG` first.

`scripts\install-local.ps1` copies `release\win-unpacked` to `%LOCALAPPDATA%\Programs\ai-code-lab` and creates
shortcuts, for trying a build on your own machine.

## Layout

npm workspaces under `packages/`:

- `shared` — contracts between processes, IPC schemas, settings, i18n, proxy, secret redaction;
- `files`, `git`, `history` (the session index on `node:sqlite` with FTS5), `agent-kit` (agents and skills panels);
- `engine` — agent and chat providers: Claude Code via the Agent SDK, Codex app-server, Grok CLI, Anthropic and
  OpenAI-compatible HTTP backends;
- `app` — Electron: `main` (broker), utility processes (`engine-host`, `history-host`, `watcher-host`,
  `terminal-host`) and the sandboxed renderer (React 19, dockview, Monaco).

All JavaScript dependencies are bundled; `node_modules` does not ship. The renderer talks to the utilities over
`MessagePort`s; the main process never does synchronous file-system work on user paths.

## Conventions

- **Interface strings** go through `t()` from `@efpat/shared/i18n`; the key is the Russian text, and the English
  translation goes into `packages/shared/src/i18n/en/<area>.ts` in the same change. `npm test` fails on a missing
  translation or on Cyrillic outside `t()`. Plural forms: `tp(n, '{n} файл|{n} файла|{n} файлов')`.
- **Colors** come from the theme tokens (`--c-*`, `theme/themes.ts`), which are checked for contrast by tests.
- **Security**: untrusted project folders do not load project settings, hooks or MCP servers; `git` and other tools are
  started by absolute path; HTML preview runs in a sandbox without same-origin. Keep these properties when you change
  the related code.
- Internal identifiers keep the historical `efpat` prefix (`@efpat/*` packages, `EFPAT_*` variables, `window.efpat`);
  the product name is AI Code Lab.

## Corporate-free check

`npm run corporate` scans the files that are published, the built bundle and (with `--installed <folder>`) an
installed app for terms from a private dictionary of salted hashes and for patterns such as GUIDs, private IP
addresses and e-mail addresses outside example domains. The dictionary lives outside the repository
(`AICL_DENYLIST` or `%USERPROFILE%\.aicodelab-dev\denylist.sha256`); without it only the patterns are checked. Mark a
deliberate exception with `corporate-check: allow` on the line.

## macOS notes

- If `git` fails with "You have not agreed to the Xcode license", run `sudo xcodebuild -license accept` or
  `export DEVELOPER_DIR=/Library/Developer/CommandLineTools`.
- The dmg is ad-hoc signed (no Developer ID, no notarization). The bundled `claude` keeps Anthropic's signature, so the
  Keychain recognises it after updates.
- Data: `~/Library/Application Support/AI Code Lab` (settings and keys), `…/AI Code Lab/Local` (index, transcripts),
  logs in `~/Library/Logs/AI Code Lab`.
