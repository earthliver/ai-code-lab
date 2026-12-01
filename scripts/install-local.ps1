<#
.SYNOPSIS
  Установка AI Code Lab для текущего пользователя из собранной папки (без установщика и прав администратора).

.DESCRIPTION
  Копирует release\win-unpacked в %LOCALAPPDATA%\Programs\ai-code-lab (туда же ставит установщик) и создаёт
  ярлыки в меню «Пуск» и на рабочем столе (рабочий стол берётся из Windows — с учётом переноса в OneDrive).
  Настройки, аккаунты, ключи и индекс живут отдельно (%APPDATA% и %LOCALAPPDATA%\AI Code Lab) и
  при переустановке и удалении не трогаются.

.EXAMPLE
  npm run pack
  powershell -ExecutionPolicy Bypass -File scripts\install-local.ps1

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File scripts\install-local.ps1 -Uninstall
#>
param(
  [string]$Source = (Join-Path $PSScriptRoot '..\release\win-unpacked'),
  [string]$Target = (Join-Path $env:LOCALAPPDATA 'Programs\ai-code-lab'),
  [switch]$NoShortcuts,
  [switch]$Uninstall,
  # закрыть запущенное приложение из папки установки (иначе — остановиться с подсказкой)
  [switch]$Force
)

$ErrorActionPreference = 'Stop'
$ExeName = 'AICodeLab.exe'
$AppName = 'AI Code Lab'
$Target = [IO.Path]::GetFullPath($Target)
$Shortcuts = @(
  (Join-Path ([Environment]::GetFolderPath('Programs')) "$AppName.lnk"),
  (Join-Path ([Environment]::GetFolderPath('Desktop')) "$AppName.lnk")
)

# процессы из папки установки: окно и утилиты приложения, claude.exe движка, OpenConsole терминала
function Get-Running {
  $prefix = $Target.TrimEnd('\') + '\'
  @(Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath -and $_.ExecutablePath.StartsWith($prefix, [StringComparison]::OrdinalIgnoreCase) })
}

function Stop-Running {
  $running = @(Get-Running)
  if ($running.Count -eq 0) { return }
  if (-not $Force) {
    throw "$AppName запущен из $Target — закройте окно приложения (или повторите с -Force)."
  }
  # штатный выход закрывает процессы агентов; -Force — на случай, если окно не отвечает или ушло в трей.
  # Stop-Process только просит Windows завершить процесс: пока он не вышел, его exe и dll заняты, и robocopy
  # заменит не всё (12.11.2026: app.asar встал новый, exe остался старый — приложение не запускалось)
  $deadline = (Get-Date).AddSeconds(30)
  while ($running.Count -gt 0) {
    if ((Get-Date) -gt $deadline) {
      $names = ($running | ForEach-Object { "$($_.Name) ($($_.ProcessId))" }) -join ', '
      throw "Не удалось закрыть процессы из $Target за 30 с: $names. Ничего не скопировано."
    }
    $running | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
    Start-Sleep -Milliseconds 500
    $running = @(Get-Running)
  }
}

