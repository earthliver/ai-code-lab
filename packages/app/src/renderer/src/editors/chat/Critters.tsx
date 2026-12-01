import { createContext, useContext, useState, type CSSProperties, type ReactElement } from 'react'
import { t } from '@efpat/shared/i18n'
import { useApp } from '../../state/app'

/**
 * Зверьки, пока ИИ работает: десять маленьких SVG-животных (смотрят вправо, рост 40×24), ноги, хвост и туловище
 * двигаются через CSS (chat.css, «зверьки»). Один зверёк на ход: зерно — чат и номер хода (CritterSeed), так строка
 * «Агент работает…» и заголовок «Размышляет…» показывают одного и того же. Без зерна — случайный при появлении.
 * Классы частей: lg a / lg b — ноги в противофазе, bd — туловище целиком, tl — хвост, fl — ласт, dirt — комья земли,
 * o — контур (currentColor, виден и на светлом, и на тёмном фоне).
 */
interface CritterDef {
  id: string
  /** полшага, с */
  gait: number
  /** проход по дорожке, с */
  cross: number
  /** походка: обычная, прыжками, вперевалку */
  kind?: 'hop' | 'waddle'
  body: ReactElement
}

const CRITTERS: CritterDef[] = [
  {
    id: 'cat',
    gait: 0.18,
    cross: 5,
    body: (
      <g className="bd">
        <path className="tl" d="M9.5 11.5C6 11 3.6 8.6 4.2 4.2" fill="none" stroke="#D9853B" strokeWidth="2.4" strokeLinecap="round" />
        <rect className="lg b" x="12.2" y="15" width="2.3" height="7" rx="1.15" fill="#C9772F" />
        <rect className="lg a" x="23.4" y="15" width="2.3" height="7" rx="1.15" fill="#C9772F" />
        <ellipse className="o" cx="17.5" cy="13" rx="9" ry="5" fill="#F2A65A" />
        <path d="M14 8.6l1.2 2.4M17 8.1l1 2.5M20 8.3l.8 2.4" stroke="#D9853B" strokeWidth="1" strokeLinecap="round" />
        <rect className="lg a" x="10.2" y="15.4" width="2.4" height="6.6" rx="1.2" fill="#F2A65A" />
        <rect className="lg b" x="21.2" y="15.4" width="2.4" height="6.6" rx="1.2" fill="#F2A65A" />
        <path className="o" d="M24.6 7.4 25.2 2.8 28.2 5.4ZM29.6 5.2 32.4 3 32.6 7.6Z" fill="#E08E45" />
        <circle className="o" cx="28.6" cy="9.6" r="4.6" fill="#F2A65A" />
        <circle cx="30.4" cy="8.9" r=".85" fill="#2B2B2B" />
        <circle cx="33" cy="10.7" r=".65" fill="#E05A6A" />
        <path d="M32.4 11.4l3-.5M32.4 12l3 .6" stroke="#8A6A4A" strokeWidth=".4" />
      </g>
    ),
  },
  {
    id: 'capybara',
    gait: 0.32,
    cross: 9,
    body: (
      <g className="bd">
        <rect className="lg b" x="10.5" y="15.5" width="2.6" height="6.5" rx="1.3" fill="#7E5530" />
        <rect className="lg a" x="23" y="15.5" width="2.6" height="6.5" rx="1.3" fill="#7E5530" />
        <rect className="o" x="6" y="7.5" width="23" height="10.5" rx="5.2" fill="#A0703F" />
        <rect className="lg a" x="8" y="15.5" width="2.8" height="6.5" rx="1.4" fill="#A0703F" />
        <rect className="lg b" x="20.5" y="15.5" width="2.8" height="6.5" rx="1.4" fill="#A0703F" />
        <rect className="o" x="24" y="5.2" width="11.5" height="8.6" rx="3.6" fill="#A0703F" />
        <rect x="32.2" y="7.6" width="3.3" height="4.6" rx="1.5" fill="#7E5530" />
        <circle cx="25.8" cy="5.6" r="1.4" fill="#7E5530" />
        <circle cx="29.2" cy="8" r=".8" fill="#222" />
        <circle cx="34.2" cy="8.8" r=".45" fill="#3A2614" />
        {/* мандаринка на голове */}
        <circle className="o" cx="28.6" cy="3.2" r="1.9" fill="#F5A623" />
        <path d="M28.6 1.4c.6-.8 1.6-.9 2.2-.5-.6.7-1.4.9-2.2.5Z" fill="#5FA046" />
      </g>
    ),
  },
  {
    id: 'mouse',
    gait: 0.12,
    cross: 4,
    body: (
      <g className="bd">
        <path className="tl" d="M13.5 16.5C9.5 15.5 7 19.5 2.5 17.6" fill="none" stroke="#D49AA4" strokeWidth=".9" strokeLinecap="round" />
        <rect className="lg b" x="16.5" y="18.5" width="1.6" height="3.5" rx=".8" fill="#8A9099" />
        <rect className="lg a" x="23.5" y="18.5" width="1.6" height="3.5" rx=".8" fill="#8A9099" />
        <ellipse className="o" cx="20" cy="16" rx="7" ry="4.4" fill="#A9AFB8" />
        <rect className="lg a" x="15" y="18.8" width="1.7" height="3.2" rx=".85" fill="#A9AFB8" />
        <rect className="lg b" x="22" y="18.8" width="1.7" height="3.2" rx=".85" fill="#A9AFB8" />
        <circle className="o" cx="25.2" cy="11.4" r="2.7" fill="#A9AFB8" />
        <circle cx="25.2" cy="11.4" r="1.6" fill="#F2A7B5" />
        <ellipse className="o" cx="28" cy="14.6" rx="4.4" ry="3" transform="rotate(14 28 14.6)" fill="#A9AFB8" />
        <circle cx="28.6" cy="13.8" r=".6" fill="#222" />
        <circle cx="32.2" cy="15.9" r=".6" fill="#E07A8A" />
      </g>
    ),
  },
  {
    id: 'mole',
    gait: 0.22,
    cross: 8,
    body: (
      <g className="bd">
        <circle className="dirt" cx="6" cy="20" r=".9" fill="#8B6B4A" />
        <circle className="dirt d2" cx="4" cy="18.6" r=".7" fill="#8B6B4A" />
        <rect className="lg b" x="11.5" y="16" width="2.6" height="6" rx="1.3" fill="#3E3735" />
        <rect className="lg a" x="25" y="16" width="3.2" height="6" rx="1.6" fill="#D98A93" />
        <ellipse className="o" cx="19" cy="14" rx="10.5" ry="6" fill="#5B5250" />
        <ellipse className="o" cx="29.5" cy="14.6" rx="4.6" ry="3.8" fill="#5B5250" />
        <ellipse cx="34" cy="15.2" rx="2" ry="1.3" fill="#F0A0A8" />
        <circle cx="30.2" cy="12.9" r=".5" fill="#1E1A19" />
        <rect className="lg a" x="9" y="16.5" width="2.6" height="5.5" rx="1.3" fill="#5B5250" />
        <rect className="lg b" x="22.5" y="16.5" width="3.4" height="5.5" rx="1.7" fill="#F0A0A8" />
      </g>
    ),
  },
  {
    id: 'hedgehog',
    gait: 0.14,
    cross: 7,
    body: (
      <g className="bd">
        <rect className="lg b" x="12" y="18" width="2" height="4" rx="1" fill="#A07D58" />
        <rect className="lg a" x="24" y="18" width="2" height="4" rx="1" fill="#A07D58" />
        <ellipse cx="19" cy="16.2" rx="9.6" ry="4.4" fill="#C9A27A" />
        <path
          className="o"
          d="M6.5 17.5 7.6 12 9.6 14.4 11 9 13.3 12.4 15 7.6 17.3 11.4 19.4 7 21.4 11 23.4 8 24.8 11.6 27 9.8 27.6 15.5Z"
          fill="#6E4E37"
        />
        <rect className="lg a" x="10" y="18.2" width="2.1" height="3.8" rx="1" fill="#C9A27A" />
        <rect className="lg b" x="22" y="18.2" width="2.1" height="3.8" rx="1" fill="#C9A27A" />
        <path className="o" d="M25.5 13.2c3-.6 6.3.9 8.3 3.4-2.6 1.4-6.4 1.6-8.6.3Z" fill="#E3C29B" />
        <circle cx="29.4" cy="14.6" r=".6" fill="#222" />
        <circle cx="33.7" cy="16.5" r=".7" fill="#2B2B2B" />
        <circle cx="27.2" cy="12.9" r=".9" fill="#C9A27A" />
      </g>
    ),
  },
  {
    id: 'fox',
    gait: 0.17,
    cross: 4.5,
    body: (
      <g className="bd">
        <path className="o tl" d="M9.5 12C4.5 9.6 1.2 12.4 1.6 16.2 5 16.4 7.6 15 9.6 13.6Z" fill="#E8742C" />
        <path d="M1.6 16.2C1.4 14.6 2 13.4 3 12.8 3.6 14 3.9 15.3 3.8 16.4Z" fill="#FFF4EA" />
        <g className="lg b">
          <rect x="12.5" y="15" width="2.2" height="7" rx="1.1" fill="#B85A22" />
          <rect x="12.5" y="19" width="2.2" height="3" rx="1.1" fill="#3A2A22" />
        </g>
        <g className="lg a">
          <rect x="23" y="15" width="2.2" height="7" rx="1.1" fill="#B85A22" />
          <rect x="23" y="19" width="2.2" height="3" rx="1.1" fill="#3A2A22" />
        </g>
        <ellipse className="o" cx="17.5" cy="12.8" rx="8.8" ry="4.5" fill="#E8742C" />
        <ellipse cx="24" cy="14" rx="2.6" ry="2.6" fill="#FFF4EA" />
        <g className="lg a">
          <rect x="10.4" y="15.2" width="2.3" height="6.8" rx="1.15" fill="#E8742C" />
          <rect x="10.4" y="19" width="2.3" height="3" rx="1.15" fill="#3A2A22" />
        </g>
        <g className="lg b">
          <rect x="21" y="15.2" width="2.3" height="6.8" rx="1.15" fill="#E8742C" />
          <rect x="21" y="19" width="2.3" height="3" rx="1.15" fill="#3A2A22" />
        </g>
        <path className="o" d="M25.2 7.2 25.6 2.6 28.4 5.6ZM28.8 5.4 31.6 2.8 31.6 7.4Z" fill="#C45A1C" />
        <circle className="o" cx="28.4" cy="9.4" r="4" fill="#E8742C" />
        <path d="M30 7.8 35.2 10.4 30.4 12.6Z" fill="#E8742C" />
        <path d="M30.4 10.8 35.2 10.4 30.6 12.6Z" fill="#FFF4EA" />
        <circle cx="35" cy="10.4" r=".7" fill="#222" />
        <circle cx="30" cy="8.8" r=".7" fill="#222" />
      </g>
    ),
  },
  {
    id: 'bunny',
    gait: 0.2,
    cross: 5,
    kind: 'hop',
    body: (
      <g className="bd">
        <rect className="lg b" x="12.5" y="16" width="2.4" height="6" rx="1.2" fill="#B9AEA2" />
        <rect className="lg a" x="21.5" y="16" width="2" height="6" rx="1" fill="#B9AEA2" />
        <circle className="o" cx="9.2" cy="12.4" r="2.4" fill="#FFFFFF" />
        <ellipse className="o" cx="17" cy="14.2" rx="7.8" ry="5.4" fill="#D8CFC4" />
        <rect className="lg a" x="10.5" y="16.5" width="4" height="5.5" rx="2" fill="#D8CFC4" />
        <rect className="lg b" x="20" y="16.5" width="2.2" height="5.5" rx="1.1" fill="#D8CFC4" />
        <ellipse className="o" cx="23.6" cy="4.8" rx="1.5" ry="4.4" transform="rotate(-18 23.6 4.8)" fill="#D8CFC4" />
        <ellipse cx="23.6" cy="4.8" rx=".7" ry="3.2" transform="rotate(-18 23.6 4.8)" fill="#F2B6C0" />
        <ellipse className="o" cx="26.4" cy="4.6" rx="1.5" ry="4.4" transform="rotate(8 26.4 4.6)" fill="#D8CFC4" />
        <ellipse cx="26.4" cy="4.6" rx=".7" ry="3.2" transform="rotate(8 26.4 4.6)" fill="#F2B6C0" />
        <circle className="o" cx="25.6" cy="11.2" r="4.2" fill="#D8CFC4" />
        <circle cx="27.2" cy="10.4" r=".8" fill="#222" />
        <circle cx="29.6" cy="12" r=".6" fill="#E07A8A" />
      </g>
    ),
  },
  {
    id: 'dachshund',
    gait: 0.13,
    cross: 6,
    body: (
      <g className="bd">
        <path className="tl" d="M7 11.5C4.6 10 3.6 8 3.8 5.8" fill="none" stroke="#8B4A2B" strokeWidth="1.6" strokeLinecap="round" />
        <rect className="lg b" x="9.6" y="15.5" width="2.2" height="6.5" rx="1.1" fill="#6B3820" />
        <rect className="lg a" x="25" y="15.5" width="2.2" height="6.5" rx="1.1" fill="#6B3820" />
        <rect className="o" x="5.5" y="9.6" width="25" height="7" rx="3.5" fill="#8B4A2B" />
        <rect className="lg a" x="7.5" y="16" width="2.4" height="6" rx="1.2" fill="#8B4A2B" />
        <rect className="lg b" x="23" y="16" width="2.4" height="6" rx="1.2" fill="#8B4A2B" />
        <circle className="o" cx="31" cy="9.6" r="3.8" fill="#8B4A2B" />
        <ellipse className="o" cx="35" cy="11.2" rx="3" ry="1.7" fill="#8B4A2B" />
        <ellipse cx="29.4" cy="11.6" rx="1.6" ry="3" fill="#6B3820" />
        <circle cx="32" cy="8.6" r=".7" fill="#1E1E1E" />
        <circle cx="37.6" cy="10.8" r=".7" fill="#1E1E1E" />
      </g>
    ),
  },
  {
    id: 'penguin',
    gait: 0.3,
    cross: 10,
    kind: 'waddle',
    body: (
      <g className="bd">
        <ellipse cx="18" cy="21.4" rx="2.4" ry="1" fill="#F2A33A" />
        <ellipse cx="22.6" cy="21.4" rx="2.4" ry="1" fill="#F2A33A" />
        <ellipse className="o" cx="20" cy="12.6" rx="6.2" ry="8.6" fill="#2E3440" />
        <ellipse cx="21.6" cy="14" rx="4" ry="6.6" fill="#F7F7F2" />
        <path className="fl" d="M15 11c-2.4 2-2.8 5-2 7.4 1.4-1.4 2.4-3.6 2.6-6Z" fill="#232831" />
        <circle cx="22.4" cy="7.6" r="1.1" fill="#FFFFFF" />
        <circle cx="22.8" cy="7.6" r=".55" fill="#111" />
        <path d="M25.2 8.4 28.4 9.4 25.2 10.4Z" fill="#F2A33A" />
      </g>
    ),
  },
  {
    id: 'turtle',
    gait: 0.5,
    cross: 16,
    body: (
      <g className="bd">
        <path d="M7.4 16.4 4.6 17.6 7.6 18.2Z" fill="#7FAF5E" />
        <rect className="lg b" x="10.5" y="16.5" width="3" height="5.5" rx="1.5" fill="#6E9E50" />
        <rect className="lg a" x="21.5" y="16.5" width="3" height="5.5" rx="1.5" fill="#6E9E50" />
        <ellipse className="o" cx="29.6" cy="15" rx="3.8" ry="2.7" fill="#9BC27A" />
        <circle cx="31" cy="14.2" r=".6" fill="#222" />
        <path className="o" d="M7.5 17.2C7.5 10.4 12 7.8 16.6 7.8S25.8 10.4 25.8 17.2Z" fill="#4F8A3C" />
        <path d="M12 16.8 13.4 12.2 16.6 10.2 19.8 12.2 21.2 16.8M13.4 12.2H19.8" fill="none" stroke="#3C6E2D" strokeWidth=".8" />
        <rect x="6.8" y="16.4" width="19.8" height="1.9" rx=".95" fill="#3C6E2D" />
        <rect className="lg a" x="8.5" y="17" width="3" height="5" rx="1.5" fill="#9BC27A" />
        <rect className="lg b" x="19.5" y="17" width="3" height="5" rx="1.5" fill="#9BC27A" />
      </g>
    ),
  },
]

