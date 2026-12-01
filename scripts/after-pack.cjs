// electron-builder afterPack: выставляет предохранители Electron в собранном exe (Windows) или .app (macOS).
// RunAsNode/NodeOptions/инспектор выключены — exe нельзя использовать как голый Node.
const { flipFuses, FuseVersion, FuseV1Options } = require('@electron/fuses')
const fs = require('node:fs')
const path = require('node:path')

const FUSES = {
  version: FuseVersion.V1,
  [FuseV1Options.RunAsNode]: false,
  [FuseV1Options.EnableNodeOptionsEnvironmentVariable]: false,
  [FuseV1Options.EnableNodeCliInspectArguments]: false,
  [FuseV1Options.EnableCookieEncryption]: true,
  [FuseV1Options.OnlyLoadAppFromAsar]: true,
  // хеш app.asar electron-builder встраивает в ресурсы exe (в macOS — в Info.plist) раньше afterPack; подмена asar —
  // отказ запуска (F20)
  [FuseV1Options.EnableEmbeddedAsarIntegrityValidation]: true,
  // приложение грузится с app://, страницам file:// лишние права не нужны
  [FuseV1Options.GrantFileProtocolExtraPrivileges]: false,
}

module.exports = async function afterPack(context) {
  if (context.electronPlatformName === 'darwin') return afterPackMac(context)
  const exe = path.join(context.appOutDir, `${context.packager.appInfo.productFilename}.exe`)
  const fallback = path.join(context.appOutDir, 'AICodeLab.exe')
  const target = fs.existsSync(exe) ? exe : fallback
  await flipFuses(target, FUSES)
  console.log(`  • fuses выставлены: ${path.basename(target)}`)
  // electronDist из node_modules приносит default_app.asar — в сборке он не нужен
  const defaultApp = path.join(context.appOutDir, 'resources', 'default_app.asar')
  fs.rmSync(defaultApp, { force: true })
}

/**
 * macOS: предохранители — до подписи (electron-builder подписывает после afterPack; смена предохранителей ломает
 * подпись, resetAdHocDarwinSignature сразу ставит временную ad-hoc). Ресурсы — Contents/Resources. claude и spawn-helper
 * node-pty — с правом на запуск (из npm оно приходит не всегда).
 */
async function afterPackMac(context) {
  const app = path.join(context.appOutDir, `${context.packager.appInfo.productFilename}.app`)
  await flipFuses(app, { ...FUSES, resetAdHocDarwinSignature: true })
  console.log(`  • fuses выставлены: ${path.basename(app)}`)
  const res = path.join(app, 'Contents', 'Resources')
  fs.rmSync(path.join(res, 'default_app.asar'), { force: true })
  const exec = [path.join(res, 'claude', 'claude')]
  const prebuilds = path.join(res, 'node-pty', 'prebuilds')
  for (const d of fs.existsSync(prebuilds) ? fs.readdirSync(prebuilds) : []) exec.push(path.join(prebuilds, d, 'spawn-helper'))
  for (const f of exec) {
    if (!fs.existsSync(f)) throw new Error(`after-pack: нет ${path.relative(context.appOutDir, f)}`)
    fs.chmodSync(f, 0o755)
  }
}
