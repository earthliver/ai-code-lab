import { create } from 'zustand'

export interface QuickItem {
  id: string
  label: string
  /** по чему искать, если не по label (например, относительный путь файла) */
  filterText?: string
  description?: string
  detail?: string
  icon?: string
  keybinding?: string
  /** заголовок группы над элементом */
  group?: string
  run: () => void
}

/** Источник элементов для префикса (как в VS Code: «>» — команды, «:» — строка, «#» — история). */
export interface QuickProvider {
  prefix: string
  title: string
  placeholder: string
  items: (query: string) => QuickItem[] | Promise<QuickItem[]>
  /** не фильтровать нечётко — провайдер сам ищет (например, по индексу истории) */
  ownFilter?: boolean
}

const providers: QuickProvider[] = []

export function registerQuickProvider(p: QuickProvider): void {
  const i = providers.findIndex((x) => x.prefix === p.prefix)
  if (i >= 0) providers[i] = p
  else providers.push(p)
}

export function quickProviders(): QuickProvider[] {
  return providers
}

/** Провайдер по введённому тексту: самый длинный совпавший префикс, иначе провайдер без префикса. */
export function providerFor(value: string): { provider: QuickProvider | undefined; query: string } {
  const sorted = [...providers].filter((p) => p.prefix).sort((a, b) => b.prefix.length - a.prefix.length)
  for (const p of sorted) if (value.startsWith(p.prefix)) return { provider: p, query: value.slice(p.prefix.length).trimStart() }
  return { provider: providers.find((p) => p.prefix === ''), query: value }
}

/** Разовый выбор из списка (переключатель темы, выбор ветки и т.п.). */
export interface QuickPickRequest {
  placeholder: string
  /** обещание — список открывается сразу с «Загрузка…» (файлы для @ собираются секунды) */
  items: QuickItem[] | Promise<QuickItem[]>
  activeId?: string
}

interface QuickInputState {
  open: boolean
  value: string
  pick: QuickPickRequest | null
  show: (value?: string) => void
  showPick: (req: QuickPickRequest) => void
  hide: () => void
  setValue: (v: string) => void
}

export const useQuickInput = create<QuickInputState>((set) => ({
  open: false,
  value: '',
  pick: null,
  show: (value = '') => set({ open: true, value, pick: null }),
  showPick: (pick) => set({ open: true, value: '', pick }),
  hide: () => set({ open: false, pick: null }),
  setValue: (value) => set({ value }),
}))
