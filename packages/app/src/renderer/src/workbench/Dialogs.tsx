import { useEffect, useState } from 'react'
import { create } from 'zustand'
import { t } from '@efpat/shared/i18n'
import { useNotify } from '../state/notify'
import { isModKey } from '../commands/keybindings'

export interface DialogButton {
  id: string
  label: string
  primary?: boolean
}

interface DialogRequest {
  title: string
  message: string
  detail?: string
  /** detail — код: моноширинным шрифтом, пробелы и отступы как есть (команда перед запуском) */
  detailCode?: boolean
  buttons: DialogButton[]
  cancelId: string
  /** поле ввода: начальное значение (диалог askText); multiline — несколько строк, Ctrl+Enter — OK */
  input?: { value: string; placeholder?: string; multiline?: boolean }
  resolve: (r: { id: string; text: string }) => void
}

interface DialogState {
  current: DialogRequest | null
  queue: DialogRequest[]
  ask: (r: Omit<DialogRequest, 'resolve'>) => Promise<{ id: string; text: string }>
  close: (id: string, text?: string) => void
}

export const useDialogs = create<DialogState>((set, get) => ({
  current: null,
  queue: [],
  ask: (r) =>
    new Promise<{ id: string; text: string }>((resolve) => {
      const req = { ...r, resolve }
      if (get().current) set((s) => ({ queue: [...s.queue, req] }))
      else set({ current: req })
    }),
  close: (id, text) => {
    const cur = get().current
    if (!cur) return
    cur.resolve({ id, text: text ?? '' })
    const [next, ...rest] = get().queue
    set({ current: next ?? null, queue: rest })
  },
}))

export function confirm(title: string, message: string, buttons: DialogButton[], cancelId = 'cancel', detail?: string, opts: { detailCode?: boolean } = {}): Promise<string> {
  return useDialogs
    .getState()
    .ask({ title, message, buttons, cancelId, detail, detailCode: opts.detailCode })
    .then((r) => r.id)
}

/** Ввод строки (переименовать, теги) или текста (multiline). null — отмена. */
export async function askText(title: string, message: string, value = '', placeholder?: string, opts: { multiline?: boolean } = {}): Promise<string | null> {
  const r = await useDialogs.getState().ask({
    title,
    message,
    buttons: [
      { id: 'ok', label: 'OK', primary: true },
      { id: 'cancel', label: t('Отмена') },
    ],
    cancelId: 'cancel',
    input: { value, placeholder, multiline: opts.multiline },
  })
  return r.id === 'ok' ? r.text : null
}

export function DialogHost() {
  const cur = useDialogs((s) => s.current)
  const close = useDialogs((s) => s.close)
  const [text, setText] = useState('')
  useEffect(() => setText(cur?.input?.value ?? ''), [cur])
  useEffect(() => {
    if (!cur) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation()
        close(cur.cancelId)
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [cur, close])
  if (!cur) return null
  return (
    <div className="dialog-backdrop">
      <div className="dialog" role="dialog" aria-modal="true">
        <div className="dialog-title">{cur.title}</div>
        <div className="dialog-message">{cur.message}</div>
        {cur.detail &&
          (cur.detailCode ? (
            <pre className="dialog-detail code" tabIndex={0}>
              {cur.detail}
            </pre>
          ) : (
            <div className="dialog-detail muted small">{cur.detail}</div>
          ))}
        {cur.input &&
          (cur.input.multiline ? (
            <textarea
              className="input dialog-input"
              rows={6}
              autoFocus
              value={text}
              placeholder={cur.input.placeholder}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && isModKey(e) && close('ok', text)}
            />
          ) : (
            <input
              className="input dialog-input"
              autoFocus
              value={text}
              placeholder={cur.input.placeholder}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && close('ok', text)}
            />
          ))}
        <div className="dialog-buttons">
          {cur.buttons.map((b) => (
            <button key={b.id} className={`btn${b.primary ? ' primary' : ''}`} autoFocus={b.primary && !cur.input} onClick={() => close(b.id, text)}>
              {b.label}
            </button>
          ))}
        </div>
      </div>
    </div>
  )
}

export function Toasts() {
  const toasts = useNotify((s) => s.toasts)
  const dismiss = useNotify((s) => s.dismiss)
  if (!toasts.length) return null
  const icon = { info: 'info', warning: 'warning', error: 'error' } as const
  return (
    <div className="toasts">
      {toasts.map((toast) => (
        <div key={toast.id} className={`toast ${toast.level}`}>
          <i className={`codicon codicon-${icon[toast.level]}`} />
          <div className="toast-text">{toast.text}</div>
          <div className="toast-actions">
            {toast.actions?.map((a) => (
              <button
                key={a.label}
                className="btn small"
                onClick={() => {
                  dismiss(toast.id)
                  a.run()
                }}
              >
                {a.label}
              </button>
            ))}
            <button className="icon-btn" title={t('Закрыть')} onClick={() => dismiss(toast.id)}>
              <i className="codicon codicon-close" />
            </button>
          </div>
        </div>
      ))}
    </div>
  )
}
