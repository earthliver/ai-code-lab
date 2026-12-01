import { useState } from 'react'
import { t } from '@efpat/shared/i18n'

/** Кнопка «Откатить к этому запросу…» у запроса в ленте чата и транскрипта; пока идёт предпросмотр — неактивна. */
export function RewindButton({ run }: { run: () => Promise<void> }) {
  const [busy, setBusy] = useState(false)
  return (
    <button
      className="icon-btn"
      disabled={busy}
      title={t('Откатить к этому запросу: файлы, по выбору — и переписку…')}
      aria-label={t('Откатить к этому запросу')}
      onClick={(e) => {
        e.stopPropagation()
        setBusy(true)
        void run().finally(() => setBusy(false))
      }}
    >
      <i className="codicon codicon-discard" />
    </button>
  )
}
