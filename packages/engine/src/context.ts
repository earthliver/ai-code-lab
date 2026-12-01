import type { EffectiveProxy } from '@efpat/shared'
import type { ModelChoice } from '@efpat/shared/agent'

/** Всё, что движку даёт хост (утилита Electron): без импорта electron в самом движке. */
export interface EngineContext {
  claudeExe: string
  proxy: EffectiveProxy
  appVersion: string
  /** HTTP через прокси приложения (в утилите — net.fetch) */
  fetch: typeof fetch
  /** HTTP напрямую, мимо прокси (локальные модели в сети компании) */
  directFetch: typeof fetch
  /** grok.exe (Grok Build), если установлен */
  grokExe: string | null
  /** codex.exe (Codex CLI, глобальный npm пользователя), если установлен; в тестах — скрипт-подделка app-server */
  codexExe?: string | null
  /** журналы чатов приложения (API, локальные модели, Grok) */
  transcriptsDir: string
  /** папка ~/.claude (или CLAUDE_CONFIG_DIR) */
  claudeConfigDir: string
  log: (level: 'debug' | 'info' | 'warn' | 'error', msg: string) => void
  onModels?: (models: ModelChoice[]) => void
  /** доверена ли рабочая папка агенту: грузить ли из неё настройки проекта Claude Code (хуки/MCP/env). Нет — только user (F3) */
  trustCheck?: (cwd: string) => Promise<boolean>
  /** «Работать только при подключённом VPN» (присылает main): нет сети — запросы к моделям не уходят (vpn.ts) */
  vpn?: { required: boolean; up: boolean }
  /** сжатие в простое (sessions/idleCompact.ts), из «Настройки» → «Чат» (присылает main) */
  idleCompact?: { enabled: boolean; minTokens: number; prompt: string }
}
