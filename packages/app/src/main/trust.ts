import { EventEmitter } from 'node:events'
import { join, resolve, sep } from 'node:path'
import { readJson, writeJsonAtomic } from './jsonFile'
import { pathKey } from '@efpat/shared/platformPath'

/**
 * Папки, которым пользователь доверил исполняемые настройки проекта: репозитории с опасным .git/config (F2)
 * и рабочие папки агента, из которых грузятся хуки/MCP/env Claude Code (F3). Доверие — явное и запоминается;
 * вложенная папка наследует доверие от предка. Хранится списком абсолютных путей в config\trust.json.
 *
 * Исключения — записи «!путь»: клон чужого репозитория внутри доверенной папки (например, весь профиль) остаётся
 * недоверенным. Побеждает самая длинная подходящая запись, при равной длине — исключение. Формат файла прежний
 * (массив строк): старые версии приложения запись «!…» просто ни с чем не сопоставят.
 */
export class TrustStore extends EventEmitter<{ changed: [] }> {
  private readonly file: string
  private trusted = new Set<string>()
  private denied = new Set<string>()

  constructor(configDir: string) {
    super()
    this.file = join(configDir, 'trust.json')
    const raw = readJson(this.file)
    if (Array.isArray(raw))
      for (const p of raw) {
        if (typeof p !== 'string' || !p.trim()) continue
        if (p.startsWith('!')) this.denied.add(norm(p.slice(1)))
        else this.trusted.add(norm(p))
      }
  }

  isTrusted(path: string): boolean {
    const p = norm(path)
    const longest = (set: Set<string>) => {
      let n = -1
      for (const t of set) if ((p === t || p.startsWith(t + sep)) && t.length > n) n = t.length
      return n
    }
    const allow = longest(this.trusted)
    return allow >= 0 && allow > longest(this.denied)
  }

  /** Доверенные папки (без исключений). */
  list(): string[] {
    return [...this.trusted]
  }

  /** Доверять папке: снимает исключение с неё самой; запись добавляется, только если доверия всё ещё нет. */
  trust(path: string): void {
    const p = norm(path)
    const undenied = this.denied.delete(p)
    if (this.isTrusted(p)) {
      if (undenied) this.save()
      return
    }
    this.trusted.add(p)
    this.save()
  }

  untrust(path: string): void {
    if (this.trusted.delete(norm(path))) this.save()
  }

  /**
   * Исключение: папка недоверенная, даже если доверен её предок (и если предка доверят потом). Ставится на каждый
   * клон с сервера — чужой код не должен запускать хуки и MCP проекта только потому, что лежит в профиле.
   */
  deny(path: string): void {
    const p = norm(path)
    const removed = this.trusted.delete(p)
    if (this.denied.has(p) && !removed) return
    this.denied.add(p)
    this.save()
  }

  private save(): void {
    writeJsonAtomic(this.file, [...this.trusted, ...[...this.denied].map((d) => `!${d}`)])
    this.emit('changed')
  }
}

/**
 * Абсолютный путь без завершающих разделителей; регистр сложен там, где ФС его не различает (Windows всегда,
 * macOS — том без учёта регистра, как APFS по умолчанию).
 */
function norm(p: string): string {
  const r = resolve(p)
  if (process.platform === 'win32') return r.replace(/[\\/]+$/, '').toLowerCase()
  return pathKey(r.replace(/\/+$/, '') || '/')
}
