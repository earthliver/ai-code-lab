// Кнопки поля ввода чата (просьба пользователя 16.11.2026): до 4 своих кнопок вместо постоянных Handoff и Compact.
// Действие — скил или команда Claude Code, текст запроса или команда приложения; нажатие — сразу или через окно.
import { z } from 'zod'

export const QUICK_BUTTONS_MAX = 4

export const QuickButtonSchema = z
  .object({
    id: z.string().regex(/^[A-Za-z0-9_-]{1,40}$/),
    /** подпись на кнопке */
    label: z.string().trim().min(1).max(24),
    /** значок: имя codicon, `hand` (ладонь) или `pie` (заполненность контекста) */
    icon: z.string().regex(/^[a-z0-9-]{1,40}$/),
    action: z.enum(['command', 'prompt', 'app']),
    /** скил или команда Claude Code без «/» (`handoff`, `compact`) */
    command: z
      .string()
      .regex(/^[\w:.-]{1,80}$/)
      .optional(),
    /** у команды — постоянное дополнение после неё; у запроса — сам текст */
    text: z.string().max(4000).optional(),
    /** команда приложения (как в палитре) */
    appCommand: z
      .string()
      .regex(/^[\w.-]{1,80}$/)
      .optional(),
    /** instant — сразу; ask — окно: у команды поле дополнения, у запроса текст на правку, у действия вопрос «выполнить?» */
    mode: z.enum(['instant', 'ask']),
    askTitle: z.string().max(120).optional(),
    askMessage: z.string().max(400).optional(),
  })
  .refine((b) => b.action !== 'command' || !!b.command, { message: 'command is required' })
  .refine((b) => b.action !== 'prompt' || !!b.text?.trim(), { message: 'text is required' })
  .refine((b) => b.action !== 'app' || !!b.appCommand, { message: 'appCommand is required' })
export type QuickButton = z.infer<typeof QuickButtonSchema>

/** null — кнопки по умолчанию (Handoff и Compact) */
export const QuickButtonsSchema = z.object({ items: z.array(QuickButtonSchema).max(QUICK_BUTTONS_MAX).nullable() })
