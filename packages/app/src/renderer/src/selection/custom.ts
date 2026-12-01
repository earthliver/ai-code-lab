// Меню запросов к выделенному: свои разделы (настройки `prompts`, разбор — `layout.ts`) и командные запросы
// (`.efpat/prompts.json` папки проекта — читает main, только у доверенной папки). Маска `files` — от корня папки.
import { lang, t } from '@efpat/shared/i18n'
import { PROJECT_PROMPTS_FILE, type PromptPreset, type PromptSection, type ProjectPrompts } from '@efpat/shared/prompts'
import { invoke } from '../ipc'
import { openEditor } from '../editors/registry'
import { basename, isInside, joinPath, pathSep, samePath } from '../files/paths'
import { useApp } from '../state/app'
import { notify } from '../state/notify'
import { builtinIds, effectiveSections, menuFor, quickFor } from './layout'
import type { SelectionPreset } from './presets'

/** Папка рабочей области, в которой лежит файл (с `orSelf` — или это она сама); вне рабочей области — null. */
export function workspaceRootOf(path: string, orSelf = false): string | null {
  const ws = useApp.getState().workspace?.folders ?? []
  return ws.find((f) => isInside(f, path) && (orSelf || !samePath(f, path))) ?? null
}

/** Путь файла от корня папки (для масок); вне папки — имя файла. */
export function relativeTo(root: string | null, path: string): string {
  return root ? path.slice(root.replace(/[\\/]+$/, '').length + 1) : basename(path)
}

/** Запрос команды пунктом меню. */
export function teamPreset(p: PromptPreset): SelectionPreset {
  return { id: `team:${p.id}`, label: p.title, text: p.text, edits: p.edits, icon: 'organization', group: t('Команда (папка проекта)') }
}

/** Разделы меню из настроек (до первой правки — исходные со своими запросами 1.0.4–1.0.5). */
export function currentSections(): PromptSection[] {
  return effectiveSections(useApp.getState().settings?.prompts)
}

/** Свои пункты меню для файла: по разделам и маскам. */
export function menuPresets(rel: string): SelectionPreset[] {
  return menuFor(currentSections(), rel)
}

/** Быстрое меню над выделением (правая кнопка): пункты раздела «Общие» для файла. */
export function quickPresets(rel: string): SelectionPreset[] {
  return quickFor(currentSections(), rel)
}

/** Записать разделы; прежние поля 1.0.4–1.0.5 больше не нужны. null — исходное меню. `known` — какие встроенные
 * запросы были при записи: появившиеся позже встанут в меню сами. */
export function saveSections(sections: PromptSection[] | null): Promise<void> {
  return useApp.getState().updateSettings({ prompts: { sections, items: [], builtin: [], known: builtinIds() } })
}

/** Вкладка «Запросы к выделенному»: разделы, пункты, импорт и экспорт. */
export function openPromptsEditor(): void {
  openEditor('selection-prompts', {})
}

/** Командные запросы папки (сбой канала — как будто файла нет). */
export function projectPrompts(root: string): Promise<ProjectPrompts> {
  return invoke('prompts.project', { root }).catch((): ProjectPrompts => ({ status: 'none' }))
}

export const projectPromptsPath = (root: string) => joinPath(root, PROJECT_PROMPTS_FILE.split('/').join(pathSep()))

const EXAMPLE = {
  ru: {
    version: 1,
    prompts: [
      {
        title: 'Проверить по чек-листу ФС', // i18n-ignore
        text: 'Проверь фрагмент по чек-листу функциональной спецификации: у каждого шага есть исполнитель, входные данные, результат и обработка ошибок; поля ссылаются на раздел «Модель данных». Ответь таблицей: пункт — есть / нет — что дописать.', // i18n-ignore
        edits: false,
        files: '*.md',
      },
      {
        title: 'Комментарий для Jira', // i18n-ignore
        text: 'Сформулируй замечания к фрагменту так, чтобы их можно было вставить комментарием в задачу Jira: коротко, по пунктам, со ссылками на строки.', // i18n-ignore
        edits: false,
      },
    ],
  },
  en: {
    version: 1,
    prompts: [
      {
        title: 'Check against the FS checklist',
        text: 'Check the fragment against the functional specification checklist: every step has an actor, inputs, a result and error handling; fields refer to the "Data model" section. Answer as a table: item, present or missing, what to add.',
        edits: false,
        files: '*.md',
      },
      {
        title: 'Comment for Jira',
        text: 'Phrase the remarks on the fragment so they can be pasted as a Jira comment: short, as a list, with line references.',
        edits: false,
      },
    ],
  },
}

/** Открыть `.efpat/prompts.json` папки; нет файла — создать с примером (по кнопке пользователя). */
export async function openProjectPromptsFile(root: string): Promise<void> {
  const path = projectPromptsPath(root)
  try {
    const st = await invoke('fs.stat', { path })
    if (!st.exists) {
      await invoke('fs.create', { path, kind: 'file' })
      await invoke('fs.writeText', { path, text: JSON.stringify(EXAMPLE[lang()], null, 2) + '\n', encoding: 'utf8', eol: 'LF', force: true })
    }
    openEditor('file', { path, mode: 'source' })
  } catch (e) {
    notify('error', t('Не удалось открыть файл запросов проекта: {reason}', { reason: (e as Error).message }))
  }
}
