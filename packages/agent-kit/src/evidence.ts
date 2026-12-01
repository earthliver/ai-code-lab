import { readdir, stat } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { isBlockedPath } from '@efpat/shared/dangerousPath'
import { locale, t } from '@efpat/shared/i18n'
import { matchMark } from './progress'
import type { ItemEvidence, Plan, PlanItem, ProgressFile, Token, TokenHit } from './types'

/*
 * Улики выполнения пунктов плана. Перенесено из claude-agents-view (src/evidence.ts).
 *
 * Из текста пункта выдираются пути, папки и команды, потом каждый токен проверяется: файл
 * существует и свежее плана / правился в логе / внутри папки есть свежее / команда прогонялась.
 * Пункт сделан, если есть улика и ни один файл из пункта не остался нетронутым.
 */

/**
 * Расширения, по которым строка считается путём к файлу. Список закрытый нарочно: без него
 * доменные имена (`p-cea.life`) и версии пакетов выглядят как файлы.
 */
const EXT =
  'ts|tsx|js|jsx|mjs|cjs|json|jsonl|sql|md|py|pyw|ps1|psm1|sh|bat|cmd|css|scss|less|html|htm|' +
  'yml|yaml|kt|kts|java|cs|xaml|toml|ini|env|txt|vue|svelte|rs|go|rb|php|swift|c|h|cpp|hpp|' +
  'pptx|xlsx|docx|csv|svg|png|proto|gradle|lock'

const PATH_RE = new RegExp('(?<![\\w./\\\\-])((?:[\\w.@()+-]+[\\\\/])*[\\w.@()+-]+\\.(?:' + EXT + '))(?![\\w])', 'gi')
const DIR_RE = /(?<![\w./\\-])((?:[\w.@+-]+[\\/]){1,6}[\w.@+-]*)(?![\w])/g
const BACKTICK_RE = /`([^`\n]{2,120})`/g
const CMD_HEAD =
  /^(npm|npx|pnpm|yarn|node|python|py|pytest|git|docker|docker-compose|dotnet|gradlew|\.\/gradlew|powershell|pwsh|curl|psql|uvx|pip|cargo|go|make|tsc|vsce|code)\b/i

/** сколько улик держим на пункт */
const MAX_TOKENS = 8
/** насколько глубоко смотрим в папку, ища свежие файлы */
const DIR_DEPTH = 2
const MAX_DIR_ENTRIES = 400
const SKIP_DIRS = new Set(['node_modules', '.git', 'out', 'dist', 'build', '.next', 'bin', 'obj', '__pycache__', '.venv'])

/**
 * Папки облачной синхронизации. Каталог с заглушками Nextcloud/OneDrive при readdir уходит в сеть
 * и может висеть минутами (проверено: план с `Nextcloud\Projects`). В приложении это хуже, чем
 * в расширении: зависшие вызовы занимают пул потоков libuv процесса истории, и встаёт поиск.
 * Поэтому на диске там улик не ищем — остаются улики из журнала (правки и команды).
 */
// macOS: облака File Provider живут в ~/Library/CloudStorage/<облако>-<учётка>, iCloud — в ~/Library/Mobile Documents
const CLOUD_SEGMENT = /^(nextcloud\d*|onedrive(\s-\s.*)?|dropbox|google drive|icloud ?drive|cloudstorage|mobile documents)$/i

export function isCloudPath(p: string): boolean {
  return p.split(/[\\/]/).some((seg) => CLOUD_SEGMENT.test(seg))
}

function normalize(p: string): string {
  return p.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()
}

function trimToken(s: string): string {
  return s.replace(/^[('"`]+/, '').replace(/[)'"`,.;:]+$/, '')
}

function isUrlish(s: string): boolean {
  return s.includes('://') || /^(https?|ftp|file)$/i.test(s.split(/[\\/]/)[0]!)
}

/**
 * Всё, что в пункте можно проверить машинно. Шум не страшен: улика засчитывается только если
 * файл или папка реально существуют и изменены после записи плана. Поэтому регулярки щедрые.
 */
