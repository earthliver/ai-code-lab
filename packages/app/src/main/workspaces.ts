import { createHash } from 'node:crypto'
import { existsSync, statSync } from 'node:fs'
import { basename, join, resolve } from 'node:path'
import { EventEmitter } from 'node:events'
import type { WorkspaceRecord } from '@efpat/shared'
import { t } from '@efpat/shared/i18n'
import { debouncedWriter, readJson, writeJsonAtomic } from './jsonFile'
import { pathKey } from '@efpat/shared/platformPath'

const MAX_RECENT = 30
const EMPTY_ID = 'empty'

/** Нормализованный ключ папки: Windows не различает регистр (macOS — по тому, APFS по умолчанию тоже). */
export function folderKey(folder: string): string {
  const r = resolve(folder)
  if (process.platform === 'win32') return r.replace(/[\\/]+$/, '').toLowerCase()
  return pathKey(r.replace(/\/+$/, '') || '/')
}

export function workspaceId(folders: string[]): string {
  if (!folders.length) return EMPTY_ID
  const key = folders.map(folderKey).sort().join('|')
  return createHash('sha1').update(key).digest('hex').slice(0, 12)
}

export function workspaceName(folders: string[]): string {
  if (!folders.length) return t('Без папки')
  const first = basename(resolve(folders[0]!)) || folders[0]!
  return folders.length === 1 ? first : t('{first} и ещё {n}', { first, n: folders.length - 1 })
}

/**
 * Рабочие области: набор папок + раскладка вкладок. Список недавних — workspaces.json,
 * раскладка каждой области — workspaces/<id>/layout.json.
 */
export class WorkspaceService extends EventEmitter<{ changed: [WorkspaceRecord | null] }> {
  private readonly file: string
  private recent: WorkspaceRecord[]
  private current: WorkspaceRecord | null = null
  private readonly writeLayout = debouncedWriter(300)

  constructor(private readonly configDir: string) {
    super()
    this.file = join(configDir, 'workspaces.json')
    const raw = readJson(this.file)
    this.recent = Array.isArray(raw) ? (raw as WorkspaceRecord[]).filter((w) => w && typeof w.id === 'string') : []
  }

  getCurrent(): WorkspaceRecord | null {
    return this.current
  }

  getRecent(): WorkspaceRecord[] {
    return this.recent
  }

  open(folders: string[]): WorkspaceRecord {
    const valid: string[] = []
    const seen = new Set<string>()
    for (const f of folders) {
      const abs = resolve(f)
      const key = folderKey(abs)
      if (seen.has(key)) continue
      if (!existsSync(abs) || !statSync(abs).isDirectory()) continue
      seen.add(key)
      valid.push(abs)
    }
    const rec: WorkspaceRecord = { id: workspaceId(valid), name: workspaceName(valid), folders: valid, lastOpened: Date.now() }
    this.current = rec
    if (valid.length) {
      this.recent = [rec, ...this.recent.filter((w) => w.id !== rec.id)].slice(0, MAX_RECENT)
      writeJsonAtomic(this.file, this.recent)
    }
    this.emit('changed', rec)
    return rec
  }

  restore(id: string | null): WorkspaceRecord {
    const rec = id ? this.recent.find((w) => w.id === id) : undefined
    return this.open(rec?.folders ?? [])
  }

  addFolders(folders: string[]): WorkspaceRecord {
    return this.open([...(this.current?.folders ?? []), ...folders])
  }

  removeFolder(folder: string): WorkspaceRecord {
    const key = folderKey(folder)
    return this.open((this.current?.folders ?? []).filter((f) => folderKey(f) !== key))
  }

  private layoutFile(id: string): string {
    if (!/^[a-z0-9]+$/.test(id)) throw Object.assign(new Error(t('Некорректный id рабочей области')), { code: 'BAD_ID' })
    return join(this.configDir, 'workspaces', id, 'layout.json')
  }

  loadLayout(id: string): unknown {
    return readJson(this.layoutFile(id)) ?? null
  }

  saveLayout(id: string, data: unknown): void {
    this.writeLayout(this.layoutFile(id), data)
  }
}
