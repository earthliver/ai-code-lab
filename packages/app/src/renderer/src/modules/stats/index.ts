// Модуль «Статистика»: вкладка с графиками по истории сессий (стоимость — оценка по тарифам API, токены, запросы,
// инструменты, часы активности). Данные считает утилита истории (stats.query) в своём потоке.
import { t } from '@efpat/shared/i18n'
import type { ProviderKind } from '@efpat/shared/agent'
import { defineModule } from '../registry'
import { registerCommands } from '../../commands/registry'
import { openEditor, registerEditorType } from '../../editors/registry'
import { StatsEditor, type StatsParams } from './StatsEditor'
import { sourceOfProvider, useStatsView } from './data'
import './stats.css'

/**
 * Открыть статистику; со строки лимитов вкладки провайдера — с отбором по нему (с вкладки Claude — без отбора). Отбор
 * источников заменяется, а не копится: иначе щелчок с вкладки Grok оставлял «Grok», и с вкладки Claude его не было видно.
 */
function openStats(args?: { provider?: ProviderKind }): void {
  if (args?.provider) useStatsView.getState().set({ filters: { ...useStatsView.getState().filters, sources: sourceOfProvider(args.provider) } })
  openEditor('stats', {})
}

defineModule({
  id: 'stats',
  title: () => t('Статистика'),
  description: () =>
    t('Вкладка с графиками: стоимость по тарифам API, токены, запросы и сессии по дням, неделям и месяцам; разрезы по моделям, источникам, проектам и аккаунтам, инструменты, часы активности и самые дорогие сессии. Открывается щелчком по строке лимитов внизу.'),
  icon: 'graph',
  activate: () =>
    registerCommands([{ id: 'stats.open', title: t('Статистика'), category: t('Вид'), icon: 'graph', run: (args?: unknown) => openStats(args as { provider?: ProviderKind } | undefined) }]),
})

registerEditorType<StatsParams>({
  id: 'stats',
  component: StatsEditor,
  resourceKey: () => 'stats',
  title: () => t('Статистика'),
  icon: () => 'graph',
  module: 'stats',
})