# прошлая установка должна целиком открываться на запись; держит файл кто-то ещё (антивирус, чужой процесс) —
# не копировать вовсе: заменённая наполовину папка хуже старой
function Wait-Unlocked {
  if (-not (Test-Path -LiteralPath $Target)) { return }
  $deadline = (Get-Date).AddSeconds(15)
  while ($true) {
    $locked = @(Get-ChildItem -LiteralPath $Target -Recurse -File -Force | Where-Object {
        if ($_.IsReadOnly) { return $false }
        try { [IO.File]::Open($_.FullName, 'Open', 'ReadWrite', 'None').Dispose(); $false } catch { $true }
      })
    if ($locked.Count -eq 0) { return }
    if ((Get-Date) -gt $deadline) {
      $names = ($locked | Select-Object -First 5 | ForEach-Object { $_.FullName.Substring($Target.TrimEnd('\').Length + 1) }) -join ', '
      if ($locked.Count -gt 5) { $names += " и ещё $($locked.Count - 5)" }
      throw "Файлы в $Target заняты другой программой: $names. Ничего не скопировано — повторите позже."
    }
    Start-Sleep -Milliseconds 500
  }
}

# папку установки трогаем, только если она пустая или это наша прошлая установка
function Assert-OurFolder {
  if (-not (Test-Path -LiteralPath $Target)) { return }
  $items = @(Get-ChildItem -LiteralPath $Target -Force)
  if ($items.Count -gt 0 -and -not (Test-Path -LiteralPath (Join-Path $Target $ExeName))) {
    throw "Папка $Target не пустая и не похожа на установку $AppName — ничего не меняю."
  }
}

if ($Uninstall) {
  Assert-OurFolder
  Stop-Running
  if (-not $NoShortcuts) {
    foreach ($s in $Shortcuts) { if (Test-Path -LiteralPath $s) { Remove-Item -LiteralPath $s -Force; Write-Host "Удалён ярлык $s" } }
  }
  if (Test-Path -LiteralPath (Join-Path $Target $ExeName)) {
    Remove-Item -LiteralPath $Target -Recurse -Force
    Write-Host "Удалено: $Target"
  }
  Write-Host "Настройки, аккаунты и индекс сохранены: $env:APPDATA\$AppName, $env:LOCALAPPDATA\$AppName"
  return
}

$Source = [IO.Path]::GetFullPath($Source)
if (-not (Test-Path -LiteralPath (Join-Path $Source $ExeName))) {
  throw "Нет сборки в $Source — сначала npm run pack."
}
Assert-OurFolder
Stop-Running
Wait-Unlocked

$t0 = Get-Date
New-Item -ItemType Directory -Force -Path $Target | Out-Null
# /MIR — точная копия: файлы прошлой версии, которых нет в новой, удаляются (папка проверена выше)
& robocopy $Source $Target /MIR /NFL /NDL /NJH /NJS /NP /R:5 /W:2 | Out-Null
if ($LASTEXITCODE -ge 8) { throw "robocopy завершился с кодом $LASTEXITCODE — установка в $Target неполная, повторите её." }
# exe проверяет хеш своего app.asar (предохранитель asar integrity): от разных сборок приложение не запустится
foreach ($f in $ExeName, 'resources\app.asar') {
  if ((Get-FileHash -LiteralPath (Join-Path $Source $f)).Hash -ne (Get-FileHash -LiteralPath (Join-Path $Target $f)).Hash) {
    throw "$f в $Target не совпадает со сборкой — установка неполная, приложение не запустится. Повторите её."
  }
}
$exe = Join-Path $Target $ExeName
$size = [math]::Round(((Get-ChildItem -LiteralPath $Target -Recurse -File | Measure-Object Length -Sum).Sum / 1MB))
Write-Host ("Скопировано в {0}: {1} МБ за {2:n1} с" -f $Target, $size, ((Get-Date) - $t0).TotalSeconds)

# AppUserModelID на ярлыке — тот же, что у окна: значок кнопки на панели задач берётся из ярлыка (scripts\shortcut-appid.ps1)
. (Join-Path $PSScriptRoot 'shortcut-appid.ps1')
function Stamp-AppId([string]$s) {
  try { Set-ShortcutAppId $s } catch { Write-Warning "AppUserModelID на ярлык $s не поставлен: $($_.Exception.Message)" }
}

$shell = New-Object -ComObject WScript.Shell
if (-not $NoShortcuts) {
  foreach ($s in $Shortcuts) {
    New-Item -ItemType Directory -Force -Path (Split-Path $s) | Out-Null
    $lnk = $shell.CreateShortcut($s)
    $lnk.TargetPath = $exe
    $lnk.WorkingDirectory = $Target
    $lnk.IconLocation = "$exe,0"
    $lnk.Description = 'AI Code Lab — чаты ИИ, файлы, Git и поиск по истории Claude Code'
    $lnk.Save()
    Stamp-AppId $s
    Write-Host "Ярлык: $s"
  }
} else {
  # обновление без ярлыков: уже созданные (на эту установку) получают AppUserModelID, если его не было
  foreach ($s in $Shortcuts) {
    if (-not (Test-Path -LiteralPath $s)) { continue }
    if ($shell.CreateShortcut($s).TargetPath -ne $exe) { continue }
    if ((Get-ShortcutAppId $s) -ne 'com.aicodelab.desktop') { Stamp-AppId $s; Write-Host "AppUserModelID на ярлыке: $s" }
  }
}
Write-Host "Готово. Запуск: $exe"
