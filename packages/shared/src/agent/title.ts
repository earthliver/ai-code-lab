/**
 * Заголовок сессии для показа (вкладка, список «Чаты»): одна строка без управляющих и невидимых форматирующих символов
 * (в том числе направления письма), частных и неназначенных, не длиннее 120. Заголовок придумывает модель по тексту
 * пользователя (generate_session_title) и пишет в журнал — он недоверенный. Комбинируемые знаки остаются (после NFC):
 * без них ломаются слова в письменностях, где они обычны.
 */
export function sessionTitle(v: unknown): string | undefined {
  if (typeof v !== 'string') return undefined
  const s = v
    .normalize('NFC')
    .replace(/[\p{Cc}\p{Zl}\p{Zp}]/gu, ' ')
    .replace(/[\p{Cf}\p{Cs}\p{Co}\p{Cn}]/gu, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 120)
  return s || undefined
}
