// Модуль «Спросить ИИ о выделенном»: код — в папке selection/, здесь — вход: описание, порт для ядра, настройки, вкладка.
import { t } from '@efpat/shared/i18n'
import { defineModule, useModuleOn } from '../registry'
import { setSelectionPort, type SelectionPlace } from '../../editors/selectionPort'
import { registerEditorType } from '../../editors/registry'
import { registerSettingsSection } from '../../editors/types/settingsSections'
import { registerSelectionCommands } from '../../selection/ask'
import { attachAsk } from '../../selection/monaco'
import { useAskOverlay } from '../../selection/AskOverlay'
import { feedSelection, markdownSources } from '../../selection/feed'
import { previewSelection, textPreviewSelection } from '../../selection/preview'
import { explainDiff } from '../../selection/diff'
import { unifiedHunks } from '../../selection/diffPrompt'
import { workspaceRootOf } from '../../selection/custom'
import { PromptsEditor } from '../../selection/PromptsEditor'
import type { AnySelection } from '../../selection/prompt'
import { SelectionSettings } from './Settings'
import { formatKey } from '../../commands/keybindings'

/** Описание места выделения (от ядра) → выделение с текстом и строками. */
function selectionAt(place: SelectionPlace | null): AnySelection | null {
  if (!place) return null
  if (place.kind === 'feed') return feedSelection(place.el, { title: place.title, cwd: place.cwd, here: place.here })
  if (place.kind === 'preview') return previewSelection(place.el, place.doc)
  return textPreviewSelection(place.el, place.text, place.file)
}

setSelectionPort({
  attachMonaco: attachAsk,
  useOverlay: (scroller, place, panelId) => useAskOverlay(scroller, () => selectionAt(place()), panelId),
  useExplainDiff: () => useModuleOn('selection'),
  explainDiff: (req) =>
    explainDiff(
      req && {
        path: req.path,
        leftLabel: req.leftLabel,
        rightLabel: req.rightLabel,
        hunks: unifiedHunks(req.original, req.modified, req.changes),
        ...(req.git ? { git: req.git } : {}),
      },
      req && !req.server ? (workspaceRootOf(req.path) ?? undefined) : undefined,
    ),
  noteMarkdown: (el, source) => void markdownSources.set(el, source),
})

defineModule({
  id: 'selection',
  title: () => t('Спросить ИИ о выделенном'),
  description: () =>
    t('Выделили текст в файле, просмотре Markdown, диффе или ленте чата — {key}, меню правой кнопки или кнопка над выделением отправят его в чат с готовым запросом. В диффе — «Объяснить изменения».', { key: formatKey('mod+i') }),
  icon: 'sparkle',
  settingsSection: 'selection',
  activate: registerSelectionCommands,
})

registerSettingsSection({ id: 'selection', after: 'editor', title: () => t('Спросить ИИ о выделенном'), module: 'selection', Component: SelectionSettings })

registerEditorType<object>({
  id: 'selection-prompts',
  component: PromptsEditor,
  resourceKey: () => 'selection-prompts',
  title: () => t('Запросы к выделенному'),
  icon: () => 'sparkle',
  module: 'selection',
})
