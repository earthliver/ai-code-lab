# AI Code Lab — установка зависимостей (через прокси из HTTPS_PROXY, если он задан).
# Electron и electron-builder качают бинарники с GitHub; за прокси @electron/get без подсказки не ходит,
# поэтому переводим его на прокси (ELECTRON_GET_USE_PROXY + GLOBAL_AGENT_*).
$ErrorActionPreference = 'Stop'
Set-Location (Split-Path $PSScriptRoot -Parent)

$proxy = $env:HTTPS_PROXY
if (-not $proxy) { $proxy = [Environment]::GetEnvironmentVariable('HTTPS_PROXY', 'User') }
if ($proxy) {
    $env:HTTPS_PROXY = $proxy
    $env:ELECTRON_GET_USE_PROXY = '1'
    $env:GLOBAL_AGENT_HTTPS_PROXY = $proxy
    $env:GLOBAL_AGENT_HTTP_PROXY = $proxy
    $noProxy = $env:NO_PROXY
    if (-not $noProxy) { $noProxy = [Environment]::GetEnvironmentVariable('NO_PROXY', 'User') }
    if ($noProxy) { $env:GLOBAL_AGENT_NO_PROXY = $noProxy }
    $shown = $proxy -replace '//[^@/]+@', '//***@'
    Write-Host "Прокси: $shown"
} else {
    Write-Host 'Прокси не задан — качаем напрямую'
}
# браузеры Playwright не нужны: E2E гоняется на самом Electron
$env:PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD = '1'

if (Test-Path package-lock.json) { npm ci } else { npm install }
if ($LASTEXITCODE -ne 0) { throw "npm завершился с кодом $LASTEXITCODE" }

$exe = 'node_modules\electron\dist\electron.exe'
if (-not (Test-Path $exe)) {
    Write-Host 'electron.exe не скачался при установке — повторяю загрузку'
    node node_modules/electron/install.js
    if ($LASTEXITCODE -ne 0 -or -not (Test-Path $exe)) { throw 'Electron не скачался' }
}
$ver = node -p "require('./node_modules/electron/package.json').version"
Write-Host "Готово: Electron $ver, Node $(node --version)"
