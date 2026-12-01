// Таймер кеша промпта подписки Claude — маленькая плашка в углу ленты чата (в шапке он вытеснял
// кнопки, место ему в области чата). Сколько осталось до сброса часового кеша; в подсказке — будет ли сжатие в простое
// (движок, engine/sessions/idleCompact.ts) и почему.
import { useEffect, useState } from 'react'
import { locale, t } from '@efpat/shared/i18n'
import { CACHE_TTL_MS, IDLE_FIRE_AT, cacheClock, cacheLeftMs } from '../../chat/cacheRule'
import { useApp } from '../../state/app'

const k = (n: number) => Math.round(n / 1000).toLocaleString(locale())

/** Часы как у таймера кеша в расширении Claude Code: круг и две стрелки, цветом текста. */
function ClockIcon() {
  return (
    <svg className="cache-clock" viewBox="0 0 20 20" width="14" height="14" aria-hidden="true">
      <circle cx="10" cy="10" r="7" fill="none" stroke="currentColor" strokeWidth="1.5" />
      <path d="M10 5.5V10l3.5 1.5" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  )
}

export function CacheTimer({ activeAt, running, tokens }: { activeAt: number | undefined; running: boolean; tokens: number | undefined }) {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!activeAt || running) return
    const id = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(id)
  }, [activeAt, running])
  const auto = useApp((s) => s.settings?.chat.autoCompact)
  // идёт ход — модель обращается к кешу всё время, таймер стоит полным
  const left = running ? CACHE_TTL_MS : cacheLeftMs(activeAt, now)
  if (left === null) return null
  const expired = left <= 0
  const toIdle = left - CACHE_TTL_MS * (1 - IDLE_FIRE_AT)
  const big = tokens !== undefined && auto !== undefined && tokens >= auto.minTokens
  const plan = !auto?.idle
    ? t('Сжатие в простое выключено — «Настройки» → «Чат».')
    : tokens === undefined
      ? t('Размер контекста ещё неизвестен.')
      : !big
        ? t('Сжатия в простое не будет: контекст {n} тыс. токенов, порог {min} тыс.', { n: k(tokens), min: k(auto.minTokens) })
        : toIdle > 0
          ? t('Через {clock} контекст ({n} тыс. токенов) сожмётся, пока кеш тёплый.', { clock: cacheClock(toIdle), n: k(tokens) })
          : t('Сжатие в простое уже должно было пройти; если его не было (компьютер спал), первое сообщение сначала сожмёт контекст.')
  const hint = [t('Кеш промпта подписки живёт час с последнего обращения к модели. После сброса следующее сообщение перепишет в кеш весь контекст.'), plan].join('\n')
  return (
    <span className={`cache-chip${expired ? ' expired' : left < 5 * 60_000 ? ' soon' : ''}`} title={hint} aria-label={hint}>
      <ClockIcon />
      {expired ? '0:00' : cacheClock(left)}
    </span>
  )
}
