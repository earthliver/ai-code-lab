// Вкладка «Кнопки поля ввода» (просьба пользователя 16.11.2026): до 4 кнопок у поля ввода чата вместо постоянных Handoff и
// Compact. У кнопки — название, значок из 100, действие (скил или команда Claude Code, текст запроса, команда приложения)
// и нажатие: сразу или через окно, как было у Handoff и Compact. Правки копятся в черновике, «Сохранить» пишет настройки.
import { useMemo, useState, useSyncExternalStore } from 'react'
import { t } from '@efpat/shared/i18n'
import { QUICK_BUTTONS_MAX, type QuickButton } from '@efpat/shared/quickButtons'
import { openEditor, type EditorProps } from '../editors/registry'
import { allCommands, commandLabel, onCommandsChanged, registerCommands } from '../commands/registry'
import { useApp } from '../state/app'
import { notify } from '../state/notify'
import { useSkills } from '../skills/store'
import { confirm } from '../workbench/Dialogs'
import { defaultButtons, effectiveButtons, newButtonId, QUICK_ICONS } from './quickButtons'
import { QuickIcon } from './QuickIcon'

/** Встроенные команды Claude Code, которые есть смысл повесить на кнопку (скилы подставляются из каталога). */
const BUILTIN_COMMANDS = ['compact', 'review', 'security-review', 'init', 'context', 'cost']

export function openQuickButtonsEditor(): void {
  openEditor('quick-buttons', {})
}

export function registerQuickButtonsCommand(): () => void {
  return registerCommands([
    { id: 'chat.quickButtons', title: t('Кнопки поля ввода: настроить…'), category: t('Чат'), icon: 'settings-gear', run: openQuickButtonsEditor },
  ])
}

