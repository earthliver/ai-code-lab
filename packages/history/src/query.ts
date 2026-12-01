import type { Leaf } from '@efpat/shared/history'
import { t } from '@efpat/shared/i18n'
import { normalize } from './text'

export type { Leaf }

export type Node = (Leaf | { t: 'and'; c: Node[] } | { t: 'or'; c: Node[] }) & { neg?: boolean }

export type FieldName =
  | 'in'
  | 'tool'
  | 'model'
  | 'agent'
  | 'is'
  | 'after'
  | 'before'
  | 'date'
  | 'project'
  | 'session'
  | 'branch'
  | 'file'
  | 'tag'
  | 'title'
  | 'source'
  | 'entry'
  | 'has'

export interface FieldFilter {
  field: FieldName
  value: string
  neg: boolean
}

export interface ParsedQuery {
  root: Node | null
  filters: FieldFilter[]
  regex: RegExp | null
  sort?: 'rel' | 'new' | 'old'
  /** понятные пользователю ошибки разбора */
  errors: string[]
}

// русские синонимы полей и значений — часть языка запросов (принимаются при любом языке интерфейса), не переводятся
const FIELD_ALIASES: Record<string, FieldName | 'cmd' | 'sort'> = {
  in: 'in',
  в: 'in', // i18n-ignore
  tool: 'tool',
  инструмент: 'tool', // i18n-ignore
  cmd: 'cmd',
  команда: 'cmd', // i18n-ignore
  model: 'model',
  модель: 'model', // i18n-ignore
  agent: 'agent',
  агент: 'agent', // i18n-ignore
  is: 'is',
  after: 'after',
  после: 'after', // i18n-ignore
  before: 'before',
  до: 'before', // i18n-ignore
  date: 'date',
  дата: 'date', // i18n-ignore
  project: 'project',
  проект: 'project', // i18n-ignore
  session: 'session',
  сессия: 'session', // i18n-ignore
  branch: 'branch',
  ветка: 'branch', // i18n-ignore
  file: 'file',
  файл: 'file', // i18n-ignore
  tag: 'tag',
  тег: 'tag', // i18n-ignore
  title: 'title',
  заголовок: 'title', // i18n-ignore
  source: 'source',
  источник: 'source', // i18n-ignore
  entry: 'entry',
  has: 'has',
  есть: 'has', // i18n-ignore
  sort: 'sort',
}

/** Виды сообщений для in: (и кнопок области поиска). */
export const IN_KINDS: Record<string, string[]> = {
  prompt: ['prompt', 'queued_prompt'],
  запрос: ['prompt', 'queued_prompt'], // i18n-ignore
  answer: ['answer'],
  ответ: ['answer'], // i18n-ignore
  tool: ['tool_call'],
  инструмент: ['tool_call'], // i18n-ignore
  result: ['tool_result'],
  результат: ['tool_result'], // i18n-ignore
  thinking: ['thinking'],
  мысли: ['thinking'], // i18n-ignore
  command: ['command', 'command_output', 'bash'],
  команда: ['command', 'command_output', 'bash'], // i18n-ignore
  summary: ['compact_summary'],
  сводка: ['compact_summary'], // i18n-ignore
  plan: ['plan'],
  план: ['plan'], // i18n-ignore
  subagent: ['subagent_prompt', 'subagent_answer'],
  субагент: ['subagent_prompt', 'subagent_answer'], // i18n-ignore
  title: ['title'],
  заголовок: ['title'], // i18n-ignore
  choice: ['user_choice'],
  выбор: ['user_choice'], // i18n-ignore
  error: ['api_error'],
}

type Tok =
  | { k: 'lp' }
  | { k: 'rp' }
  | { k: 'or' }
  | { k: 'neg' }
  | { k: 'word'; v: string }
  | { k: 'phrase'; v: string }
  | { k: 'field'; name: string; v: string }
  | { k: 'regex'; v: string; flags: string }

