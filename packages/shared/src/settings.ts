import { z } from 'zod'
import { lang } from './i18n'
import { QuickButtonsSchema } from './quickButtons'
import { BuiltinPromptPatchSchema, PROMPT_SECTIONS_MAX, PROMPTS_MAX, PromptPresetSchema, PromptSectionSchema } from './prompts'

/** Зверьки ленты чата: «по очереди» или один (id — как в editors/chat/Critters.tsx). */
export const CRITTER_CHOICES = ['rotate', 'cat', 'capybara', 'mouse', 'mole', 'hedgehog', 'fox', 'bunny', 'dachshund', 'penguin', 'turtle'] as const
/** Консоли для выполнения блока кода (engine/proc/shells.ts). */
export const SHELL_CHOICES = ['powershell', 'pwsh', 'cmd', 'gitbash'] as const

export const DEFAULT_FILES_EXCLUDE = [
  '**/node_modules',
  '**/.git',
  '**/dist',
  '**/out',
  '**/Nextcloud*',
  '**/Android',
  '**/.venv',
  '**/__pycache__',
  '**/.gradle',
  '**/$RECYCLE.BIN',
]

/** Модули, которые включаются галочкой. */
export const SWITCHABLE_MODULES = ['statusLine', 'selection', 'stats'] as const
export type SwitchableModule = (typeof SWITCHABLE_MODULES)[number]
const ModuleFlagSchema = z.object({ enabled: z.boolean().catch(true) })

