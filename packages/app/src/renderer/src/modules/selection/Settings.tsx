import type { AppSettings } from '@efpat/shared'
import { t, tp } from '@efpat/shared/i18n'
import { useApp } from '../../state/app'
import { Row } from '../../editors/types/settingsParts'
import { openPromptsEditor } from '../../selection/custom'
import { effectiveSections, itemCount } from '../../selection/layout'
import { formatKey } from '../../commands/keybindings'

/** Подсказка строки «Запросы к выделенному»: сколько разделов и пунктов в меню, исходное ли оно. */
function promptsSummary(p: AppSettings['prompts']): string {
  const sections = effectiveSections(p)
  const n = itemCount(sections)
  const state = `${tp(sections.length, '{n} раздел|{n} раздела|{n} разделов')}, ${tp(n, '{n} запрос|{n} запроса|{n} запросов')}`
  return t('Разделы и пункты меню {key}, импорт и экспорт. Сейчас: {state}{tail}', { key: formatKey('mod+i'), state, tail: p.sections || p.items.length || p.builtin.length ? '' : t(' (исходное меню)') })
}

/** Раздел «Настроек» модуля «Спросить ИИ о выделенном» (за «Редактором»). */
export function SelectionSettings() {
  const s = useApp((st) => st.settings)
  const update = useApp((st) => st.updateSettings)
  if (!s) return null
  return (
    <>
      <Row label={t('Кнопка «Спросить ИИ» у выделения')} hint={t('Выделенный текст в редакторе, просмотре Markdown и ленте чата — в чат с ИИ. {key} и меню правой кнопки работают и без неё', { key: formatKey('mod+i') })}>
        <input type="checkbox" checked={s.editor.selectionAiButton} onChange={(e) => void update({ editor: { selectionAiButton: e.target.checked } })} />
      </Row>
      <Row label={t('Запросы к выделенному')} hint={promptsSummary(s.prompts)}>
        <button className="btn small" onClick={openPromptsEditor}>
          <i className="codicon codicon-sparkle" /> {t('Открыть редактор запросов')}
        </button>
      </Row>
    </>
  )
}