export function tokensOf(body: string): Token[] {
  const out: Token[] = []
  const seen = new Set<string>()
  const add = (kind: Token['kind'], text: string): void => {
    const t = trimToken(text)
    if (!t || isUrlish(t)) return
    const key = kind + ':' + normalize(t)
    if (seen.has(key) || out.length >= MAX_TOKENS) return
    seen.add(key)
    out.push({ kind, text: t })
  }
  const paths = new Set<string>()
  for (const m of body.matchAll(PATH_RE)) {
    paths.add(normalize(trimToken(m[1]!)))
    add('path', m[1]!)
  }
  for (const m of body.matchAll(DIR_RE)) {
    const raw = trimToken(m[1]!)
    const norm = normalize(raw)
    // «папка» с известным расширением — тот же путь, уже добавленный выше
    if (!norm.includes('/') || paths.has(norm)) continue
    if (norm.split('/').some((seg) => paths.has(seg))) continue
    add('dir', raw)
  }
  for (const m of body.matchAll(BACKTICK_RE)) {
    const raw = m[1]!.trim()
    if (CMD_HEAD.test(raw)) add('cmd', raw)
  }
  return out
}

type Probe = { mtimeMs: number; isDir: boolean } | undefined

function when(ms: number): string {
  const d = new Date(ms)
  const sameDay = d.toDateString() === new Date().toDateString()
  const hhmm = String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0')
  if (sameDay) return hhmm
  return d.toLocaleDateString(locale(), { day: '2-digit', month: '2-digit' }) + ' ' + hhmm
}

export class EvidenceResolver {
  /** кэш stat на один прогон: один и тот же путь встречается в нескольких пунктах */
  private readonly statCache = new Map<string, Promise<Probe>>()
  private readonly dirCache = new Map<string, Promise<number>>()

  constructor(
    private readonly roots: string[],
    private readonly touchedFiles: Set<string>,
    private readonly commands: Set<string>,
    private readonly since: number,
    private readonly progress?: ProgressFile,
    /** папки рабочей области: внутри сетевой из них сетевые пути проверяются, остальные — нет (NTLM-хеш хосту) */
    private readonly trustedRoots: readonly string[] = [],
  ) {}

  private probe(full: string): Promise<Probe> {
    const key = full.toLowerCase()
    let hit = this.statCache.get(key)
    if (!hit) {
      hit = stat(full)
        .then((st) => ({ mtimeMs: st.mtimeMs, isDir: st.isDirectory() }) as Probe)
        .catch(() => undefined)
      this.statCache.set(key, hit)
    }
    return hit
  }

  /**
   * Время первого найденного внутри папки файла свежее `since`; 0, если такого нет. Первого,
   * а не самого свежего: нужен факт «внутри работали», и выход по первому попаданию экономит
   * сотни stat'ов на больших каталогах.
   */
  private freshIn(full: string, depth = DIR_DEPTH): Promise<number> {
    const key = full.toLowerCase() + '|' + depth
    let hit = this.dirCache.get(key)
    if (!hit) {
      hit = (async () => {
        let entries
        try {
          entries = await readdir(full, { withFileTypes: true })
        } catch {
          return 0
        }
        if (entries.length > MAX_DIR_ENTRIES) entries = entries.slice(0, MAX_DIR_ENTRIES)
        const dirs: string[] = []
        for (const entry of entries) {
          if (entry.isDirectory()) {
            if (depth > 0 && !SKIP_DIRS.has(entry.name.toLowerCase()) && !CLOUD_SEGMENT.test(entry.name)) dirs.push(entry.name)
            continue
          }
          try {
            const st = await stat(join(full, entry.name))
            if (st.mtimeMs >= this.since) return st.mtimeMs
          } catch {
            // файл исчез — не улика
          }
        }
        // файлы текущего уровня смотрим раньше вложенных папок: попадание там дешевле
        for (const name of dirs) {
          const found = await this.freshIn(join(full, name), depth - 1)
          if (found) return found
        }
        return 0
      })()
      this.dirCache.set(key, hit)
    }
    return hit
  }

