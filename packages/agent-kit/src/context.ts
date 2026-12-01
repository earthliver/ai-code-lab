import { open } from 'node:fs/promises'
import type { ContextView } from '@efpat/shared/agentkit'
import { contextWindowFor, pctUsed } from '@efpat/shared/statusFormat'
import { linesOf, parseLine, tsOf, type Rec } from './jsonl'

const TAIL_STEPS = [256 * 1024, 2 * 1024 * 1024]

/**
 * Контекст сессии по журналу: usage последнего ответа основной ветки (вход + чтение и запись
 * кэша) и окно по имени модели. Так считает расширение Claude Status (src/sessionIndex.ts);
 * у чатов приложения точнее getContextUsage() из SDK, эта функция — для внешних сессий.
 */
export async function readSessionContext(filePath: string): Promise<ContextView | null> {
  let fh
  try {
    fh = await open(filePath, 'r')
  } catch {
    return null
  }
  try {
    const { size } = await fh.stat()
    for (const step of TAIL_STEPS) {
      const len = Math.min(size, step)
      const buf = Buffer.alloc(len)
      await fh.read(buf, 0, len, size - len)
      const lines = linesOf(buf.toString('utf8'), len < size)
      for (let i = lines.length - 1; i >= 0; i--) {
        if (!lines[i]!.includes('"assistant"') || !lines[i]!.includes('"usage"')) continue
        const rec = parseLine(lines[i]!)
        if (!rec || rec.type !== 'assistant' || rec.isSidechain === true || rec.isMeta === true) continue
        const msg = rec.message as { model?: string; usage?: Rec } | undefined
        const usage = msg?.usage
        if (!usage || typeof usage.input_tokens !== 'number' || msg?.model === '<synthetic>') continue
        const used =
          usage.input_tokens +
          (typeof usage.cache_read_input_tokens === 'number' ? usage.cache_read_input_tokens : 0) +
          (typeof usage.cache_creation_input_tokens === 'number' ? usage.cache_creation_input_tokens : 0)
        const win = contextWindowFor(msg?.model)
        return { model: msg?.model, usedTokens: used, windowTokens: win.tokens, estimated: win.estimated, percent: pctUsed(used, win.tokens), at: tsOf(rec) }
      }
      if (len >= size) break
    }
    return null
  } finally {
    await fh.close()
  }
}
