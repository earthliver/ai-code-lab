// Kimi Code в Claude Code — по документации Kimi Code («Claude Code»): адрес, совместимый с Anthropic, ключ из консоли
// Kimi Code (ANTHROPIC_API_KEY) и одна модель Kimi на все роли Claude Code — основная, фоновые задачи (haiku) и
// субагенты: иначе они просят у Kimi модели Claude и падают. Окно контекста — 256K: 1M есть не у всех тарифов.

/** Окно контекста Kimi в Claude Code: 262144 у тарифа Plus; 1M — только у Pro и выше. */
export const KIMI_CONTEXT = 262_144

/** Модель для «Проверить»: K2.8 Preview есть у всех платных тарифов и не требует рассуждения (K3.1 Pro без него — 400). */
export const KIMI_CHECK_MODEL = 'kimi-for-coding'

/**
 * Слой settings.env сессии Claude Code на Kimi Code: он сильнее env из ~/.claude/settings.json, поэтому чужой
 * ANTHROPIC_BASE_URL или модель пользователя запрос не уведут. Ключ — в окружении процесса (ANTHROPIC_API_KEY),
 * не здесь: слой settings видит SDK, а ключ в него класть незачем.
 */
export function kimiRouteEnv(baseUrl: string, model: string): Record<string, string> {
  const m = model.trim()
  return {
    ANTHROPIC_BASE_URL: baseUrl,
    ANTHROPIC_AUTH_TOKEN: '',
    ANTHROPIC_MODEL: m,
    ANTHROPIC_DEFAULT_OPUS_MODEL: m,
    ANTHROPIC_DEFAULT_SONNET_MODEL: m,
    ANTHROPIC_DEFAULT_HAIKU_MODEL: m,
    ANTHROPIC_DEFAULT_FABLE_MODEL: m,
    CLAUDE_CODE_SUBAGENT_MODEL: m,
    CLAUDE_CODE_AUTO_COMPACT_WINDOW: String(KIMI_CONTEXT),
    CLAUDE_CODE_MAX_CONTEXT_TOKENS: String(KIMI_CONTEXT),
  }
}