/** Подпись зверька для выбора в «Настройках» → «Чат». */
export function critterName(id: string): string {
  switch (id) {
    case 'cat':
      return t('Котик')
    case 'capybara':
      return t('Капибара')
    case 'mouse':
      return t('Мышка')
    case 'mole':
      return t('Крот')
    case 'hedgehog':
      return t('Ёжик')
    case 'fox':
      return t('Лиса')
    case 'bunny':
      return t('Зайчик')
    case 'dachshund':
      return t('Такса')
    case 'penguin':
      return t('Пингвин')
    case 'turtle':
      return t('Черепаха')
    default:
      return t('Все по очереди')
  }
}

/** Зерно зверька для текущего хода (чат + номер хода); вне чата — нет. */
export const CritterSeed = createContext<string | null>(null)

function critterOf(seed: string, pick?: string): CritterDef {
  // выбран один в «Настройках» → «Чат»; иначе по очереди — по зерну хода
  const chosen = pick && pick !== 'rotate' ? CRITTERS.find((c) => c.id === pick) : undefined
  if (chosen) return chosen
  let h = 0x811c9dc5
  for (let i = 0; i < seed.length; i++) h = Math.imul(h ^ seed.charCodeAt(i), 0x01000193)
  return CRITTERS[(h >>> 0) % CRITTERS.length]
}

/**
 * run — бежит по дорожке слева направо (строка «Агент работает…»); place — бежит на месте (заголовок «Размышляет…»);
 * idle — сидит (ждёт ответа пользователя).
 */
export function Critter({ mode, seed }: { mode: 'run' | 'place' | 'idle'; seed?: string }) {
  const ctx = useContext(CritterSeed)
  const [fallback] = useState(() => String(Math.random()))
  const pick = useApp((s) => s.settings?.chat.critter)
  const c = critterOf(seed ?? ctx ?? fallback, pick)
  const style = { '--gait': `${c.gait}s`, '--cross': `${c.cross}s` } as CSSProperties
  const svg = (
    <span className={`critter critter-${c.id}${c.kind ? ` ${c.kind}` : ''}${mode === 'idle' ? ' idle' : ''}${mode === 'place' ? ' small' : ''}`} style={style} aria-hidden>
      <svg viewBox="0 0 40 24">{c.body}</svg>
    </span>
  )
  if (mode === 'place') return svg
  return (
    <span className={`critter-track${mode === 'idle' ? ' idle' : ''}`} style={style} aria-hidden>
      <span className="critter-lane">{svg}</span>
    </span>
  )
}
