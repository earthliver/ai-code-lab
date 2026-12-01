import type { AppSettings } from '@efpat/shared'
import { useApp } from '../state/app'
import type { AppModule, ModuleId } from './types'

export type { AppModule, ModuleId } from './types'

/** Порядок карточек в Настройках → «Модули». */
const ORDER: ModuleId[] = ['statusLine', 'selection', 'stats']

const modules = new Map<ModuleId, AppModule>()

/** Описать модуль (зовёт файл входа модуля при загрузке). */
export function defineModule(m: AppModule): void {
  modules.set(m.id, m)
}

export function appModules(): AppModule[] {
  return [...modules.values()].sort((a, b) => ORDER.indexOf(a.id) - ORDER.indexOf(b.id))
}

export function appModule(id: ModuleId): AppModule | undefined {
  return modules.get(id)
}

/** Галочка в настройках (то, что выбрал пользователь). До загрузки настроек — по умолчанию. */
export function moduleFlag(s: AppSettings | null | undefined, id: ModuleId): boolean {
  return s?.modules[id]?.enabled ?? true
}

// у модулей с перезапуском в этом окне действует состояние на момент запуска, а не текущая галочка
const atStart = new Map<ModuleId, boolean>()

function effective(s: AppSettings | null | undefined, id: ModuleId): boolean {
  if (modules.get(id)?.restart && atStart.has(id)) return atStart.get(id)!
  return moduleFlag(s, id)
}

/** Работает ли модуль в этом окне сейчас. */
export function moduleOn(id: ModuleId): boolean {
  return effective(useApp.getState().settings, id)
}

/** То же, с перерисовкой при смене галочки. */
export function useModuleOn(id: ModuleId): boolean {
  return useApp((s) => effective(s.settings, id))
}

/** Галочка стоит иначе, чем работает модуль: нужен перезапуск. */
export function modulePending(s: AppSettings | null | undefined, id: ModuleId): boolean {
  return !!modules.get(id)?.restart && atStart.has(id) && atStart.get(id) !== moduleFlag(s, id)
}

const active = new Map<ModuleId, () => void>()
let started = false

function sync(s: AppSettings | null): void {
  if (!s) return
  for (const m of modules.values()) {
    if (m.restart && !atStart.has(m.id)) atStart.set(m.id, moduleFlag(s, m.id))
    const on = effective(s, m.id)
    if (on && !active.has(m.id)) {
      const off = m.activate?.()
      active.set(m.id, typeof off === 'function' ? off : () => {})
    } else if (!on && active.has(m.id)) {
      const off = active.get(m.id)!
      active.delete(m.id)
      try {
        off()
      } catch (e) {
        console.warn(`модуль ${m.id}: снятие не удалось`, e)
      }
    }
  }
}

/** Один раз за жизнь окна (Workbench.boot): включённые модули — сейчас, дальше — по смене галочек. */
export function startModules(): void {
  if (started) return
  started = true
  sync(useApp.getState().settings)
  useApp.subscribe((st, prev) => {
    if (st.settings !== prev.settings) sync(st.settings)
  })
}

/** Для тестов и снимков: какие модули сейчас активны. */
export function activeModules(): ModuleId[] {
  return [...active.keys()]
}
