// Разделы вкладки «Настройки» сворачиваются (просьба пользователя 12.11.2026), при запуске все свёрнуты. Что раскрыто —
// здесь, а не в компоненте: вкладка в фоне размонтируется, а переход «к разделу» (openSettings) приходит снаружи.
import type { FunctionComponent } from 'react'
import { create } from 'zustand'
import { openEditor } from '../registry'
import { moduleOn, type ModuleId } from '../../modules/registry'
import { CORE_TITLES, SETTINGS_GROUPS } from './settingsGroups'

/** Разделы ядра — в порядке на вкладке. */
export const CORE_SECTIONS = ['appearance', 'editor', 'terminal', 'files', 'chat', 'agentPanel', 'skills', 'modules', 'network', 'vpn'] as const
export type SettingsSection = string

/** Раздел настроек, который приносит модуль: встаёт сразу за разделом ядра `after`. */
export interface SettingsSectionDef {
  id: string
  after: (typeof CORE_SECTIONS)[number]
  title: () => string
  /** выключен модуль — раздела нет */
  module?: ModuleId
  Component: FunctionComponent
}

const contributed: SettingsSectionDef[] = []

export function registerSettingsSection(def: SettingsSectionDef): void {
  const i = contributed.findIndex((d) => d.id === def.id)
  if (i >= 0) contributed[i] = def
  else contributed.push(def)
}

/** Разделы модулей за разделом ядра `after` (только включённых модулей). */
export function sectionsAfter(after: string): SettingsSectionDef[] {
  return contributed.filter((d) => d.after === after && (!d.module || moduleOn(d.module)))
}

/** Все видимые разделы — для «Развернуть все». */
export function allSections(): string[] {
  return CORE_SECTIONS.flatMap((id) => [id, ...sectionsAfter(id).map((d) => d.id)])
}

// у каждого раздела ядра есть заголовок для навигации: новый раздел без строки в CORE_TITLES — ошибка типов
CORE_TITLES satisfies Record<(typeof CORE_SECTIONS)[number], () => string>

export interface NavGroup {
  id: string
  title: string
  sections: { id: string; title: string }[]
}

/** Группы и их разделы, как они идут на вкладке (разделы выключенных модулей не входят), — для навигации справа. */
export function navModel(): NavGroup[] {
  return SETTINGS_GROUPS.map((g) => ({
    id: g.id,
    title: g.title(),
    sections: g.sections.flatMap((id) => [{ id, title: CORE_TITLES[id]() }, ...sectionsAfter(id).map((d) => ({ id: d.id, title: d.title() }))]),
  }))
}

interface SectionsState {
  open: SettingsSection[]
  /** раздел или группа (`group-<id>`), к которым прокрутить после открытия вкладки */
  focus: SettingsSection | null
  /** запрос поиска по настройкам; здесь, а не в компоненте, по той же причине, что и раскрытые разделы */
  query: string
}

export const useSettingsSections = create<SectionsState>(() => ({ open: [], focus: null, query: '' }))

export function setSettingsQuery(query: string): void {
  useSettingsSections.setState({ query })
}

/** Перейти к разделу или группе из навигации: поиск сбрасывается, раздел раскрывается, вкладка прокручивается к нему. */
export function goToSection(id: SettingsSection, open = true): void {
  useSettingsSections.setState((s) => ({ query: '', open: !open || s.open.includes(id) ? s.open : [...s.open, id], focus: id }))
}

export function toggleSection(id: SettingsSection): void {
  useSettingsSections.setState((s) => ({ open: s.open.includes(id) ? s.open.filter((x) => x !== id) : [...s.open, id] }))
}

export function setAllSections(open: boolean): void {
  useSettingsSections.setState({ open: open ? allSections() : [] })
}

/** Вкладка «Настройки»; с разделом — раскрыть его и прокрутить к нему (поиск при этом сбрасывается: он спрятал бы раздел). */
export function openSettings(section?: SettingsSection): void {
  if (section) goToSection(section)
  openEditor('settings', {})
}

/** Высота липкой шапки «Настроек» (заголовок и поиск): под неё прокручивают переход к разделу и подсветка навигации. */
// прилипшая шапка уводит свои верхние 24px за край (top: -24px в workbench.css) — видна высота без них
export const headHeight = (box: HTMLElement | null) => Math.max(0, (box?.querySelector('.settings-head')?.getBoundingClientRect().height ?? 24) - 24)
