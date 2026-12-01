# Security

## Reporting a vulnerability

Please do not open a public issue for a security problem. Use GitHub's private vulnerability reporting
(the repository's Security tab → Report a vulnerability) and describe what you found, how to reproduce it, and which
version you used. You will get an answer as soon as possible; please give us a reasonable time to fix the problem
before disclosing it.

## What the app stores and where

- API keys and Git server tokens are encrypted by the operating system (DPAPI on Windows, the Keychain on macOS) and
  are never sent back to the window. Without OS encryption, keys are not saved at all.
- Settings live in `%APPDATA%\AI Code Lab`, the history index, logs and chat transcripts in
  `%LOCALAPPDATA%\AI Code Lab` (on macOS — `~/Library/Application Support/AI Code Lab`). Secrets are removed from logs
  before they are written.
- The app reads Claude Code session logs (`~/.claude/projects`) but never writes Claude Code sign-in files.
- Requests to models go only to the providers you connect, through your proxy settings. The app has no telemetry of
  its own; Claude Code, Codex and Grok follow their own settings.

## Hardening in place

- Project folders are untrusted until you trust them: an untrusted folder does not load project settings, hooks or
  MCP servers for the agent, and repositories with executable `.git/config` keys are not touched automatically.
- External tools (`git`, shells) are started by absolute path; the current folder is never searched for executables.
- HTML preview runs in a sandboxed frame without same-origin access, under a strict CSP.
- Electron fuses: no `RunAsNode`, no `NODE_OPTIONS`, no inspector flags, ASAR integrity validation is on.
