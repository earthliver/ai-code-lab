import { toolKindOf, type TranscriptItem } from '@efpat/shared/agent'
import type { Anchor, TranscriptView } from '@efpat/shared/history'
import { locale, t } from '@efpat/shared/i18n'
import type { IndexStore } from './store'

export type { Anchor, TranscriptView }
import { FLAG } from './parse'
import { readRange } from './jsonl'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Row = Record<string, any>

const MAX_ROWS = 60_000

export function loadTranscript(store: IndexStore, session: string, agentId = ''): TranscriptView {
  const rows = store.db
    .prepare(
      `SELECT id, uuid, block, kind, ts, model, tool, ref, flags, body, data FROM msg INDEXED BY msg_order
       WHERE session = ? AND agent_id = ? AND seq >= 0 ORDER BY seq, block LIMIT ${MAX_ROWS}`,
    )
    .all(session, agentId) as Row[]
  const items: TranscriptItem[] = []
  const anchors: Record<string, Anchor> = {}
  const byUuid: Record<string, string> = {}
  const toolIdx = new Map<string, number>()
  // команда «!» из журнала (bash-input и вслед вывод) — той же карточкой Bash, что в живом чате: id `bang:…` даёт ей
  // жёлтую полосу «запустил пользователь» (после перезапуска была пузырём запроса и блоком вывода)
  let bangAt: number | undefined
  const plans = new Map<string, string>()
  for (const r of rows) if (r.kind === 'plan' && r.ref) plans.set(r.ref, r.body)

  const add = (it: TranscriptItem, r: Row, extra: Partial<Anchor> = {}) => {
    items.push(it)
    anchors[it.id] = { msgId: r.id, uuid: r.uuid, block: r.block, kind: r.kind, ts: r.ts, truncated: (r.flags & FLAG.TRUNCATED) !== 0, ...extra }
    byUuid[r.uuid] ??= it.id
  }
  const data = (r: Row): Row => {
    try {
      return r.data ? JSON.parse(r.data) : {}
    } catch {
      return {}
    }
  }

  for (const r of rows) {
    const id = `${r.uuid}:${r.block}`
    switch (r.kind) {
      case 'prompt':
      case 'queued_prompt':
      case 'subagent_prompt': {
        const d = data(r)
        add({ kind: 'prompt', id, text: r.body, ts: r.ts, queued: r.kind === 'queued_prompt' || undefined, images: d.images }, r, { parent: d.parent ?? null })
        break
      }
      case 'command':
        add({ kind: 'prompt', id, text: r.body, ts: r.ts }, r)
        break
      case 'bash':
        bangAt = items.length
        add(
          {
            kind: 'tool',
            id: `bang:${id}`,
            name: 'Bash',
            toolKind: 'shell',
            input: { command: r.body, description: `! ${r.body.split('\n')[0]}` },
            inputPartial: false,
            status: 'done',
            startedAt: r.ts,
          },
          r,
        )
        continue
      case 'answer':
        add({ kind: 'text', id, text: r.body, streaming: false }, r)
        break
      case 'thinking':
        add({ kind: 'thinking', id, text: r.body, streaming: false }, r)
        break
      case 'tool_call': {
        const d = data(r)
        let input = d.input ?? {}
        const tid = r.ref ?? id
        if (r.tool === 'ExitPlanMode' && input && typeof input === 'object') {
          const { plan: _p, ...rest } = input as Row
          input = rest
        }
        toolIdx.set(tid, items.length)
        add(
          {
            kind: 'tool',
            id: tid,
            name: r.tool ?? 'tool',
            toolKind: toolKindOf(r.tool ?? ''),
            input,
            inputPartial: false,
            status: 'stopped',
            startedAt: r.ts,
          },
          r,
        )
        const plan = r.ref ? plans.get(r.ref) : undefined
        if (plan) add({ kind: 'summary', id: `${id}:plan`, title: t('План'), text: plan, open: true }, r)
        break
      }
      case 'tool_result': {
        const at = r.ref ? toolIdx.get(r.ref) : undefined
        const ok = (r.flags & FLAG.ERROR) === 0
        if (at !== undefined) {
          const it = items[at]
          if (it?.kind === 'tool') {
            items[at] = { ...it, status: ok ? 'done' : 'error', result: { ok, text: r.body, truncated: (r.flags & FLAG.TRUNCATED) !== 0 } }
            anchors[`${it.id}:result`] = { msgId: r.id, uuid: r.uuid, block: r.block, kind: r.kind, ts: r.ts, truncated: (r.flags & FLAG.TRUNCATED) !== 0 }
            byUuid[r.uuid] ??= it.id
          }
        }
        break
      }
      case 'user_choice':
        // карточка AskUserQuestion в ленте скрыта (в чате она интерактивная) — ответ показываем блоком
        add({ kind: 'summary', id, title: t('Ответ на вопрос'), text: r.body.split('\n').map((l: string) => `- ${l}`).join('\n'), open: true }, r)
        break
      case 'subagent_answer':
        add({ kind: 'summary', id, title: data(r).status ? t('Итог субагента · {status}', { status: data(r).status }) : t('Итог субагента'), text: r.body }, r)
        break
      case 'compact_summary':
        add({ kind: 'summary', id, title: t('Сводка после сжатия контекста'), text: r.body }, r)
        break
      case 'command_output': {
        // вывод сразу за командой «!» — в её карточку
        const bang = bangAt !== undefined ? items[bangAt] : undefined
        if (bang?.kind === 'tool') {
          const text = [bang.result?.text, r.body].filter(Boolean).join('\n')
          items[bangAt!] = { ...bang, result: { ok: true, text: text || t('Команда ничего не вывела'), truncated: (r.flags & FLAG.TRUNCATED) !== 0 } }
          continue
        }
        add({ kind: 'summary', id, title: t('Вывод команды'), text: '```\n' + r.body + '\n```', open: true }, r)
        break
      }
      case 'plan':
        // план вне ExitPlanMode (файл плана) или без вызова инструмента
        if (!r.ref) add({ kind: 'summary', id, title: t('План'), text: r.body, open: true }, r)
        break
      case 'system': {
        const d = data(r)
        if (r.tool === 'compact') add({ kind: 'compacted', id, trigger: d.trigger === 'manual' ? 'manual' : 'auto', preTokens: d.preTokens }, r)
        else add({ kind: 'summary', id, title: r.tool === 'away_summary' ? t('Пока вас не было') : t('Служебное сообщение'), text: r.body }, r)
        break
      }
      case 'api_error':
        // без подробностей в индексе лежит запасное «Ошибка API» (parse.ts) — показываем его на языке окна
        add({ kind: 'notice', id, level: 'warning', text: r.body === 'Ошибка API' ? t('Ошибка API') : t('Ошибка API: {error}', { error: r.body }) }, r) // i18n-ignore сравнение с текстом из индекса
        break
      case 'interrupt':
        add({ kind: 'notice', id, level: 'warning', text: t('Прервано пользователем') }, r)
        break
    }
    // любая другая запись — вывод уже не к команде «!»
    bangAt = undefined
  }
  // модель последнего ответа — значок вкладки транскрипта
  let lastModel: string | undefined
  for (let i = rows.length - 1; i >= 0 && !lastModel; i--) if (rows[i]!.model && rows[i]!.model !== '<synthetic>') lastModel = String(rows[i]!.model)
  return { session, agentId, items, anchors, byUuid, rows: rows.length, lastModel }
}

