/**
 * Вычистка секретов из любого текста перед логом, ошибкой в интерфейсе или индексом.
 * Порядок важен: сначала длинные и специфичные шаблоны.
 */
const PATTERNS: Array<[RegExp, string]> = [
  [/sk-ant-[A-Za-z0-9_-]{8,}/g, 'sk-ant-***'],
  [/\bsk-(?:proj-)?[A-Za-z0-9_-]{16,}/g, 'sk-***'],
  [/\bxai-[A-Za-z0-9_-]{16,}/g, 'xai-***'],
  [/\bgithub_pat_[A-Za-z0-9_]{20,}/g, 'github_pat_***'],
  [/\bgh[pousr]_[A-Za-z0-9]{20,}/g, 'gh*_***'],
  // токены GitLab: личные, развёртывания, триггеры, раннеры, OAuth, агенты…
  [/\b(gl(?:pat|dt|ptt|rt|oas|cbt|imt|ft|soat|agent|ffct|ft|rtr))-[A-Za-z0-9_-]{16,}/g, '$1-***'],
  [/(PRIVATE-TOKEN["']?\s*[:=]\s*["']?)[^\s"',]+/gi, '$1***'],
  [/(Bearer\s+)[A-Za-z0-9._~+/=-]{12,}/gi, '$1***'],
  [/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g, 'jwt-***'],
  [/("(?:access|refresh|id)_?[Tt]oken"\s*:\s*")[^"]+"/g, '$1***"'],
  [/("(?:api_?[Kk]ey|password|secret)"\s*:\s*")[^"]+"/g, '$1***"'],
  [/(\/\/[^:/@\s]+:)[^@/\s]+@/g, '$1***@'],
]

export function redactSecrets(text: string): string {
  let out = text
  for (const [re, rep] of PATTERNS) out = out.replace(re, rep)
  return out
}

/** Подсказка ключа для интерфейса: первые 6 и последние 4 символа. */
export function keyHint(key: string): string {
  const k = key.trim()
  if (k.length <= 12) return '***'
  return `${k.slice(0, 6)}…${k.slice(-4)}`
}