  /** правился ли в логе сессии файл, чей путь оканчивается на этот токен */
  private touched(token: string): boolean {
    const norm = normalize(token)
    if (this.touchedFiles.has(norm)) return true
    const tail = '/' + norm
    for (const f of this.touchedFiles) if (f.endsWith(tail)) return true
    return false
  }

  private touchedUnder(dir: string): boolean {
    const norm = normalize(dir) + '/'
    for (const f of this.touchedFiles) if (f.includes('/' + norm) || f.startsWith(norm)) return true
    return false
  }

  private ranCommand(cmd: string): boolean {
    const norm = cmd.toLowerCase().replace(/\s+/g, ' ').trim()
    for (const c of this.commands) if (c.includes(norm)) return true
    return false
  }

  private async resolveToken(token: Token): Promise<TokenHit | undefined> {
    if (token.kind === 'cmd') return this.ranCommand(token.text) ? { token, detail: t('команда выполнялась') } : undefined
    if (token.kind === 'path' && this.touched(token.text)) return { token, detail: t('правился в этой сессии') }
    if (token.kind === 'dir' && this.touchedUnder(token.text)) return { token, detail: t('внутри правились файлы') }
    for (const root of this.roots) {
      const full = resolve(root, token.text)
      // корни идут и из журнала (cwd, папки правленых файлов): сетевой путь оттуда мог подложить чужой текст
      if (isCloudPath(full) || isBlockedPath(full, this.trustedRoots)) continue
      const st = await this.probe(full)
      if (token.kind === 'path') {
        if (st && !st.isDir && st.mtimeMs >= this.since) return { token, detail: t('изменён {when}', { when: when(st.mtimeMs) }), at: st.mtimeMs }
        continue
      }
      if (!st || !st.isDir) continue
      const fresh = await this.freshIn(full)
      if (fresh) return { token, detail: t('внутри есть свежее: {when}', { when: when(fresh) }), at: fresh }
    }
    return undefined
  }

  async forItem(item: PlanItem): Promise<ItemEvidence> {
    // слово сессии сильнее любых эвристик: она эту работу и делала
    const said = this.progress ? matchMark(item, this.progress.notDone) : undefined
    if (said) {
      return { tokens: item.tokens, hits: [], missingPaths: [], done: false, reason: said.note ? t('Claude: не сделано — {note}', { note: said.note }) : t('Claude: не сделано') }
    }
    const saidDone = this.progress ? matchMark(item, this.progress.done) : undefined
    if (saidDone) {
      return { tokens: item.tokens, hits: [], missingPaths: [], done: true, reason: saidDone.note ? t('отметил Claude: {note}', { note: saidDone.note }) : t('отметил Claude') }
    }
    if (item.fileChecked) return { tokens: [], hits: [], missingPaths: [], done: true, reason: t('в плане стоит [x]') }
    const tokens = item.tokens
    if (!tokens.length) return { tokens, hits: [], missingPaths: [], done: false }
    const hits: TokenHit[] = []
    for (const token of tokens) {
      const hit = await this.resolveToken(token)
      if (hit) hits.push(hit)
    }
    const hitKeys = new Set(hits.map((h) => h.token.kind + ':' + normalize(h.token.text)))
    const missingPaths = tokens.filter((t) => t.kind === 'path' && !hitKeys.has('path:' + normalize(t.text)))
    // правило одно и предсказуемое: улика есть, и ни один файл из пункта не остался нетронутым
    return { tokens, hits, missingPaths, done: hits.length > 0 && missingPaths.length === 0 }
  }
}

export type EvidenceMap = Map<string, ItemEvidence>

export async function resolvePlan(plan: Plan, resolver: EvidenceResolver): Promise<EvidenceMap> {
  const map: EvidenceMap = new Map()
  for (const item of plan.flat) {
    if (item.isGroup) continue
    map.set(item.key, await resolver.forItem(item))
  }
  return map
}
