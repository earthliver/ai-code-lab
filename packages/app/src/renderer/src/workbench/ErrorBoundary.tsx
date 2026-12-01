import { Component, type ReactNode } from 'react'
import { t } from '@efpat/shared/i18n'

/**
 * Ошибка рендера в одной панели или вкладке не должна гасить всё окно: без границы React
 * размонтирует дерево целиком и остаётся пустой экран.
 */
export class ErrorBoundary extends Component<{ name: string; children: ReactNode }, { error: Error | null }> {
  state: { error: Error | null } = { error: null }

  static getDerivedStateFromError(error: Error) {
    return { error }
  }

  componentDidCatch(error: Error) {
    console.error(`Ошибка в «${this.props.name}»:`, error)
  }

  render() {
    if (!this.state.error) return this.props.children
    return (
      <div className="editor-message">
        <i className="codicon codicon-error" />
        <div>{t('Ошибка в «{name}»', { name: this.props.name })}</div>
        <div className="muted small">{this.state.error.message}</div>
        <button className="btn secondary" onClick={() => this.setState({ error: null })}>
          {t('Повторить')}
        </button>
      </div>
    )
  }
}
