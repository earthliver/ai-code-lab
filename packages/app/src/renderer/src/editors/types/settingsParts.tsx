import { createContext, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { useSettingsSections, toggleSection, type SettingsSection } from './settingsSections'
import { markParts, matches, searchWords } from './settingsSearch'

// Строительные блоки вкладки «Настройки» — общие для разделов ядра и разделов модулей (registerSettingsSection).
// Поиск (поле вверху вкладки) блоки понимают сами: строка без совпадения в подписи и пояснении не рисуется, раздел в
// поиске раскрыт; раздел, чей заголовок подошёл под запрос, показывает все свои строки.

/** Слова запроса поиска; пустой список — поиска нет. */
export function useSearchWords(): string[] {
  const query = useSettingsSections((st) => st.query)
  return useMemo(() => searchWords(query), [query])
}

/** Запрос совпал с заголовком раздела — все строки раздела видны. */
const SectionHit = createContext(false)

/** Текст с подсветкой найденных слов. */
function Marked({ text, words }: { text: string; words: readonly string[] }) {
  if (!words.length) return <>{text}</>
  return (
    <>
      {markParts(text, words).map((p, i) =>
        p.hit ? (
          <mark key={i}>
            {p.text}
          </mark>
        ) : (
          p.text
        ),
      )}
    </>
  )
}

export function Row({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  const words = useSearchWords()
  const sectionHit = useContext(SectionHit)
  if (words.length && !sectionHit && !matches(words, label, hint)) return null
  return (
    <div className="setting-row">
      <div className="setting-label">
        <div>
          <Marked text={label} words={words} />
        </div>
        {hint && (
          <div className="muted small">
            <Marked text={hint} words={words} />
          </div>
        )}
      </div>
      <div className="setting-control">{children}</div>
    </div>
  )
}

/**
 * Блок со своей вёрсткой (карточка модуля): в поиске виден, если запрос найден в его тексте на экране — названии,
 * описании, подписях внутри — или в заголовке раздела. Текст берётся из нарисованного блока, поэтому знать его
 * устройство не нужно. Без поиска — просто содержимое, без обёртки.
 */
export function SearchItem({ children }: { children: ReactNode }) {
  const words = useSearchWords()
  const sectionHit = useContext(SectionHit)
  const box = useRef<HTMLDivElement>(null)
  const [found, setFound] = useState(false)
  // до отрисовки кадра: блок без совпадения на экране не мелькает
  useLayoutEffect(() => {
    if (words.length) setFound(matches(words, box.current?.textContent ?? ''))
  })
  if (!words.length) return <>{children}</>
  const hit = sectionHit || found
  return (
    <div ref={box} className={hit ? 'settings-hit' : undefined} hidden={!hit}>
      {children}
    </div>
  )
}

/** Поле, которое сохраняется по потере фокуса (не на каждое нажатие). */
export function LazyInput(props: { value: string; onCommit: (v: string) => void; placeholder?: string; width?: number }) {
  const [v, setV] = useState(props.value)
  useEffect(() => setV(props.value), [props.value])
  return (
    <input
      className="input"
      style={{ width: props.width ?? 320 }}
      value={v}
      placeholder={props.placeholder}
      onChange={(e) => setV(e.target.value)}
      onBlur={() => v !== props.value && props.onCommit(v)}
      onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
    />
  )
}

/** Многострочное поле: сохраняется, когда фокус ушёл. */
export function LazyTextarea(props: { value: string; onCommit: (v: string) => void; placeholder?: string; maxLength?: number }) {
  const [v, setV] = useState(props.value)
  useEffect(() => setV(props.value), [props.value])
  return (
    <textarea
      className="input"
      rows={3}
      style={{ width: 420, maxWidth: '100%', resize: 'vertical' }}
      value={v}
      maxLength={props.maxLength}
      placeholder={props.placeholder}
      onChange={(e) => setV(e.target.value)}
      onBlur={() => v !== props.value && props.onCommit(v)}
    />
  )
}

/**
 * Раздел настроек: заголовок раскрывает и сворачивает, свёрнутый не рисует содержимое. В поиске раздел раскрыт
 * (сворачивать нечего — видны только совпадения), а без совпадений его прячет CSS.
 */
export function Section({ id, title, children }: { id: SettingsSection; title: string; children: ReactNode }) {
  const opened = useSettingsSections((st) => st.open.includes(id))
  const words = useSearchWords()
  const searching = words.length > 0
  const titleHit = matches(words, title)
  const open = opened || searching
  return (
    <section className={'settings-section' + (open ? ' open' : '') + (titleHit ? ' title-hit' : '')} id={`settings-${id}`}>
      <h2>
        <button className="settings-section-head" aria-expanded={open} disabled={searching} onClick={() => toggleSection(id)}>
          <i className={`codicon codicon-chevron-${open ? 'down' : 'right'}`} />
          <Marked text={title} words={words} />
        </button>
      </h2>
      {open && (
        <SectionHit.Provider value={titleHit}>
          <div className="settings-section-body">{children}</div>
        </SectionHit.Provider>
      )}
    </section>
  )
}
