import type { AppSettings } from '@efpat/shared'
import { t } from '@efpat/shared/i18n'
import { BAR_STYLES, PRESET_ORDER, renderStatusText, STATUS_PRESETS, type StatusInput, type StatusPreset } from '@efpat/shared/statusFormat'
import { useApp } from '../../state/app'
import { LazyInput, Row } from '../../editors/types/settingsParts'

const PRESET_TITLE: Record<StatusPreset, string> = {
  minimal: t('Минимум — ◔ 34%'),
  compact: t('Кратко — модель и процент'),
  bar: t('Шкала — модель, усилие, шкала'),
  full: t('Подробно — токены и остаток'),
  custom: t('Свой шаблон'),
}

const SAMPLE: StatusInput = { model: 'claude-opus-5-5', effort: 'high', usedTokens: 342_000, windowTokens: 1_000_000 }

/** Раздел «Настроек» модуля «Строка лимитов»: вид строки контекста основного входа Claude и пороги подсветки. */
export function StatusLineSettings() {
  const s = useApp((st) => st.settings)
  const update = useApp((st) => st.updateSettings)
  if (!s) return null
  const num = (v: string, fallback: number) => (Number.isFinite(Number(v)) ? Number(v) : fallback)
  return (
    <>
      <Row label={t('Вид строки контекста')} hint={t('Образец: {sample}', { sample: renderStatusText(SAMPLE, s.statusBar).replace(/\$\(([\w-]+)\)/g, '') })}>
        <select
          className="select"
          value={s.statusBar.preset}
          onChange={(e) => void update({ statusBar: { preset: e.target.value as AppSettings['statusBar']['preset'] } })}
        >
          {PRESET_ORDER.map((p) => (
            <option key={p} value={p}>
              {PRESET_TITLE[p]}
            </option>
          ))}
        </select>
      </Row>
      {s.statusBar.preset === 'custom' && (
        <Row
          label={t('Свой шаблон')}
          hint={t('{model} {effort} {pct} {used} {total} {left} {bar} {dot} {icon} {5hPct} {5hReset} {5hIn} {7dPct} {7dReset} {7dIn} {title}; [ … ] исчезает, если переменная внутри пустая')}
        >
          <LazyInput value={s.statusBar.format} placeholder={STATUS_PRESETS.bar} onCommit={(v) => void update({ statusBar: { format: v } })} />
        </Row>
      )}
      <Row label={t('Шкала')}>
        <select
          className="select"
          value={s.statusBar.barStyle}
          onChange={(e) => void update({ statusBar: { barStyle: e.target.value as AppSettings['statusBar']['barStyle'] } })}
        >
          {Object.entries(BAR_STYLES).map(([k, [a, b]]) => (
            <option key={k} value={k}>
              {a.repeat(3) + b.repeat(2)}
            </option>
          ))}
        </select>{' '}
        <LazyInput width={60} value={String(s.statusBar.barWidth)} onCommit={(v) => void update({ statusBar: { barWidth: Math.max(1, Math.min(40, num(v, 8))) } })} />
      </Row>
      <Row label={t('Пороги подсветки, %')} hint={t('Жёлтая и красная подсветка контекста и лимитов')}>
        <LazyInput width={60} value={String(s.statusBar.warnPercent)} onCommit={(v) => void update({ statusBar: { warnPercent: num(v, 70) } })} />{' '}
        <LazyInput width={60} value={String(s.statusBar.errorPercent)} onCommit={(v) => void update({ statusBar: { errorPercent: num(v, 90) } })} />
      </Row>
    </>
  )
}
