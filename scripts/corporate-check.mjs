/**
 * Логика проверки «без корпоративного» (без ввода-вывода — тестируется). Перенесена из Throughline (тот же автор).
 *
 * 1) Словарь запрещённых терминов хранится ВНЕ репозитория и только солёными хешами: sha256(соль + термин), термин —
 *    1–3 слова в нижнем регистре через пробел (так `gitlab.corp.example` содержит пару «corp example»). Сам текст
 *    терминов в ядре не живёт — иначе проверка сама выдала бы то, что прячет.
 * 2) Шаблоны, которым словарь не нужен: GUID (идентификаторы тенантов и приложений), customfield_<n> и cf1<4 цифры>
 *    (поля конкретной JIRA), почта не на example-доменах, частные IP-адреса.
 * Строка с пометкой `corporate-check: allow` пропускается — для осознанных исключений (синтетика в тестах).
 */
import { createHash } from 'node:crypto'

export const MAX_WORDS = 3

/** Слова текста: буквы и цифры любых алфавитов, нижний регистр. */
export function words(text) {
  return Array.from(String(text).toLowerCase().matchAll(/[\p{L}\p{N}]+/gu), (m) => m[0])
}

/** Термин в каноническом виде: «Secret_System» → «secret system». Пустая строка — термин не годится. */
export function normalizeTerm(term) {
  const w = words(term)
  return w.length >= 1 && w.length <= MAX_WORDS ? w.join(' ') : ''
}

export function hashTerm(salt, normalized) {
  return createHash('sha256').update(salt + normalized, 'utf8').digest('hex')
}

/** Разбор файла словаря: первая строка `salt:<hex>`, дальше по хешу в строке; # — комментарии. */
export function parseDenylist(text) {
  const lines = String(text).split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith('#'))
  const head = lines.shift() ?? ''
  if (!head.startsWith('salt:')) throw new Error('denylist: первая строка должна быть salt:<hex>')
  return { salt: head.slice(5), hashes: new Set(lines.filter((l) => /^[0-9a-f]{64}$/.test(l))) }
}

/**
 * Находки по словарю в строке: номера слов не нужны — достаточно факта и длины n-граммы. minSingle — короче скольких
 * букв одно слово не считается (бандл: в минифицированном коде чужих библиотек короткие имена совпадают случайно).
 */
export function denylistHits(line, list, minSingle = 0) {
  if (!list || list.hashes.size === 0) return []
  const w = words(line)
  const hits = []
  for (let i = 0; i < w.length; i++)
    for (let n = 1; n <= MAX_WORDS && i + n <= w.length; n++) {
      if (n === 1 && w[i].length < minSingle) continue
      if (list.hashes.has(hashTerm(list.salt, w.slice(i, i + n).join(' ')))) hits.push(`термин из словаря (${n} сл.)`)
    }
  return hits
}

// почта на example-доменах и служебная GitHub — не чья-то настоящая
const EXAMPLE_MAIL = /@(?:[\w-]+\.)*(?:example\.(?:com|org|net|invalid)|users\.noreply\.github\.com)$/i
// публичный адрес автора (README, NOTICE, «О программе», коммерческая лицензия) — виден намеренно
const PUBLIC_MAIL = new Set(['earthliver@gmail.com'])
const PATTERNS = [
  ['GUID', /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/i],
  ['поле JIRA', /\bcustomfield_\d+\b|\bcf1\d{4}\b/i],
  ['частный IP', /\b(?:10\.\d{1,3}|192\.168|172\.(?:1[6-9]|2\d|3[01]))\.\d{1,3}\.\d{1,3}\b/],
]

/** Находки по шаблонам в строке исходника (не бандла: в чужих библиотеках бывают и почты, и GUID). */
export function patternHits(line) {
  const hits = []
  for (const [name, re] of PATTERNS) if (re.test(line)) hits.push(name)
  // адреса git (`git@host:путь`) и учётка в URL (`https://u:token@host`) — не почта; хосты в них ловит словарь
  const text = line.replace(/[a-z][\w+.-]*:\/\/\S+/gi, ' ').replace(/\bgit@[\w.-]+:/g, ' ')
  for (const m of text.matchAll(/[\w.+-]+@(?:[\w-]+\.)+[a-z]{2,}/gi)) if (!EXAMPLE_MAIL.test(m[0]) && !PUBLIC_MAIL.has(m[0].toLowerCase())) hits.push('почта не на example-домене')
  return hits
}

/**
 * Файлы, где шаблоны не применяются (словарь — применяется): сгенерированные списки зависимостей, тесты и фикстуры
 * (там синтетические id сессий, 127.0.0.1, выдуманная почта), публичные GUID интерфейсов Windows (COM), тексты чужих
 * лицензий (THIRD_PARTY_NOTICES — в них почта авторов библиотек).
 */
export const PATTERN_EXEMPT = new Set(['package-lock.json', 'scripts/shortcut-appid.ps1', 'tools/design-shots.mjs', 'THIRD_PARTY_NOTICES.md'])
export const patternExempt = (path) => PATTERN_EXEMPT.has(path) || /(^|\/)(e2e|fixtures|testing)\/|\.test\.[cm]?[jt]sx?$/.test(path)

export const ALLOW_MARK = 'corporate-check: allow'
