/**
 * Слой settings.env сессии Claude Code: гасит переключатели провайдера и альтернативные адреса API пустым значением
 * (пусто = безопасный дефолт — официальный api.anthropic.com, без Bedrock/Vertex/сокета). settings.env в SDK сильнее
 * project/local, поэтому эти ключи из `.claude/settings.json` открытой папки не действуют. ANTHROPIC_BASE_URL намеренно
 * не трогаем (пустая строка — спорный адрес на основном пути каждого чата): его подмену через настройки проекта
 * закрывает гейт доверия — у недоверенной папки project/local вообще не грузятся. Свой адрес (Kimi) задаёт routeEnv.
 */
export function neutralRouteEnv(): Record<string, string> {
  return {
    ANTHROPIC_UNIX_SOCKET: '',
    ANTHROPIC_BEDROCK_BASE_URL: '',
    ANTHROPIC_VERTEX_BASE_URL: '',
    ANTHROPIC_CUSTOM_HEADERS: '',
    CLAUDE_CODE_USE_BEDROCK: '',
    CLAUDE_CODE_USE_VERTEX: '',
  }
}
