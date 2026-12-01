import { t } from '@efpat/shared/i18n'
import { invoke } from '../ipc'
import { useApp } from '../state/app'
import { executeCommand } from '../commands/registry'
import { closeEditor, getEditorType, type PanelMeta } from '../editors/registry'
import { Section } from './Section'
import { FileTree } from './FileTree'
import { TimelineSection } from './TimelineSection'
import { useDockPanels } from './useDockPanels'

export function ExplorerView() {
  const workspace = useApp((s) => s.workspace)
  const recent = useApp((s) => s.recent)
  const { panels, active } = useDockPanels()
  const folders = workspace?.folders ?? []

  return (
    <div className="view">
      <Section id="explorer.open" title={t('Открытые редакторы')}>
        {panels.length === 0 ? (
          <div className="muted small pad">{t('Нет открытых вкладок')}</div>
        ) : (
          <ul className="list">
            {panels.map((p) => {
              const meta = p.params as PanelMeta
              const def = getEditorType(meta.__type)
              return (
                <li key={p.id} className={`list-row${p.id === active ? ' active' : ''}`} onClick={() => p.api.setActive()}>
                  <i className={`codicon codicon-${def?.icon(meta) ?? 'file'}`} style={{ color: def?.iconColor?.(meta) }} />
                  <span className={`ellipsis${meta.__preview ? ' italic' : ''}`}>{p.title}</span>
                  <button
                    className="icon-btn row-action"
                    title={t('Закрыть')}
                    onClick={(e) => {
                      e.stopPropagation()
                      void closeEditor(p)
                    }}
                  >
                    <i className="codicon codicon-close" />
                  </button>
                </li>
              )
            })}
          </ul>
        )}
      </Section>
      <Section
        id="explorer.folders"
        grow
        title={workspace?.folders.length ? workspace.name : t('Папка не открыта')}
        actions={
          <>
            <button className="icon-btn" title={t('Новый файл')} onClick={() => void executeCommand('explorer.newFile')}>
              <i className="codicon codicon-new-file" />
            </button>
            <button className="icon-btn" title={t('Новая папка')} onClick={() => void executeCommand('explorer.newFolder')}>
              <i className="codicon codicon-new-folder" />
            </button>
            <button className="icon-btn" title={t('Обновить')} onClick={() => void executeCommand('explorer.refresh')}>
              <i className="codicon codicon-refresh" />
            </button>
            <button className="icon-btn" title={t('Свернуть все папки')} onClick={() => void executeCommand('explorer.collapseAll')}>
              <i className="codicon codicon-collapse-all" />
            </button>
            <button className="icon-btn" title={t('Добавить папку в рабочую область')} onClick={() => void executeCommand('workspace.addFolder')}>
              <i className="codicon codicon-root-folder" />
            </button>
          </>
        }
      >
        {folders.length === 0 ? (
          <div className="empty-explorer">
            <p className="muted">{t('Откройте папку проекта, чтобы видеть файлы и запускать агентов в ней.')}</p>
            <button className="btn primary" onClick={() => void executeCommand('workspace.openFolder')}>
              {t('Открыть папку')}
            </button>
            {recent.length > 0 && (
              <>
                <p className="muted small" style={{ marginTop: 16 }}>
                  {t('Недавние:')}
                </p>
                <ul className="list">
                  {recent.slice(0, 8).map((w) => (
                    <li key={w.id} className="list-row" title={w.folders.join('\n')} onClick={() => void invoke('workspace.open', { folders: w.folders })}>
                      <i className="codicon codicon-root-folder" />
                      <span className="ellipsis">{w.name}</span>
                    </li>
                  ))}
                </ul>
              </>
            )}
          </div>
        ) : (
          <FileTree roots={folders} showRoots={folders.length > 1} />
        )}
      </Section>
      <TimelineSection />
    </div>
  )
}
