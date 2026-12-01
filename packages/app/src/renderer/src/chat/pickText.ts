import { t } from '@efpat/shared/i18n'

/** Что прислал скрипт выбора элемента из превью (только строки, обрезанные). */
export interface PickedElement {
  selector: string
  text: string
  html: string
}

/** Сообщение iframe превью → выбранный элемент; всё прочее (чужие сообщения, не те типы) — null. */
export function pickedFrom(data: unknown): PickedElement | null {
  const d = data as { efpatPick?: unknown; selector?: unknown; text?: unknown; html?: unknown } | null
  if (!d || typeof d !== 'object' || d.efpatPick !== 1) return null
  if (typeof d.selector !== 'string' || typeof d.text !== 'string' || typeof d.html !== 'string') return null
  return { selector: d.selector.slice(0, 500), text: d.text.slice(0, 500), html: d.html.slice(0, 800) }
}

/** Текст для поля ввода чата: файл, селектор, текст и начало разметки элемента. */
export function pickPromptText(file: string, p: PickedElement): string {
  return [
    t('Элемент страницы {file}: {selector}', { file, selector: p.selector }),
    p.text ? t('Текст: «{text}»', { text: p.text.replace(/\s+/g, ' ').slice(0, 200) }) : '',
    '```html',
    p.html,
    '```',
  ]
    .filter(Boolean)
    .join('\n')
}
