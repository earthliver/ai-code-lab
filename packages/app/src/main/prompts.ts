// Командные запросы к выделенному: `.efpat/prompts.json` в папке проекта. Чужой репозиторий не должен подсовывать
// запросы сам: файл читается только у доверенной папки (как проектные настройки агента, F3). Окно путь файла не задаёт —
// только корень, main сам дописывает `.efpat/prompts.json`. Синхронных вызовов fs по путям пользователя в main нет.
import { readFile, stat } from 'node:fs/promises'
import { isAbsolute, join, resolve } from 'node:path'
import { t } from '@efpat/shared/i18n'
import { PROJECT_PROMPTS_FILE, PROJECT_PROMPTS_MAX_BYTES, ProjectPromptsSchema, type ProjectPrompts } from '@efpat/shared/prompts'

export async function readProjectPrompts(root: string, isTrusted: (path: string) => boolean): Promise<ProjectPrompts> {
  if (!isAbsolute(root)) return { status: 'none' }
  const dir = resolve(root)
  const file = join(dir, ...PROJECT_PROMPTS_FILE.split('/'))
  const st = await stat(file).catch(() => null)
  if (!st?.isFile()) return { status: 'none' }
  if (!isTrusted(dir)) return { status: 'untrusted', root: dir }
  if (st.size > PROJECT_PROMPTS_MAX_BYTES) return { status: 'error', message: t('файл больше {n} КБ', { n: PROJECT_PROMPTS_MAX_BYTES / 1024 }) }
  let raw: unknown
  try {
    raw = JSON.parse((await readFile(file, 'utf8')).replace(/^﻿/, ''))
  } catch (e) {
    return { status: 'error', message: t('не JSON: {reason}', { reason: (e as Error).message.slice(0, 200) }) }
  }
  const parsed = ProjectPromptsSchema.safeParse(raw)
  if (!parsed.success) {
    const issue = parsed.error.issues[0]
    return { status: 'error', message: `${issue?.path.join('.') || '—'}: ${issue?.message ?? ''}`.slice(0, 300) }
  }
  return { status: 'ok', prompts: parsed.data.prompts.map((p, i) => ({ ...p, id: p.id ?? `project-${i + 1}` })) }
}
