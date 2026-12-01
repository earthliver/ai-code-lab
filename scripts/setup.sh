#!/bin/bash
# AI Code Lab — установка зависимостей на macOS (аналог scripts/setup.ps1).
# Electron и electron-builder качают бинарники с GitHub; за прокси (HTTPS_PROXY) @electron/get без подсказки не ходит,
# поэтому @electron/get переводим на прокси (ELECTRON_GET_USE_PROXY + GLOBAL_AGENT_*).
set -euo pipefail
cd "$(dirname "$0")/.."

if [ "$(uname -s)" != "Darwin" ]; then
  echo 'setup.sh — для macOS; в Windows: powershell -File scripts\setup.ps1' >&2
  exit 1
fi

proxy="${HTTPS_PROXY:-${https_proxy:-}}"
if [ -n "$proxy" ]; then
  export HTTPS_PROXY="$proxy"
  export ELECTRON_GET_USE_PROXY=1
  export GLOBAL_AGENT_HTTPS_PROXY="$proxy"
  export GLOBAL_AGENT_HTTP_PROXY="$proxy"
  no_proxy_list="${NO_PROXY:-${no_proxy:-}}"
  [ -n "$no_proxy_list" ] && export GLOBAL_AGENT_NO_PROXY="$no_proxy_list"
  echo "Прокси: $(printf '%s' "$proxy" | sed -E 's#//[^@/]+@#//***@#')"
else
  echo 'Прокси не задан — качаем напрямую'
fi
# браузеры Playwright не нужны: E2E гоняется на самом Electron
export PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1
# git и сборка нативных модулей: Command Line Tools, если Xcode не настроен (лицензия не принята)
if [ -z "${DEVELOPER_DIR:-}" ] && [ -d /Library/Developer/CommandLineTools ] && ! xcrun --find git >/dev/null 2>&1; then
  export DEVELOPER_DIR=/Library/Developer/CommandLineTools
fi

if [ -f package-lock.json ]; then npm ci; else npm install; fi

app='node_modules/electron/dist/Electron.app'
if [ ! -d "$app" ]; then
  echo 'Electron не скачался при установке — повторяю загрузку'
  node node_modules/electron/install.js
  [ -d "$app" ] || { echo 'Electron не скачался' >&2; exit 1; }
fi

arch="$(uname -m)"
[ "$arch" = "x86_64" ] && arch=x64
claude="node_modules/@anthropic-ai/claude-agent-sdk-darwin-$arch/claude"
[ -f "$claude" ] || { echo "нет $claude — npm не поставил пакет claude-agent-sdk-darwin-$arch" >&2; exit 1; }
chmod +x "$claude"

pty='node_modules/node-pty'
prebuild="$pty/prebuilds/darwin-$arch"
if [ -f "$prebuild/pty.node" ]; then
  # spawn-helper приходит из npm без права на запуск — без него терминал падает с «posix_spawnp failed»
  [ -f "$prebuild/spawn-helper" ] && chmod +x "$prebuild/spawn-helper"
else
  echo "у node-pty нет готовой сборки darwin-$arch — собираю (нужны Command Line Tools)"
  (cd "$pty" && npx --yes node-gyp rebuild)
fi

ver="$(node -p "require('./node_modules/electron/package.json').version")"
echo "Готово: Electron $ver, Node $(node --version)"