/** Полный текст сообщения из исходного журнала (у индекса — обрезанный). */
export async function msgRaw(store: IndexStore, msgId: number): Promise<{ text?: string; input?: unknown } | null> {
  const r = store.db
    .prepare('SELECT m.kind, m.block, m.ref, m.byte_off, m.byte_len, f.path FROM msg m JOIN source_file f ON f.id = m.file_id WHERE m.id = ?')
    .get(msgId) as Row | undefined
  if (!r || r.byte_off == null) return null
  const rec = JSON.parse(await readRange(r.path, r.byte_off, r.byte_len))
  const content = rec?.message?.content
  if (r.kind === 'tool_call') {
    const b = Array.isArray(content) ? content.find((x: Row) => x?.type === 'tool_use' && x.id === r.ref) : null
    return b ? { input: b.input } : null
  }
  if (r.kind === 'tool_result') {
    const b = Array.isArray(content) ? content.find((x: Row) => x?.type === 'tool_result' && x.tool_use_id === r.ref) : null
    if (!b) return null
    const c = b.content
    const text = typeof c === 'string' ? c : Array.isArray(c) ? c.filter((x: Row) => x?.type === 'text').map((x: Row) => x.text).join('\n') : ''
    return { text }
  }
  if (typeof content === 'string') return { text: content }
  if (Array.isArray(content)) {
    const b = content[r.block]
    return { text: b?.text ?? b?.thinking ?? '' }
  }
  if (rec?.attachment?.prompt) return { text: String(rec.attachment.prompt) }
  return null
}

/** Markdown-выгрузка сессии: запросы, ответы, краткие строки об инструментах. Подписи — на языке интерфейса. */
export function exportMarkdown(store: IndexStore, session: string, title: string, meta: { project?: string | null; startedAt?: number | null }): string {
  const view = loadTranscript(store, session)
  const fmt = (ts?: number | null) => (ts ? new Date(ts).toLocaleString(locale()) : '')
  const out: string[] = [`# ${title}`, '', [meta.project, fmt(meta.startedAt)].filter(Boolean).join(' · '), '']
  for (const it of view.items) {
    switch (it.kind) {
      case 'prompt':
        out.push(`## ${t('Запрос')}`, '', it.text, '')
        break
      case 'text':
        out.push(it.text, '')
        break
      case 'tool': {
        const i = (it.input ?? {}) as Row
        const what = i.command ?? i.file_path ?? i.pattern ?? i.url ?? i.query ?? i.description ?? ''
        out.push(`> **${it.name}**${what ? ` \`${String(what).split('\n')[0]!.slice(0, 200)}\`` : ''}${it.status === 'error' ? ` — ${t('ошибка')}` : ''}`, '')
        break
      }
      case 'summary':
        out.push(`**${it.title}**`, '', it.text, '')
        break
      case 'notice':
        out.push(`_${it.text}_`, '')
        break
      case 'compacted':
        out.push(`_${t('Контекст сжат')}_`, '')
        break
    }
  }
  return out.join('\n')
}
