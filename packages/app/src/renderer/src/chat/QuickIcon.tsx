import type { CSSProperties } from 'react'

/** Раскрытая ладонь («передать дело») — в codicons руки нет; линии в духе codicons, цвет — текста кнопки. */
export function HandIcon() {
  return (
    <svg className="hand-icon" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="M5.6 8.4V3.2a1 1 0 0 1 2 0v4.4M7.6 7.4V2.2a1 1 0 0 1 2 0v5.2M9.6 7.6V3.2a1 1 0 0 1 2 0v5M11.6 8.2V5.2a1 1 0 0 1 2 0v5.4c0 2.6-2 4.6-4.6 4.6h-.6c-1.5 0-2.6-.6-3.5-1.7l-2.3-2.9a1 1 0 0 1 1.5-1.3l1.5 1.5V8.4" />
    </svg>
  )
}

/**
 * Значок кнопки поля ввода: `hand` — ладонь, `pie` — пирог заполненности контекста (`pct`, `known` — известна ли
 * заполненность), остальное — codicon.
 */
export function QuickIcon({ icon, pct = 0, known = false }: { icon: string; pct?: number; known?: boolean }) {
  if (icon === 'hand') return <HandIcon />
  if (icon === 'pie') return <span className={`ctx-pie${known ? '' : ' unknown'}`} style={{ '--p': pct } as CSSProperties} aria-hidden />
  return <i className={`codicon codicon-${icon}`} aria-hidden />
}