/** Кнопка как её сохранять: без полей чужого действия и пустых подписей окна. */
function normalized(b: QuickButton): QuickButton {
  const out: QuickButton = { id: b.id, label: b.label.trim(), icon: b.icon, action: b.action, mode: b.mode }
  if (b.action === 'command') {
    out.command = (b.command ?? '').trim().replace(/^\//, '')
    if (b.text?.trim()) out.text = b.text.trim()
  }
  if (b.action === 'prompt') out.text = (b.text ?? '').trim()
  if (b.action === 'app') out.appCommand = b.appCommand
  if (b.mode === 'ask') {
    if (b.askTitle?.trim()) out.askTitle = b.askTitle.trim()
    if (b.askMessage?.trim()) out.askMessage = b.askMessage.trim()
  }
  return out
}

/** Что не так с кнопкой — понятными словами (схема отвечает общо). */
function problemOf(b: QuickButton): string | null {
  if (!b.label.trim()) return t('Нужно название')
  if (b.action === 'command' && !/^\/?[\w:.-]{1,80}$/.test((b.command ?? '').trim())) return t('Нужна команда или скил — одно слово без пробелов, например handoff')
  if (b.action === 'prompt' && !b.text?.trim()) return t('Нужен текст запроса')
  if (b.action === 'app' && !b.appCommand) return t('Выберите действие приложения')
  return null
}

const same = (a: QuickButton[], b: QuickButton[]) => JSON.stringify(a.map(normalized)) === JSON.stringify(b.map(normalized))

export function QuickButtonsEditor(_props: EditorProps<object>) {
  const stored = useApp((s) => s.settings?.quickButtons.items)
  const saved = useMemo(() => effectiveButtons(stored), [stored])
  const [draft, setDraft] = useState<QuickButton[] | null>(null)
  const list = draft ?? saved
  const dirty = !!draft && !same(draft, saved)
  const [iconsOf, setIconsOf] = useState<string | null>(null)
  const skills = useSkills((s) => s.snap?.skills)
  const commandOptions = useMemo(
    () => [...new Set([...BUILTIN_COMMANDS, ...(skills ?? []).filter((k) => !k.modelOnly).map((k) => k.name)])].sort(),
    [skills],
  )
  const cmdVersion = useSyncExternalStore(onCommandsChanged, () => allCommands().length)
  const appCommands = useMemo(
    () =>
      allCommands()
        .filter((c) => c.id !== 'chat.quickButtons')
        .map((c) => ({ id: c.id, label: commandLabel(c) }))
        .sort((a, b) => a.label.localeCompare(b.label)),
    [cmdVersion],
  )

  const edit = (next: QuickButton[]) => setDraft(next)
  const patch = (i: number, p: Partial<QuickButton>) => edit(list.map((b, j) => (j === i ? { ...b, ...p } : b)))
  const move = (i: number, d: -1 | 1) => {
    const next = [...list]
    const [x] = next.splice(i, 1)
    next.splice(i + d, 0, x!)
    edit(next)
  }
  const add = () =>
    edit([...list, { id: newButtonId(list), label: t('Кнопка'), icon: 'sparkle', action: 'prompt', text: '', mode: 'instant' }])

  const save = async () => {
    const bad = list.map(problemOf).findIndex(Boolean)
    if (bad >= 0) return notify('warning', t('Кнопка {n}: {problem}', { n: bad + 1, problem: problemOf(list[bad]!)! }))
    await useApp.getState().updateSettings({ quickButtons: { items: list.map(normalized) } })
    setDraft(null)
    notify('info', t('Кнопки поля ввода сохранены'))
  }
  const restore = async () => {
    const r = await confirm(t('Кнопки поля ввода'), t('Вернуть кнопки по умолчанию — Handoff и Compact? Свои кнопки удалятся.'), [
      { id: 'restore', label: t('Восстановить'), primary: true },
      { id: 'cancel', label: t('Отмена') },
    ])
    if (r !== 'restore') return
    await useApp.getState().updateSettings({ quickButtons: { items: null } })
    setDraft(null)
  }

  return (
    <div className="quick-buttons-editor scroll-y">
      <div className="qb-inner">
        <div className="pe-head">
          <h1>{t('Кнопки поля ввода')}</h1>
          <div className="pe-toolbar">
            <button className="btn primary small" disabled={!dirty} onClick={() => void save()}>
              {t('Сохранить')}
            </button>
            <button className="btn small" disabled={!dirty} onClick={() => setDraft(null)}>
              {t('Отменить правку')}
            </button>
            <button className="btn small" onClick={() => void restore()}>
              <i className="codicon codicon-discard" /> {t('Восстановить по умолчанию')}
            </button>
          </div>
        </div>
        <p className="muted small">
          {t('До 4 кнопок рядом с полем ввода чата. Скил или команда Claude Code работают у агента Claude Code; текст запроса и действие приложения — в любом чате. «Через окно» — перед отправкой откроется окно, как у Handoff и Compact. Значок «пирог» показывает заполненность контекста.')}
        </p>

        <div className="qb-preview-row">
          <span className="muted small">{t('Так будет в поле ввода:')}</span>
          {list.map((b) => (
            <span key={b.id} className="chip-btn composer-quick qb-chip">
              <QuickIcon icon={b.icon} pct={35} known /> {b.label || '…'}
            </span>
          ))}
          {!list.length && <span className="muted small">{t('кнопок нет')}</span>}
        </div>

        {list.map((b, i) => {
          const problem = problemOf(b)
          return (
            <div key={b.id} className="qb-card" data-button={b.id}>
              <div className="qb-head">
                <strong>{t('Кнопка {n}', { n: i + 1 })}</strong>
                <span className="pe-spacer" />
                <button className="icon-btn" title={t('Выше')} disabled={i === 0} onClick={() => move(i, -1)}>
                  <i className="codicon codicon-arrow-up" />
                </button>
                <button className="icon-btn" title={t('Ниже')} disabled={i === list.length - 1} onClick={() => move(i, 1)}>
                  <i className="codicon codicon-arrow-down" />
                </button>
                <button className="icon-btn" title={t('Удалить')} onClick={() => edit(list.filter((_, j) => j !== i))}>
                  <i className="codicon codicon-trash" />
                </button>
              </div>
              <div className="qb-grid">
                <label className="pe-field">
                  <span>{t('Название')}</span>
                  <input className="input qb-label" maxLength={24} value={b.label} onChange={(e) => patch(i, { label: e.target.value })} />
                </label>
                <label className="pe-field">
                  <span>{t('Значок')}</span>
                  <button className="btn small qb-icon-pick" onClick={() => setIconsOf(iconsOf === b.id ? null : b.id)}>
                    <QuickIcon icon={b.icon} pct={35} known /> {b.icon} <i className={`codicon codicon-chevron-${iconsOf === b.id ? 'up' : 'down'}`} />
                  </button>
                </label>
              </div>
              {iconsOf === b.id && (
                <div className="qb-icons" role="listbox" aria-label={t('Значок')}>
                  {QUICK_ICONS.map((ic) => (
                    <button
                      key={ic}
                      className={`qb-icon${ic === b.icon ? ' active' : ''}`}
                      title={ic === 'hand' ? t('ладонь (Handoff)') : ic === 'pie' ? t('пирог — заполненность контекста (Compact)') : ic}
                      aria-selected={ic === b.icon}
                      data-icon={ic}
                      onClick={() => {
                        patch(i, { icon: ic })
                        setIconsOf(null)
                      }}
                    >
                      <QuickIcon icon={ic} pct={35} known />
                    </button>
                  ))}
                </div>
              )}

              <div className="qb-row">
                <span>{t('Действие')}</span>
                {(
                  [
                    ['command', t('Скил или команда')],
                    ['prompt', t('Текст запроса')],
                    ['app', t('Действие приложения')],
                  ] as const
                ).map(([v, l]) => (
                  <label key={v} className="toolbar-check">
                    <input type="radio" name={`qb-action-${b.id}`} checked={b.action === v} onChange={() => patch(i, { action: v })} /> {l}
                  </label>
                ))}
              </div>
              {b.action === 'command' && (
                <div className="qb-grid">
                  <label className="pe-field">
                    <span>{t('Скил или команда Claude Code')}</span>
                    <input
                      className="input qb-command"
                      list="qb-commands"
                      maxLength={81}
                      value={b.command ?? ''}
                      placeholder="handoff"
                      onChange={(e) => patch(i, { command: e.target.value })}
                    />
                  </label>
                  <label className="pe-field">
                    <span>{t('Постоянное дополнение (необязательно)')}</span>
                    <input className="input" maxLength={4000} value={b.text ?? ''} placeholder={t('например: только по безопасности')} onChange={(e) => patch(i, { text: e.target.value })} />
                  </label>
                </div>
              )}
              {b.action === 'prompt' && (
                <label className="pe-field">
                  <span>{t('Текст запроса')}</span>
                  <textarea
                    className="input qb-text"
                    rows={4}
                    maxLength={4000}
                    value={b.text ?? ''}
                    placeholder={t('Например: «Продолжай с того места, где остановился»')}
                    onChange={(e) => patch(i, { text: e.target.value })}
                  />
                </label>
              )}
              {b.action === 'app' && (
                <label className="pe-field">
                  <span>{t('Действие приложения')}</span>
                  <select className="select qb-app" value={b.appCommand ?? ''} onChange={(e) => patch(i, { appCommand: e.target.value || undefined })}>
                    <option value="">{t('— выберите —')}</option>
                    {appCommands.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.label}
                      </option>
                    ))}
                  </select>
                </label>
              )}

              <div className="qb-row">
                <span>{t('Нажатие')}</span>
                <label className="toolbar-check">
                  <input type="radio" name={`qb-mode-${b.id}`} checked={b.mode === 'instant'} onChange={() => patch(i, { mode: 'instant' })} /> {t('Сразу')}
                </label>
                <label className="toolbar-check">
                  <input type="radio" name={`qb-mode-${b.id}`} checked={b.mode === 'ask'} onChange={() => patch(i, { mode: 'ask' })} /> {t('Через окно')}
                </label>
                <span className="muted small">
                  {b.mode === 'ask'
                    ? b.action === 'command'
                      ? t('окно с полем: что добавить к команде')
                      : b.action === 'prompt'
                        ? t('окно с текстом запроса — его можно поправить')
                        : t('вопрос «выполнить?»')
                    : t('без вопросов')}
                </span>
              </div>
              {b.mode === 'ask' && (
                <div className="qb-grid">
                  <label className="pe-field">
                    <span>{t('Заголовок окна')}</span>
                    <input className="input" maxLength={120} value={b.askTitle ?? ''} placeholder={b.label} onChange={(e) => patch(i, { askTitle: e.target.value })} />
                  </label>
                  <label className="pe-field">
                    <span>{t('Вопрос в окне')}</span>
                    <input className="input" maxLength={400} value={b.askMessage ?? ''} placeholder={t('по умолчанию')} onChange={(e) => patch(i, { askMessage: e.target.value })} />
                  </label>
                </div>
              )}
              {problem && (
                <div className="qb-problem small">
                  <i className="codicon codicon-warning" /> {problem}
                </div>
              )}
            </div>
          )
        })}

        <button className="btn small qb-add" disabled={list.length >= QUICK_BUTTONS_MAX} onClick={add}>
          <i className="codicon codicon-add" /> {t('Добавить кнопку')}
        </button>
        {list.length >= QUICK_BUTTONS_MAX && <span className="muted small"> {t('не больше {n}', { n: QUICK_BUTTONS_MAX })}</span>}
        <datalist id="qb-commands">
          {commandOptions.map((c) => (
            <option key={c} value={c} />
          ))}
        </datalist>
        <p className="muted small qb-defaults">
          {t('По умолчанию: {list}.', { list: defaultButtons().map((d) => d.label).join(', ') })}
        </p>
      </div>
    </div>
  )
}