export const AppSettingsSchema = z.object({
  version: z.literal(1),
  theme: z.enum(['dark', 'light', 'system']),
  /**
   * стиль оформления (светлый и тёмный — по theme): «modern» — как VS Code, «dossier» — графит и индиго,
   * «journal» — лабораторный журнал, «flask» — цвета маскота, «console» — пульт с лампами
   */
  style: z.enum(['modern', 'dossier', 'journal', 'flask', 'console']),
  ui: z.object({
    /** язык интерфейса; смена — перезапуск приложения (main/lang-env.ts, shared/i18n) */
    language: z.enum(['ru', 'en']),
    /** кегль интерфейса (--fs); строки списков фиксированной высоты, поэтому до 16 — крупнее даёт масштаб окна */
    fontSize: z.number().min(10).max(16),
    zoomLevel: z.number().min(-3).max(5),
    /**
     * значок вкладки чата и транскрипта: буква модели (по умолчанию), знак провайдера в его цвете
     * (как у вкладки расширения Claude Code в VS Code), тот же знак цветом текста, знак инструмента (Claude Code, Codex)
     * или обычный значок вкладки.
     * Незнакомое значение (файл от более новой версии) — по умолчанию, раздел целиком не сбрасывается.
     */
    tabIcon: z.enum(['brand', 'mono', 'tool', 'letter', 'plain']).catch('letter'),
    /** значок приложения на панели задач и в трее (main/appIcon.ts); битое — маскот */
    appIcon: z.enum(['mascot', 'mono', 'atom']).catch('mascot'),
  }),
  editor: z.object({
    fontSize: z.number().min(8).max(32),
    fontFamily: z.string().min(1).max(300),
    wordWrap: z.enum(['off', 'on']),
    minimap: z.boolean(),
    tabSize: z.number().int().min(1).max(8),
    renderWhitespace: z.enum(['none', 'selection', 'all']),
    /** кнопка «Спросить ИИ» над выделенным текстом (в редакторе и просмотре Markdown) */
    selectionAiButton: z.boolean(),
  }),
  files: z.object({
    exclude: z.array(z.string()),
    nonUtf8Default: z.enum(['windows-1251', 'windows-1252', 'utf-8']),
  }),
  proxy: z.object({
    mode: z.enum(['env', 'manual', 'direct']),
    url: z.string().optional(),
    bypass: z.array(z.string()),
  }),
  /**
   * Работа только во внутренней сети (офис или VPN): без неё запросы к моделям не уходят, при
   * обрыве идущие ходы останавливаются (main/vpn.ts). Признак сети — TCP-подключение к host:port по приватному адресу,
   * без учётных данных; пустой host — домен из USERDNSDOMAIN (контроллер домена, LDAP 389).
   */
  vpn: z.object({
    required: z.boolean(),
    host: z.string().max(253),
    port: z.number().int().min(1).max(65535),
    intervalSec: z.number().int().min(5).max(600),
  }),
  chat: z.object({
    model: z.string().min(1).max(100),
    effort: z.enum(['low', 'medium', 'high', 'xhigh', 'max']),
    mode: z.enum(['default', 'acceptEdits', 'plan', 'auto']),
    /**
     * Спросить перед отправкой (chat/budget.ts): лимит подписки Claude (5ч или 7д) не ниже этого процента; 0 — не спрашивать.
     * Спросив, до сброса окна не повторяет.
     */
    confirmLimitPercent: z.number().int().min(0).max(100),
    /** то же для чатов по ключу API: стоимость чата с открытия вкладки не ниже суммы, $; 0 — не спрашивать */
    confirmCostUsd: z.number().min(0).max(1000),
    /** зверёк, пока ИИ работает (editors/chat/Critters.tsx): rotate — по очереди, иначе всегда этот; битое — по очереди */
    critter: z.enum(CRITTER_CHOICES).catch('rotate'),
    /**
     * Сжатие контекста подписки Claude (как `idleCompaction` у Claude Code, engine/sessions/idleCompact.ts): idle — в простое
     * на 90% срока часового кеша, пока он тёплый; afterIdle — если это пропущено (сон, приложение закрыто), первое
     * сообщение после сброса кеша сначала сжимает контекст. Только при контексте не меньше minTokens (200 тыс., не меньше
     * 100 тыс.). prompt — инструкция /compact. По полю: одна ошибка в правленом руками файле не сбрасывает остальные.
     */
    autoCompact: z
      .object({
        idle: z.boolean().catch(true),
        afterIdle: z.boolean().catch(true),
        minTokens: z.number().int().min(100_000).max(10_000_000).catch(200_000),
        prompt: z.string().max(2000).catch(''),
      })
      .catch({ idle: true, afterIdle: true, minTokens: 200_000, prompt: '' }),
    /** консоль для ▶ у блока кода по языку (markdown/codeRun.ts): ps — PowerShell, sh — bash, cmd; нет — своя для языка */
    runShell: z
      .object({
        ps: z.enum(SHELL_CHOICES).optional().catch(undefined),
        sh: z.enum(SHELL_CHOICES).optional().catch(undefined),
        cmd: z.enum(SHELL_CHOICES).optional().catch(undefined),
      })
      .catch({}),
    /**
     * Щелчок по ссылке на файл в ответе (files/openLink.ts): ide — во вкладке, system — во внешней программе,
     * auto — что вкладка умеет показать, открывает она, остальное (Word, Excel, архивы) — внешняя программа.
     */
    fileLinks: z.enum(['auto', 'ide', 'system']),
    /**
     * Документ Office (Word, Excel, PowerPoint) по ссылке во внешней программе: ask — всегда с вопросом (по умолчанию,
     * Office может сам загрузить внешний шаблон), untrusted — с вопросом только в папке без
     * доверия, open — без вопроса. Незнакомое значение — по умолчанию, раздел «Чат» не сбрасывается.
     */
    officeLinks: z.enum(['ask', 'untrusted', 'open']).catch('ask'),
    /**
     * Умолчания новых чатов для рабочей области (id → модель, усилие, режим): сильнее общих выше, пока on. Настройки
     * сливаются и ключ не удалить — «сбросить» = on: false.
     */
    byWorkspace: z.record(
      z.string().max(100),
      z.object({
        on: z.boolean().optional(),
        model: z.string().min(1).max(100).optional(),
        effort: z.enum(['low', 'medium', 'high', 'xhigh', 'max']).optional(),
        mode: z.enum(['default', 'acceptEdits', 'plan', 'auto']).optional(),
      }),
    ),
  }),
  /** строка контекста в строке состояния (как у расширения Claude Status) */
  statusBar: z.object({
    preset: z.enum(['minimal', 'compact', 'bar', 'full', 'custom']),
    format: z.string().max(500),
    barStyle: z.enum(['squares', 'blocks', 'dots', 'bars', 'ascii']),
    barWidth: z.number().int().min(1).max(40),
    warnPercent: z.number().min(1).max(100),
    errorPercent: z.number().min(1).max(100),
  }),
  /** панель «Агент» (как у расширения Claude Agents) */
  agents: z.object({
    stalledMinutes: z.number().min(1).max(240),
    finishedWindowMinutes: z.number().min(1).max(10080),
    autoCheck: z.boolean(),
    showCompletedTasks: z.boolean(),
  }),
  skills: z.object({ includeBuiltin: z.boolean() }),
  /** вкладки «Терминал»: оболочка (auto — Windows: pwsh, если есть, иначе Windows PowerShell; macOS — $SHELL) и кегль */
  terminal: z.object({
    // pwsh, powershell, cmd — Windows; zsh, bash — macOS/Linux; выбор не для этой ОС терминал понимает как auto
    shell: z.enum(['auto', 'pwsh', 'powershell', 'cmd', 'zsh', 'bash']),
    fontSize: z.number().min(8).max(32),
  }),
  /**
   * меню «Спросить ИИ о выделенном»: `sections` — разделы с пунктами (null — исходное меню); `items` и `builtin` —
   * прежний вид 1.0.4–1.0.5 (свои запросы и правки встроенных), читается, пока меню не правили в редакторе запросов;
   * отдельный раздел: ошибка в нём не сбросит чат
   */
  prompts: z.object({
    items: z.array(PromptPresetSchema).max(PROMPTS_MAX),
    builtin: z.array(BuiltinPromptPatchSchema).max(PROMPTS_MAX),
    sections: z.array(PromptSectionSchema).max(PROMPT_SECTIONS_MAX).nullable(),
    /** встроенные запросы, которые были, когда меню сохраняли: новые встают в меню сами, убранные — не возвращаются */
    known: z.array(z.string().max(40)).max(200).optional(),
  }),
  /** кнопки поля ввода чата (до 4); отдельный раздел — ошибка в нём не сбросит чат */
  quickButtons: QuickButtonsSchema,
  /**
   * Модули, которые включаются и выключаются галочкой (Настройки → «Модули»). Свои настройки модули держат в своих
   * разделах (`statusBar`, `prompts`), здесь — только выключатели. Флаг с ошибкой — включён: одна битая галочка
   * не должна сбрасывать весь раздел.
   */
  modules: z.object({
    statusLine: ModuleFlagSchema,
    selection: ModuleFlagSchema,
    stats: ModuleFlagSchema,
  }),
  keybindings: z.array(z.object({ key: z.string(), command: z.string(), when: z.string().optional() })),
  lastWorkspaceId: z.string().nullable(),
})

