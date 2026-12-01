import { execFile } from 'node:child_process'
import { join } from 'node:path'
import { app, session } from 'electron'
import { chromiumBypassRules, effectiveProxy, noProxyFromWindows, proxyFromResolve, type EffectiveProxy, type ProxySettings } from '@efpat/shared'
import { log } from './log'
import { systemProxyEnv } from './shellEnv'

const PROXY_VARS = ['HTTPS_PROXY', 'https_proxy', 'HTTP_PROXY', 'http_proxy']

/**
 * Окружение для режима «из окружения». macOS: переменных прокси нет (запуск из Dock, в профиле не заданы) — берём
 * системный прокси (scutil). Windows — окружение как есть.
 */
function proxyEnv(): NodeJS.ProcessEnv {
  if (process.platform !== 'darwin' || PROXY_VARS.some((k) => process.env[k])) return process.env
  return { ...process.env, ...systemProxyEnv() }
}

/** Исключения системного прокси Windows (ProxyOverride в настройках интернета пользователя) — записями NO_PROXY. */
function windowsProxyOverride(): Promise<string[]> {
  if (process.platform !== 'win32') return Promise.resolve([])
  const reg = join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'reg.exe')
  const key = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings'
  return new Promise((ok) =>
    execFile(reg, ['query', key, '/v', 'ProxyOverride'], { windowsHide: true, timeout: 5000 }, (e, out) => {
      const m = e ? null : /ProxyOverride\s+REG_\w+\s+(.*)$/m.exec(out)
      ok(m ? noProxyFromWindows(m[1]!.trim()) : [])
    }),
  )
}

/**
 * Системный прокси Windows (как у браузера, с PAC): адрес для дочерних CLI — тот, что Chromium выбрал бы для
 * api.anthropic.com; исключения — ProxyOverride. Прокси не задан или для API — напрямую: url null.
 */
async function systemProxy(): Promise<{ url: string | null; bypass: string[] }> {
  await session.defaultSession.setProxy({ mode: 'system' })
  const url = proxyFromResolve(await session.defaultSession.resolveProxy('https://api.anthropic.com'))
  return { url, bypass: url ? await windowsProxyOverride() : [] }
}

/**
 * Применяет прокси ко всему приложению:
 *  1) session.defaultSession — сетевые запросы окна;
 *  2) app.setProxy — net.fetch в утилитах (engine, history);
 *  3) возвращает EffectiveProxy — его engine подставляет в окружение дочерних CLI.
 * «Из переменных окружения» без переменных (запуск с ярлыка: HTTPS_PROXY часто есть только в терминале) — системный
 * прокси Windows; «Напрямую» — только явным выбором (задача №1).
 */
export async function applyProxy(settings: ProxySettings): Promise<EffectiveProxy> {
  let eff = effectiveProxy(settings, proxyEnv())
  let config: Electron.ProxyConfig = eff.url
    ? { mode: 'fixed_servers', proxyRules: eff.url, proxyBypassRules: chromiumBypassRules(eff.noProxy) }
    : { mode: 'direct' }
  let system = false
  if (settings.mode === 'env' && !eff.url) {
    try {
      // WPAD или недоступный PAC-скрипт могут думать долго, а это — до запуска утилит: не дольше 5 с, потом напрямую
      const sys = await Promise.race([
        systemProxy(),
        new Promise<never>((_, fail) => setTimeout(() => fail(new Error('не ответил за 5 с')), 5000)), // i18n-ignore: только в журнал
      ])
      if (sys.url) {
        system = true
        // окну и net.fetch — системные настройки целиком (PAC и исключения решает Chromium), CLI — адрес и NO_PROXY
        config = { mode: 'system' }
        eff = { url: sys.url, noProxy: [...new Set([...eff.noProxy.split(','), ...sys.bypass])].filter(Boolean).join(',') }
      }
    } catch (e) {
      log.warn(`системный прокси не прочитан: ${(e as Error).message}`)
    }
  }
  await session.defaultSession.setProxy(config)
  await app.setProxy(config)
  log.info(`прокси: ${eff.url ? `${system ? 'системный, ' : ''}${eff.url.replace(/\/\/[^@/]+@/, '//***@')}` : 'напрямую'}`)
  return eff
}
