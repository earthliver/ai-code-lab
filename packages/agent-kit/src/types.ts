/** Внутренние типы плана и улик (наружу уходят PlanView из @efpat/shared/agentkit). */

/** Что в пункте плана можно проверить машинно. */
export type Token = { kind: 'path' | 'dir' | 'cmd'; text: string }

export type TokenHit = { token: Token; detail: string; at?: number }

export type ItemEvidence = {
  tokens: Token[]
  hits: TokenHit[]
  /** файлы из пункта, которых улика не подтвердила: пока их нет — пункт не сделан */
  missingPaths: Token[]
  done: boolean
  reason?: string
}

export type PlanItem = {
  key: string
  text: string
  depth: number
  isGroup: boolean
  fileChecked: boolean
  line: number
  /** строка пункта плюс вложенные строки: пути часто живут именно в них */
  body: string
  tokens: Token[]
  children: PlanItem[]
}

/** Отметка, которую поставила сама сессия в <план>.progress.json. */
export type ProgressMark = { line?: number; text?: string; note?: string }

export type ProgressFile = {
  filePath: string
  mtimeMs: number
  done: ProgressMark[]
  notDone: ProgressMark[]
}

export type Plan = {
  filePath: string
  title: string
  mtimeMs: number
  fromSession: boolean
  items: PlanItem[]
  flat: PlanItem[]
}
