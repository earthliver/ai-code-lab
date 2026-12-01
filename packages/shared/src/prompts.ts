// Запросы к выделенному («Спросить ИИ о выделенном»): меню по разделам — в настройках (`prompts.sections`; прежние
// `items`/`builtin` 1.0.4–1.0.5 читаются, пока меню не правили), командные — файлом `.efpat/prompts.json` в папке проекта
// (читает main, только из доверенной папки). Схемы, формат экспорта и маска файлов — общие.
import { z } from 'zod'

export const PROMPTS_MAX = 50
/** файл командных запросов от корня папки рабочей области */
export const PROJECT_PROMPTS_FILE = '.efpat/prompts.json'
/** больше — файл не читается */
export const PROJECT_PROMPTS_MAX_BYTES = 256 * 1024

const fields = {
  /** подпись в меню */
  title: z.string().trim().min(1).max(80),
  /** задание модели: фрагмент, путь и строки приложение допишет само */
  text: z.string().trim().min(1).max(4000),
  /** просьба поправить файл: агент меняет только выделенные строки */
  edits: z.boolean().default(false),
  /** маски файлов через запятую (`*.md, specs/**`): запрос показывается только для них; пусто — для всех */
  files: z.string().trim().max(200).optional(),
}

export const PromptPresetSchema = z.object({ id: z.string().regex(/^[A-Za-z0-9_-]{1,40}$/), ...fields })
export type PromptPreset = z.infer<typeof PromptPresetSchema>

/**
 * Правка встроенного запроса в редакторе запросов: убран из меню и/или своё название, текст, маска, правка файла.
 * Хранятся только отличия от встроенного — остальное идёт за версией приложения и языком окна.
 */
export const BuiltinPromptPatchSchema = z.object({
  id: z.string().regex(/^[a-z]{1,20}$/),
  hidden: z.boolean().optional(),
  title: fields.title.optional(),
  text: fields.text.optional(),
  edits: z.boolean().optional(),
  files: fields.files,
})
export type BuiltinPromptPatch = z.infer<typeof BuiltinPromptPatchSchema>

/** разделов в меню, не больше */
export const PROMPT_SECTIONS_MAX = 20

const promptId = z.string().regex(/^[A-Za-z0-9_-]{1,40}$/)

/**
 * Пункт меню. `ref` — встроенный запрос (название и текст — по языку окна и версии), поля рядом с ним — только правки;
 * без `ref` — свой запрос, название и текст обязательны.
 */
export const PromptItemSchema = z
  .object({
    id: promptId,
    ref: z.string().regex(/^[a-z]{1,20}$/).optional(),
    title: fields.title.optional(),
    text: fields.text.optional(),
    edits: z.boolean().optional(),
    files: fields.files,
  })
  .refine((i) => !!i.ref || (!!i.title && !!i.text), { message: 'a custom request needs a title and a text' })
export type PromptItem = z.infer<typeof PromptItemSchema>

/** Раздел меню. `key` — раздел из исходного набора: без своего `title` название — по языку окна. */
export const PromptSectionSchema = z
  .object({
    id: promptId,
    key: z.enum(['mine', 'general', 'spec']).optional(),
    title: fields.title.optional(),
    items: z.array(PromptItemSchema).max(PROMPTS_MAX),
  })
  .refine((s) => !!s.key || !!s.title, { message: 'a section needs a title' })
export type PromptSection = z.infer<typeof PromptSectionSchema>

/** Файл экспорта меню запросов (и импорта: принимается ещё формат `.efpat/prompts.json`). */
export const PROMPTS_EXPORT_FORMAT = 'efpat-selection-prompts'
export const PromptsExportSchema = z.object({
  format: z.literal(PROMPTS_EXPORT_FORMAT),
  version: z.literal(1),
  sections: z.array(PromptSectionSchema).max(PROMPT_SECTIONS_MAX),
})
/** больше — файл импорта не читается */
export const PROMPTS_IMPORT_MAX_BYTES = 1024 * 1024

/** Файл `.efpat/prompts.json`: `{ "version": 1, "prompts": [{ "title": …, "text": …, "edits": false, "files": "specs/**" }] }`. */
export const ProjectPromptsSchema = z.object({
  version: z.literal(1),
  prompts: z.array(z.object({ id: z.string().regex(/^[A-Za-z0-9_-]{1,40}$/).optional(), ...fields })).max(PROMPTS_MAX),
})

/** Что main прочитал из папки проекта. */
export type ProjectPrompts =
  | { status: 'none' }
  | { status: 'untrusted'; root: string }
  | { status: 'error'; message: string }
  | { status: 'ok'; prompts: PromptPreset[] }

/** Маска в регулярку: `**` — любые папки, `*` — любые знаки без «/», `?` — один знак; регистр не важен. */
export function globToRegExp(glob: string): RegExp {
  let re = ''
  const g = glob.trim().replace(/\\/g, '/').replace(/^\.\//, '')
  for (let i = 0; i < g.length; i++) {
    const c = g[i]!
    if (c === '*' && g[i + 1] === '*') {
      // «**/» — ноль и больше папок; «**» в конце — всё
      if (g[i + 2] === '/') {
        re += '(?:.*/)?'
        i += 2
      } else {
        re += '.*'
        i += 1
      }
    } else if (c === '*') re += '[^/]*'
    else if (c === '?') re += '[^/]'
    else re += c.replace(/[.+^${}()|[\]\\]/g, '\\$&')
  }
  return new RegExp(`^${re}$`, 'i')
}

/**
 * Подходит ли файл под маски запроса. `relPath` — путь от корня папки рабочей области (или имя файла). Маска без «/»
 * сверяется с именем файла в любой папке (`*.md`), с «/» — с путём целиком (`specs/**`). Пустые маски — подходит всё.
 */
export function matchesFiles(files: string | undefined, relPath: string): boolean {
  const masks = (files ?? '')
    .split(/[,;]/)
    .map((m) => m.trim())
    .filter(Boolean)
  if (!masks.length) return true
  const path = relPath.replace(/\\/g, '/').replace(/^\/+/, '')
  const name = path.split('/').pop() ?? path
  return masks.some((m) => globToRegExp(m).test(m.includes('/') ? path : name))
}
