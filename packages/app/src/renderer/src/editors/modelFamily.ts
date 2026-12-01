import type { ProviderKind } from '@efpat/shared/agent'
import { t } from '@efpat/shared/i18n'

export interface ModelFamily {
  /** css-класс цвета: m-opus, m-sonnet… */
  key: string
  letter: string
  label: string
}

const LOCAL_FAMILIES: [RegExp, string, string][] = [
  [/llama/i, 'L', 'Llama'],
  [/mistral|mixtral/i, 'M', 'Mistral'],
  [/gemma/i, 'G', 'Gemma'],
  [/phi/i, 'P', 'Phi'],
  [/qwen/i, 'Q', 'Qwen'],
]

/**
 * Семейство модели «верхнего уровня» для значка вкладки: у Claude — Opus / Sonnet / Haiku / Fable, у OpenAI — GPT,
 * у Grok — Grok, у локальной — по имени модели. Свои буквенные значки, без фирменных логотипов.
 */
export function modelFamily(model?: string | null, provider?: ProviderKind): ModelFamily | null {
  const m = (model ?? '').toLowerCase()
  if (/opus/.test(m)) return { key: 'm-opus', letter: 'O', label: 'Opus' }
  if (/sonnet/.test(m)) return { key: 'm-sonnet', letter: 'S', label: 'Sonnet' }
  if (/haiku/.test(m)) return { key: 'm-haiku', letter: 'H', label: 'Haiku' }
  if (/fable/.test(m)) return { key: 'm-fable', letter: 'F', label: 'Fable' }
  if (provider === 'grok-subscription' || /grok/.test(m)) return { key: 'm-grok', letter: 'X', label: 'Grok' }
  if (provider === 'kimi-code' || /^(k\d|kimi)/.test(m)) return { key: 'm-kimi', letter: 'K', label: 'Kimi' }
  if (provider === 'openai-api' || /^(gpt|o\d|chatgpt|codex)/.test(m)) return { key: 'm-gpt', letter: 'G', label: 'GPT' }
  if (provider === 'local-openai') {
    const f = LOCAL_FAMILIES.find(([re]) => re.test(m))
    return { key: 'm-local', letter: f?.[1] ?? (m.match(/[a-z]/)?.[0]?.toUpperCase() ?? 'L'), label: f?.[2] ?? (model || t('Локальная модель')) }
  }
  if (/claude/.test(m) || provider === 'claude-subscription' || provider === 'anthropic-api') return { key: 'm-claude', letter: 'C', label: 'Claude' }
  return null
}
