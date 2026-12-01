import { useMemo, useState } from 'react'
import type { ForgeFileDiff } from '@efpat/shared/forge'
import { t, tp } from '@efpat/shared/i18n'
import { parseUnifiedPatch } from '@efpat/shared/unifiedPatch'
import { fromStructuredPatch, diffStats, type DiffLine } from '../chat/diff'
import { openEditor } from '../editors/registry'
import type { DiffParams } from '../editors/file/DiffEditor'
import { fileIcon } from '../files/fileKinds'
import { DiffView } from '../views/DiffLines'

const LETTER: Record<ForgeFileDiff['status'], string> = { added: 'A', deleted: 'D', renamed: 'R', modified: 'M' }

function FileRow({ f, side, onComment }: { f: ForgeFileDiff; side?: { conn: string; project: string; base: string; head: string; label: string }; onComment?: (f: ForgeFileDiff, l: DiffLine) => void }) {
  const [open, setOpen] = useState(false)
  const lines = useMemo(() => (open && f.patch ? fromStructuredPatch(parseUnifiedPatch(f.patch)) : []), [open, f.patch])
  const stats = useMemo(() => (f.additions !== undefined ? { added: f.additions, removed: f.deletions ?? 0 } : f.patch ? diffStats(fromStructuredPatch(parseUnifiedPatch(f.patch))) : null), [f])
  const path = f.status === 'deleted' ? f.oldPath : f.newPath
  const name = path.split('/').pop() ?? path
  const dir = path.slice(0, path.length - name.length).replace(/\/$/, '')
  const icon = fileIcon(path)
  return (
    <li className="forge-file">
      <div className="list-row forge-file-head" onClick={() => setOpen((o) => !o)} title={f.status === 'renamed' ? `${f.oldPath} → ${f.newPath}` : path}>
        <i className={`codicon codicon-chevron-${open ? 'down' : 'right'}`} />
        <i className={`codicon codicon-${icon.icon}`} style={icon.color ? { color: icon.color } : undefined} />
        <span className="ellipsis">
          {name} {dir && <span className="muted small">{dir}</span>}
        </span>
        <span className="spacer" />
        {stats && (
          <span className="small forge-stats">
            <span className="diff-add-n">+{stats.added}</span> <span className="diff-del-n">−{stats.removed}</span>
          </span>
        )}
        {side && !f.binary && (
          <button
            className="icon-btn row-action"
            title={t('Сравнить рядом')}
            onClick={(e) => {
              e.stopPropagation()
              openEditor(
                'diff',
                {
                  kind: 'forge',
                  conn: side.conn,
                  project: side.project,
                  path: f.status === 'deleted' ? f.oldPath : f.newPath,
                  ...(f.status === 'renamed' ? { oldPath: f.oldPath } : {}),
                  base: side.base,
                  head: side.head,
                  title: `${name} (${side.label})`,
                } satisfies DiffParams,
                { preview: true },
              )
            }}
          >
            <i className="codicon codicon-split-horizontal" />
          </button>
        )}
        <span className={`git-letter ${f.status === 'deleted' ? 'deleted' : f.status === 'added' ? 'added' : f.status === 'renamed' ? 'renamed' : 'modified'}`}>{LETTER[f.status]}</span>
      </div>
      {open &&
        (f.binary ? (
          <div className="muted small pad">{t('Двоичный файл')}</div>
        ) : f.tooLarge || !f.patch ? (
          <div className="muted small pad">{t('Изменения слишком большие для показа — откройте «Сравнить рядом» или страницу на сервере')}</div>
        ) : (
          <DiffView lines={lines} max={1500} onComment={onComment ? (l) => onComment(f, l) : undefined} />
        ))}
    </li>
  )
}

/**
 * Файлы с изменениями: раскрыть патч или «Сравнить рядом» (side — база и вершина для вкладки сравнения); onComment —
 * комментарий к строке (только у открытого запроса на слияние с правом записи).
 */
export function FileDiffs({
  files,
  truncated,
  side,
  onComment,
}: {
  files: ForgeFileDiff[]
  truncated?: boolean
  side?: { conn: string; project: string; base: string; head: string; label: string }
  onComment?: (f: ForgeFileDiff, l: DiffLine) => void
}) {
  if (!files.length) return <div className="muted pad">{t('Файлов нет')}</div>
  return (
    <>
      <div className="muted small">{tp(files.length, '{n} файл|{n} файла|{n} файлов')}</div>
      <ul className="forge-files">
        {files.map((f, i) => (
          <FileRow key={`${f.oldPath}|${f.newPath}|${i}`} f={f} side={side} onComment={onComment} />
        ))}
      </ul>
      {truncated && <div className="muted small pad">{t('Показаны не все файлы — остальные на странице сервера')}</div>}
    </>
  )
}
