import type { StateCore } from 'markdown-it'

/**
 * Строки исходника на блоках (`data-line` — первая, `data-line-end` — последняя, с 1): по ним выделение в просмотре
 * Markdown переводится в строки файла, а в ленте чата — в исходник ответа («Спросить ИИ о выделенном»). Справке не нужно.
 */
export function sourceLines(state: StateCore): void {
  for (const t of state.tokens) {
    if (!t.map || !(t.nesting === 1 || t.type === 'fence' || t.type === 'code_block' || t.type === 'hr')) continue
    t.attrSet('data-line', String(t.map[0] + 1))
    t.attrSet('data-line-end', String(t.map[1]))
  }
}