function tokenize(q: string): Tok[] {
  const out: Tok[] = []
  let i = 0
  const n = q.length
  const readQuoted = (): string => {
    // курсор на открывающей кавычке
    const close = q[i] === '«' ? '»' : '"'
    i++
    let s = ''
    while (i < n && q[i] !== close) s += q[i++]
    i++
    return s
  }
  while (i < n) {
    const ch = q[i]!
    if (/\s/.test(ch)) {
      i++
      continue
    }
    if (ch === '(') {
      out.push({ k: 'lp' })
      i++
      continue
    }
    if (ch === ')') {
      out.push({ k: 'rp' })
      i++
      continue
    }
    if (ch === '-' && i + 1 < n && !/\s/.test(q[i + 1]!) && (i === 0 || /[\s(]/.test(q[i - 1]!))) {
      out.push({ k: 'neg' })
      i++
      continue
    }
    if (ch === '"' || ch === '«') {
      out.push({ k: 'phrase', v: readQuoted() })
      continue
    }
    if (ch === '/' && (i === 0 || /[\s(]/.test(q[i - 1]!))) {
      // /регулярное выражение/флаги
      let j = i + 1
      let body = ''
      while (j < n && q[j] !== '/') {
        if (q[j] === '\\' && j + 1 < n) body += q[j++]
        body += q[j++]
      }
      if (j < n) {
        j++
        let flags = ''
        while (j < n && /[imsu]/.test(q[j]!)) flags += q[j++]
        out.push({ k: 'regex', v: body, flags })
        i = j
        continue
      }
    }
    // слово или поле:значение
    let s = ''
    while (i < n && !/[\s()]/.test(q[i]!)) {
      if (s.endsWith(':') && (q[i] === '"' || q[i] === '«')) {
        s += readQuoted()
        break
      }
      s += q[i++]
    }
    const m = /^([^:]+):(.+)$/.exec(s)
    if (m && FIELD_ALIASES[m[1]!.toLowerCase()]) out.push({ k: 'field', name: m[1]!.toLowerCase(), v: m[2]! })
    else if (s === 'OR' || s === 'ИЛИ' || s === '|') out.push({ k: 'or' }) // i18n-ignore синтаксис запроса
    else if (s) out.push({ k: 'word', v: s })
  }
  return out
}

/** Слово запроса → лист дерева по его форме (*под*, пре*, обычное). */
function leafOf(raw: string): Leaf | null {
  if (raw.startsWith('*')) {
    const v = normalize(raw.replace(/^\*+|\*+$/g, ''))
    return v ? { t: 'sub', v } : null
  }
  if (raw.endsWith('*')) {
    const v = normalize(raw.replace(/\*+$/, ''))
    return v ? { t: 'prefix', v } : null
  }
  const v = normalize(raw)
  return v ? { t: 'word', v } : null
}

export function parseQuery(input: string): ParsedQuery {
  const toks = tokenize(input)
  const res: ParsedQuery = { root: null, filters: [], regex: null, errors: [] }
  let pos = 0

  const parseOr = (): Node | null => {
    const parts: Node[] = []
    let cur = parseAnd()
    if (cur) parts.push(cur)
    while (toks[pos]?.k === 'or') {
      pos++
      cur = parseAnd()
      if (cur) parts.push(cur)
    }
    if (!parts.length) return null
    return parts.length === 1 ? parts[0]! : { t: 'or', c: parts }
  }

  const parseAnd = (): Node | null => {
    const parts: Node[] = []
    for (;;) {
      const tok = toks[pos]
      if (!tok || tok.k === 'or' || tok.k === 'rp') break
      const node = parseUnary()
      if (node) parts.push(node)
    }
    if (!parts.length) return null
    return parts.length === 1 ? parts[0]! : { t: 'and', c: parts }
  }

  const parseUnary = (): Node | null => {
    let neg = false
    while (toks[pos]?.k === 'neg') {
      neg = !neg
      pos++
    }
    const tok = toks[pos++]
    if (!tok) return null
    if (tok.k === 'lp') {
      const inner = parseOr()
      if (toks[pos]?.k === 'rp') pos++
      else res.errors.push(t('Не хватает закрывающей скобки'))
      return inner ? { ...inner, neg: neg ? !inner.neg : inner.neg } : null
    }
    if (tok.k === 'phrase') {
      const v = normalize(tok.v.trim())
      return v ? { t: 'phrase', v, neg } : null
    }
    if (tok.k === 'word') {
      const leaf = leafOf(tok.v)
      return leaf ? { ...leaf, neg } : null
    }
    if (tok.k === 'regex') {
      try {
        res.regex = new RegExp(tok.v, tok.flags.includes('i') ? tok.flags : `${tok.flags}i`)
      } catch {
        res.errors.push(t('Неверное регулярное выражение /{re}/', { re: tok.v }))
      }
      return null
    }
    if (tok.k === 'field') {
      const name = FIELD_ALIASES[tok.name]!
      if (name === 'sort') {
        const v = tok.v.toLowerCase()
        res.sort = v === 'new' || v === 'новые' ? 'new' : v === 'old' || v === 'старые' ? 'old' : 'rel' // i18n-ignore синтаксис запроса
        return null
      }
      if (name === 'cmd') {
        const v = normalize(tok.v.replace(/\*+$/, ''))
        return v ? { t: 'cmd', v, neg } : null
      }
      res.filters.push({ field: name, value: tok.v, neg })
      return null
    }
    return null
  }

  while (pos < toks.length) {
    const before = pos
    const node = parseOr()
    if (node) res.root = res.root ? { t: 'and', c: [res.root, node] } : node
    if (toks[pos]?.k === 'rp') {
      res.errors.push(t('Лишняя закрывающая скобка'))
      pos++
    }
    if (pos === before) pos++
  }
  return res
}

/** Все листья дерева без отрицания — для подсветки в сниппетах. */
export function positiveLeaves(node: Node | null, neg = false, out: Leaf[] = []): Leaf[] {
  if (!node) return out
  const n = neg !== !!node.neg
  if (node.t === 'and' || node.t === 'or') for (const c of node.c) positiveLeaves(c, n, out)
  else if (!n) out.push(node)
  return out
}

const DAY = 86_400_000

/** Дата из значения поля: 2026-09-01, 2026-09, today, yesterday, week, month, -7d, -2w, -1m. Местное время. */
export function parseDateRange(v: string, now = new Date()): [number, number] | null {
  const s = v.toLowerCase().trim()
  const startOfDay = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()
  const today = startOfDay(now)
  // русские значения дат — часть языка запросов, не переводятся
  if (s === 'today' || s === 'сегодня') return [today, today + DAY] // i18n-ignore
  if (s === 'yesterday' || s === 'вчера') return [today - DAY, today] // i18n-ignore
  if (s === 'week' || s === 'неделя') return [today - 6 * DAY, today + DAY] // i18n-ignore
  if (s === 'month' || s === 'месяц') return [today - 29 * DAY, today + DAY] // i18n-ignore
  const rel = /^-(\d+)([dwmдн]|нед|мес)?$/.exec(s) // i18n-ignore
  if (rel) {
    const n = Number(rel[1])
    const unit = rel[2] ?? 'd'
    const days = unit === 'w' || unit === 'н' || unit === 'нед' ? 7 * n : unit === 'm' || unit === 'мес' ? 30 * n : n // i18n-ignore
    return [today - days * DAY, Number.MAX_SAFE_INTEGER]
  }
  const ym = /^(\d{4})-(\d{1,2})$/.exec(s)
  if (ym) {
    const a = new Date(Number(ym[1]), Number(ym[2]) - 1, 1).getTime()
    const b = new Date(Number(ym[1]), Number(ym[2]), 1).getTime()
    return [a, b]
  }
  const ymd = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(s) ?? /^(\d{1,2})\.(\d{1,2})\.(\d{4})$/.exec(s)
  if (ymd) {
    const [y, m, d] = ymd[0].includes('.') ? [Number(ymd[3]), Number(ymd[2]), Number(ymd[1])] : [Number(ymd[1]), Number(ymd[2]), Number(ymd[3])]
    const a = new Date(y, m - 1, d).getTime()
    return [a, a + DAY]
  }
  return null
}
