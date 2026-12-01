/**
 * Политика лицензий поставляемого кода. Продукт распространяется, поэтому в бандле допустимы только разрешительные
 * лицензии. Копилефт (GPL, AGPL, LGPL в JS — его не отделить от нашего бандла), SSPL, BUSL, некоммерческие и
 * неизвестные лицензии сборку валят. Java-часть (MPXJ под LGPL отдельным jar, JRE под GPLv2 + Classpath Exception)
 * проверяется отдельно, по converter/deps.json.
 */
export const ALLOWED = new Set([
  'MIT',
  'MIT-0',
  'ISC',
  'BSD-2-Clause',
  'BSD-3-Clause',
  '0BSD',
  'Apache-2.0',
  'BlueOak-1.0.0',
  'CC0-1.0',
  'Unlicense',
  'Zlib',
  'OFL-1.1',
  // шрифт Ubuntu Sans Mono (стиль «Колба»): свободная лицензия шрифта, распространение разрешено
  'UFL-1.0',
  // значки codicons: свободная, нужна ссылка на автора — она в THIRD_PARTY_NOTICES
  'CC-BY-4.0',
  // elkjs (раскладка mermaid): слабый копилефт на уровне файлов, поставляется без изменений — исходники у автора
  'EPL-2.0',
  'Python-2.0',
])

const DENIED = /^(A?GPL|LGPL|SSPL|BUSL|CC-BY-NC|CC-BY-ND|Commons-Clause|UNLICENSED)/i

/** Пакеты без поля license в package.json: лицензия — по файлу license в самом пакете. */
const FROM_LICENSE_FILE = { khroma: 'MIT' }

/** Лицензия из package.json: строка SPDX, объект {type} или старый массив licenses. */
export function licenseOf(pkg) {
  if (!pkg.license && !pkg.licenses && FROM_LICENSE_FILE[pkg.name]) return FROM_LICENSE_FILE[pkg.name]
  if (typeof pkg.license === 'string') return pkg.license.trim()
  if (pkg.license && typeof pkg.license.type === 'string') return pkg.license.type.trim()
  if (Array.isArray(pkg.licenses) && pkg.licenses.length) return pkg.licenses.map((l) => (typeof l === 'string' ? l : l.type)).join(' OR ')
  return ''
}

/**
 * Решение по выражению SPDX: 'allowed' | 'denied' | 'unknown'. «A OR B» — достаточно одной разрешённой,
 * «A AND B» — нужны все; «WITH исключение» для JS не спасает копилефт.
 */
export function classify(expr) {
  const e = String(expr ?? '').trim().replace(/^\((.*)\)$/, '$1').trim()
  if (!e) return 'unknown'
  if (/\s+OR\s+/i.test(e)) {
    const parts = e.split(/\s+OR\s+/i).map(classify)
    return parts.includes('allowed') ? 'allowed' : parts.includes('denied') ? 'denied' : 'unknown'
  }
  if (/\s+AND\s+/i.test(e)) {
    const parts = e.split(/\s+AND\s+/i).map(classify)
    return parts.every((p) => p === 'allowed') ? 'allowed' : parts.includes('denied') ? 'denied' : 'unknown'
  }
  const id = e.split(/\s+WITH\s+/i)[0].trim()
  if (DENIED.test(id)) return 'denied'
  return ALLOWED.has(id) ? 'allowed' : 'unknown'
}
