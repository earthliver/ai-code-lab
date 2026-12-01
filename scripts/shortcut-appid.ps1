<#
.SYNOPSIS
  AppUserModelID на ярлыке AI Code Lab (System.AppUserModel.ID).

.DESCRIPTION
  Windows собирает кнопки на панели задач по AppUserModelID окна (app.setAppUserModelId в main) и берёт значок
  кнопки из ярлыка с тем же ID. Без ID на ярлыке значок брался из любого процесса с этим ID — 21.10.2026 на кнопке
  установленного приложения оказался атом Electron от проверочных запусков. Установщик (NSIS electron-builder)
  ставит ID сам; этот скрипт — для scripts\install-local.ps1 и для починки уже созданных ярлыков.

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File scripts\shortcut-appid.ps1 "<Пуск>\AI Code Lab.lnk" "<Рабочий стол>\AI Code Lab.lnk"

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File scripts\shortcut-appid.ps1 x.lnk -Check
#>
[CmdletBinding(PositionalBinding = $false)]
param(
  # ярлыки — подряд, через пробел (при запуске через -File массив «a, b» не передаётся)
  [Parameter(Position = 0, ValueFromRemainingArguments = $true)][string[]]$Path,
  # только по имени: путь, попавший сюда по ошибке, отвергается проверкой
  [ValidatePattern('^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$')][string]$AppId = 'com.aicodelab.desktop',
  # только прочитать ID с ярлыков
  [switch]$Check
)

if (-not ('EfpatLnk.Aumid' -as [type])) {
  Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
namespace EfpatLnk {
  [ComImport, Guid("00021401-0000-0000-C000-000000000046")] class CShellLink { }

  [ComImport, InterfaceType(ComInterfaceType.InterfaceIsIUnknown), Guid("0000010b-0000-0000-C000-000000000046")]
  interface IPersistFile {
    void GetClassID(out Guid pClassID);
    [PreserveSig] int IsDirty();
    void Load([MarshalAs(UnmanagedType.LPWStr)] string pszFileName, uint dwMode);
    void Save([MarshalAs(UnmanagedType.LPWStr)] string pszFileName, [MarshalAs(UnmanagedType.Bool)] bool fRemember);
    void SaveCompleted([MarshalAs(UnmanagedType.LPWStr)] string pszFileName);
    void GetCurFile([MarshalAs(UnmanagedType.LPWStr)] out string ppszFileName);
  }

  [StructLayout(LayoutKind.Sequential, Pack = 4)] struct PropertyKey { public Guid fmtid; public uint pid; }

  // PROPVARIANT: тип в первых двух байтах, указатель на строку (VT_LPWSTR) — со смещения 8; размер на x64 — 24
  [StructLayout(LayoutKind.Explicit, Size = 24)] struct PropVariant { [FieldOffset(0)] public ushort vt; [FieldOffset(8)] public IntPtr p; }

  [ComImport, InterfaceType(ComInterfaceType.InterfaceIsIUnknown), Guid("886D8EEB-8CF2-4446-8D02-CDBA1DBDCF99")]
  interface IPropertyStore {
    void GetCount(out uint cProps);
    void GetAt(uint iProp, out PropertyKey pkey);
    void GetValue(ref PropertyKey key, out PropVariant pv);
    void SetValue(ref PropertyKey key, ref PropVariant pv);
    void Commit();
  }

  public static class Aumid {
    const ushort VT_LPWSTR = 31;
    // PKEY_AppUserModel_ID
    static PropertyKey Key() { return new PropertyKey { fmtid = new Guid("9F4C2855-9F79-4B39-A8D0-E1D42DE1D5F3"), pid = 5 }; }

    public static void Set(string path, string id) {
      var link = new CShellLink();
      try {
        ((IPersistFile)link).Load(path, 2); // STGM_READWRITE
        var key = Key();
        var pv = new PropVariant { vt = VT_LPWSTR, p = Marshal.StringToCoTaskMemUni(id) };
        try {
          ((IPropertyStore)link).SetValue(ref key, ref pv);
          ((IPropertyStore)link).Commit();
        } finally { Marshal.FreeCoTaskMem(pv.p); }
        ((IPersistFile)link).Save(path, true);
      } finally { Marshal.ReleaseComObject(link); }
    }

    public static string Get(string path) {
      var link = new CShellLink();
      try {
        ((IPersistFile)link).Load(path, 0); // STGM_READ
        var key = Key();
        PropVariant pv;
        ((IPropertyStore)link).GetValue(ref key, out pv);
        if (pv.vt != VT_LPWSTR || pv.p == IntPtr.Zero) return null;
        try { return Marshal.PtrToStringUni(pv.p); } finally { Marshal.FreeCoTaskMem(pv.p); }
      } finally { Marshal.ReleaseComObject(link); }
    }
  }
}
'@
}

function Set-ShortcutAppId([string]$LinkPath, [string]$Id = $AppId) {
  [EfpatLnk.Aumid]::Set([IO.Path]::GetFullPath($LinkPath), $Id)
}

function Get-ShortcutAppId([string]$LinkPath) {
  [EfpatLnk.Aumid]::Get([IO.Path]::GetFullPath($LinkPath))
}

# запуск файлом (а не точкой из install-local.ps1): поставить или прочитать ID на указанных ярлыках
foreach ($p in $Path) {
  if (-not (Test-Path -LiteralPath $p)) { Write-Warning "Нет ярлыка: $p"; continue }
  if (-not $Check) { Set-ShortcutAppId $p }
  $got = Get-ShortcutAppId $p
  Write-Host ("{0}: {1}" -f $p, $(if ($got) { $got } else { '(нет AppUserModelID)' }))
}
