import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import type { ProviderKind, StopReason, TokenUsage } from '@efpat/shared/agent'
import { t } from '@efpat/shared/i18n'

/**
 * Журналы чатов приложения (API, локальные модели, Grok): сами провайдеры историю не хранят.
 * Файл `<папка>/<провайдер>/<ГГГГ-ММ>/<id>.jsonl`, строки только дописываются:
 *   {t:'meta'} — первая строка: провайдер, аккаунт, модель, папка, откуда форк;
 *   {t:'user'} / {t:'assistant'} — реплики; {t:'title'} — переименование.
 * Их же индексирует history (источник app) — чаты находятся поиском.
 */
export interface TranscriptMeta {
  t: 'meta'
  v: 1
  id: string
  provider: ProviderKind
  accountId?: string
  accountLabel?: string
  model?: string
  cwd?: string
  createdAt: number
  forkOf?: { id: string; at?: string }
}

export interface TranscriptUser {
  t: 'user'
  id: string
  ts: number
  text: string
  images?: number
}

export interface TranscriptAssistant {
  t: 'assistant'
  id: string
  ts: number
  model?: string
  text: string
  thinking?: string
  stop: StopReason
  usage?: TokenUsage
  costUsd?: number
  error?: string
}

export type TranscriptLine = TranscriptMeta | TranscriptUser | TranscriptAssistant | { t: 'title'; ts: number; title: string }

export interface LoadedTranscript {
  path: string
  meta: TranscriptMeta | null
  lines: TranscriptLine[]
}

const ID_RE = /^[0-9a-zA-Z][0-9a-zA-Z_-]{7,80}$/
const PROVIDER_DIRS: ProviderKind[] = ['anthropic-api', 'openai-api', 'local-openai', 'grok-subscription', 'codex-chatgpt', 'claude-subscription']

export function parseTranscript(text: string): { meta: TranscriptMeta | null; lines: TranscriptLine[] } {
  const lines: TranscriptLine[] = []
  let meta: TranscriptMeta | null = null
  for (const raw of text.split(/\r?\n/)) {
    if (!raw.trim()) continue
    try {
      const l = JSON.parse(raw) as TranscriptLine
      if (l.t === 'meta') meta ??= l
      else if (l.t === 'user' || l.t === 'assistant' || l.t === 'title') lines.push(l)
    } catch {
      // обрывок строки после сбоя — пропускаем
    }
  }
  return { meta, lines }
}

export class TranscriptStore {
  constructor(readonly root: string) {}

  static isId(id: string): boolean {
    return ID_RE.test(id)
  }

  private month(ts: number): string {
    const d = new Date(ts)
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`
  }

  /** Найти журнал по id (провайдер известен — быстрее). */
  find(id: string, provider?: ProviderKind): string | null {
    if (!ID_RE.test(id)) return null
    for (const p of provider ? [provider] : PROVIDER_DIRS) {
      const dir = join(this.root, p)
      if (!existsSync(dir)) continue
      for (const m of readdirSync(dir).sort().reverse()) {
        const f = join(dir, m, `${id}.jsonl`)
        if (existsSync(f)) return f
      }
    }
    return null
  }

  load(id: string, provider?: ProviderKind): LoadedTranscript | null {
    const path = this.find(id, provider)
    if (!path) return null
    return { path, ...parseTranscript(readFileSync(path, 'utf8')) }
  }

  /** Новый журнал (первая строка — meta). */
  create(meta: Omit<TranscriptMeta, 't' | 'v'>): string {
    if (!ID_RE.test(meta.id)) throw new Error(t('Недопустимый id журнала'))
    const dir = join(this.root, meta.provider, this.month(meta.createdAt))
    mkdirSync(dir, { recursive: true })
    const path = join(dir, `${meta.id}.jsonl`)
    if (!existsSync(path)) appendFileSync(path, `${JSON.stringify({ t: 'meta', v: 1, ...meta })}\n`, 'utf8')
    return path
  }

  append(path: string, line: TranscriptLine): void {
    appendFileSync(path, `${JSON.stringify(line)}\n`, 'utf8')
  }

  size(path: string): number {
    try {
      return statSync(path).size
    } catch {
      return 0
    }
  }
}
