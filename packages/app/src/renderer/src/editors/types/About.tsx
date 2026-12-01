import { t } from '@efpat/shared/i18n'
import { invoke } from '../../ipc'
import { useApp } from '../../state/app'
import { notify } from '../../state/notify'
import type { EditorProps } from '../registry'
import logoLight from '../../assets/logo-light.png'
import logoDark from '../../assets/logo-dark.png'
import { vaultOwner } from '@efpat/shared/secretStore'
import { os } from '../../platform'

/** «О программе»: что это, что умеет, где данные, версии; автор — всегда «Powered by Konstantin Lytnya» (просьба автора). */
export function AboutEditor(_props: EditorProps<object>) {
  const info = useApp((s) => s.info)
  const themeKind = useApp((s) => s.themeKind)
  const v = info?.versions
  const open = (path: string | undefined) => {
    if (path) void invoke('fs.openExternal', { path, trusted: true }).catch((e: Error) => notify('error', e.message))
  }
  const features: [string, string][] = [
    ['hubot', t('Агент Claude Code под вашим входом: CLAUDE.md, скилы, MCP-серверы, субагенты, план и инструменты с разрешениями.')],
    ['comment-discussion', t('Агент Codex, Kimi Code, чаты Grok, ключи Claude API и OpenAI API, любые OpenAI-совместимые сервисы и локальные модели.')],
    ['files', t('Файлы проекта: редактор Monaco, просмотр Markdown и HTML, терминал, «Хронология» — коммиты и сессии ИИ, которые меняли файл.')],
    ['source-control', t('Git: изменения и диффы, коммит с сообщением от ИИ, ветки и граф истории.')],
    ['search', t('Поиск по всей истории сессий: морфология, поля, отрицания и регулярные выражения.')],
    ['symbol-color', t('Пять стилей оформления в светлой и тёмной теме, интерфейс на русском и английском.')],
  ]
  const safety: string[] = [
    t('Ключи API хранятся под защитой {vault} и в окно не возвращаются.', { vault: vaultOwner(os()) }),
    t('В журналы приложения секреты не попадают: ключи и пароли вычищаются перед записью.'),
  ]
  return (
    <div className="about scroll-y">
      <div className="about-inner">
        <header className="about-head">
          <img className="welcome-logo" src={themeKind === 'dark' ? logoDark : logoLight} alt="AI Code Lab — Powered by earthliver" />
          <div className="about-version">
            <span>{t('Версия {version}', { version: v?.app ?? '—' })}</span>
          </div>
        </header>

        <p className="about-lead">
          {t('Рабочее место для работы с ИИ в раскладке VS Code: агенты и чаты с моделями, файлы проекта, Git и история всех сессий — в одном окне. Настройки, ключи и индекс истории хранятся на этом компьютере.')}
        </p>

        <section>
          <h2>{t('Возможности')}</h2>
          <ul className="about-list">
            {features.map(([icon, text]) => (
              <li key={icon}>
                <i className={`codicon codicon-${icon}`} />
                <span>{text}</span>
              </li>
            ))}
          </ul>
        </section>

        <section>
          <h2>{t('Данные и безопасность')}</h2>
          <ul className="about-list">
            {safety.map((text) => (
              <li key={text}>
                <i className="codicon codicon-lock" />
                <span>{text}</span>
              </li>
            ))}
          </ul>
        </section>

        <section>
          <h2>{t('Сведения о сборке')}</h2>
          <dl className="about-facts">
            <dt>{t('Версия')}</dt>
            <dd>{v?.app ?? '—'}</dd>
            <dt>Electron</dt>
            <dd>{v?.electron ?? '—'}</dd>
            <dt>Chromium</dt>
            <dd>{v?.chrome ?? '—'}</dd>
            <dt>Node.js</dt>
            <dd>{v?.node ?? '—'}</dd>
            <dt>{t('Система')}</dt>
            <dd>{info?.platform === 'win32' ? 'Windows' : info?.platform === 'darwin' ? 'macOS' : (info?.platform ?? '—')}</dd>
            <dt>{t('Настройки и ключи')}</dt>
            <dd>
              <code>{info?.paths.config ?? '—'}</code>
              <button className="link-inline" onClick={() => open(info?.paths.config)}>
                {t('Открыть')}
              </button>
            </dd>
            <dt>{t('Данные и индекс')}</dt>
            <dd>
              <code>{info?.paths.local ?? '—'}</code>
              <button className="link-inline" onClick={() => open(info?.paths.local)}>
                {t('Открыть')}
              </button>
            </dd>
            <dt>{t('Журналы')}</dt>
            <dd>
              <button className="link-inline" onClick={() => void invoke('app.openLogs')}>
                {t('Открыть папку журналов')}
              </button>
            </dd>
          </dl>
        </section>

        <footer className="about-foot">
          <div>{t('Бесплатно для личного и некоммерческого использования (PolyForm Noncommercial 1.0.0). Коммерческая лицензия — {mail}.', { mail: 'earthliver@gmail.com' })}</div>
          <div>© {new Date().getFullYear()} Konstantin Lytnya · Powered by earthliver</div>
        </footer>
      </div>
    </div>
  )
}
