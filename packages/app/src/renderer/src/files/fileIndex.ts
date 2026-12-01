import { invoke } from '../ipc'

export interface FileIndex {
  files: { path: string; rel: string }[]
  truncated: boolean
}

const MEMO_MS = 10_000
const memo = new Map<string, { at: number; promise: Promise<FileIndex> }>()

/**
 * Список файлов рабочей области (или папки `root` — рабочей папки чата). Один запрос на несколько секунд: Quick Open
 * спрашивает на каждую букву, а в профиле пользователя файлов десятки тысяч.
 */
export function fileIndex(root?: string): Promise<FileIndex> {
  const key = root?.toLowerCase() ?? ''
  const hit = memo.get(key)
  if (hit && Date.now() - hit.at < MEMO_MS) return hit.promise
  const promise = invoke('fs.index', root ? { root } : {})
  memo.set(key, { at: Date.now(), promise })
  promise.catch(() => {
    if (memo.get(key)?.promise === promise) memo.delete(key)
  })
  return promise
}