export type AppSettings = z.infer<typeof AppSettingsSchema>

export const DEFAULT_SETTINGS: AppSettings = {
  version: 1,
  theme: 'dark',
  style: 'modern',
  // язык и кодировка по умолчанию — от языка процесса при запуске (main/lang-env.ts: выбор пользователя, иначе язык
  // системы): первая запись настроек закрепляет язык, с которым приложение открылось
  ui: { language: lang(), fontSize: 13, zoomLevel: 0, tabIcon: 'letter', appIcon: 'mascot' },
  editor: {
    fontSize: 14,
    fontFamily: "'Cascadia Code', 'Cascadia Mono', Consolas, 'Courier New', monospace",
    wordWrap: 'off',
    minimap: true,
    tabSize: 4,
    renderWhitespace: 'selection',
    selectionAiButton: true,
  },
  files: { exclude: DEFAULT_FILES_EXCLUDE, nonUtf8Default: lang() === 'ru' ? 'windows-1251' : 'windows-1252' },
  proxy: { mode: 'env', bypass: [] },
  vpn: { required: false, host: '', port: 389, intervalSec: 15 },
  chat: {
    model: 'opus',
    effort: 'high',
    mode: 'default',
    confirmLimitPercent: 90,
    confirmCostUsd: 0,
    critter: 'rotate',
    autoCompact: { idle: true, afterIdle: true, minTokens: 200_000, prompt: '' },
    runShell: {},
    fileLinks: 'auto',
    officeLinks: 'ask',
    byWorkspace: {},
  },
  statusBar: { preset: 'bar', format: '', barStyle: 'squares', barWidth: 8, warnPercent: 70, errorPercent: 90 },
  agents: { stalledMinutes: 5, finishedWindowMinutes: 60, autoCheck: true, showCompletedTasks: true },
  skills: { includeBuiltin: true },
  terminal: { shell: 'auto', fontSize: 13 },
  prompts: { items: [], builtin: [], sections: null },
  quickButtons: { items: null },
  modules: {
    statusLine: { enabled: true },
    selection: { enabled: true },
    stats: { enabled: true },
  },
  keybindings: [],
  lastWorkspaceId: null,
}

export type DeepPartial<T> = T extends unknown[] ? T : T extends object ? { [K in keyof T]?: DeepPartial<T[K]> } : T

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
}

export function deepMerge<T>(base: T, patch: unknown): T {
  if (!isPlainObject(base) || !isPlainObject(patch)) return (patch === undefined ? base : (patch as T))
  const out: Record<string, unknown> = { ...base }
  for (const [k, v] of Object.entries(patch)) {
    if (v === undefined) continue
    out[k] = isPlainObject(v) && isPlainObject(out[k]) ? deepMerge(out[k], v) : v
  }
  return out as T
}

/**
 * Настройки с диска → корректный объект. Невалидные разделы заменяются значениями по умолчанию,
 * а не роняют всё: испорченный settings.json не должен лишать пользователя остальных настроек.
 */
export function normalizeSettings(raw: unknown): { settings: AppSettings; problems: string[] } {
  const merged = deepMerge(DEFAULT_SETTINGS, isPlainObject(raw) ? raw : {})
  const full = AppSettingsSchema.safeParse(merged)
  if (full.success) return { settings: full.data, problems: [] }
  const problems: string[] = []
  const out: Record<string, unknown> = { ...DEFAULT_SETTINGS }
  const shape = AppSettingsSchema.shape as Record<string, z.ZodType>
  for (const key of Object.keys(shape)) {
    const part = shape[key]!.safeParse((merged as Record<string, unknown>)[key])
    if (part.success) out[key] = part.data
    else problems.push(key)
  }
  return { settings: out as AppSettings, problems }
}
