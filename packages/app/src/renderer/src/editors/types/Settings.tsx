import { useEffect, useRef, useState } from 'react'
import { CRITTER_CHOICES, type AppSettings } from '@efpat/shared'
import { critterName } from '../chat/Critters'
import { clearWorkspaceDefaults } from '../../chat/defaults'
import { useApp } from '../../state/app'
import { STYLES, type StyleId } from '../../theme/themes'
import { LANGS, t, type Lang } from '@efpat/shared/i18n'
import { changeLanguage } from '../../i18n/language'
import type { EditorProps } from '../registry'
import { appModules } from '../../modules/registry'
import { ModuleCard } from '../../modules/ModuleCard'
import { openQuickButtonsEditor } from '../../chat/QuickButtonsEditor'
import { effectiveButtons } from '../../chat/quickButtons'
import { scrollToTop } from '../../workbench/scroll'
import { allSections, headHeight, sectionsAfter, setAllSections, setSettingsQuery, useSettingsSections } from './settingsSections'
import { LazyInput, LazyTextarea, Row, SearchItem, Section, useSearchWords } from './settingsParts'
import { SETTINGS_GROUPS } from './settingsGroups'
import { SettingsNav } from './SettingsNav'
import { VpnSettings } from '../../vpn/VpnSettings'
import { ModelIcon } from '../ModelIcon'
import type { TabIconStyle } from '../tabIcon'
import { isWin } from '../../platform'
import { formatKey } from '../../commands/keybindings'


// i18n-ignore — название строки на двух языках сразу: его найдёт и тот, кто не читает текущий язык
const LANGUAGE_LABEL = 'Язык интерфейса / Interface language'

/** Виды значка вкладки чата — в порядке списка выбора. */
const TAB_ICONS: Record<TabIconStyle, () => string> = {
  letter: () => t('Буква модели'),
  brand: () => t('Знак провайдера'),
  mono: () => t('Знак провайдера, одним цветом'),
  tool: () => t('Знак инструмента: Claude Code, Codex'),
  plain: () => t('Обычный значок вкладки'),
}
/** Образцы рядом со списком: модели Claude, OpenAI и Grok. */
const TAB_ICON_SAMPLES = ['opus', 'gpt-5', 'grok-4']

/**
 * Подпись группы разделов перед первым её разделом; те же группы — в навигации справа (settingsGroups.ts). Порядок
 * разделов на вкладке и в навигации обязан совпадать — это проверяет e2e/settings.e2e.ts.
 */
function GroupHead({ id }: { id: string }) {
  const group = SETTINGS_GROUPS.find((g) => g.id === id)
  if (!group) return null
  return (
    // не <h2>: на него легли бы стили заголовков разделов (.settings-inner h2)
    <div className="settings-group-head" id={`settings-group-${id}`} role="heading" aria-level={2}>
      {group.title()}
    </div>
  )
}

/** Разделы модулей за разделом ядра (registerSettingsSection). */
function Contributed({ after }: { after: string }) {
  // перерисовка по смене модулей — Settings и так подписан на настройки
  return (
    <>
      {sectionsAfter(after).map((d) => (
        <Section key={d.id} id={d.id} title={d.title()}>
          <d.Component />
        </Section>
      ))}
    </>
  )
}


export function SettingsEditor(_props: EditorProps<object>) {
  const s = useApp((st) => st.settings)
  const update = useApp((st) => st.updateSettings)
  const ws = useApp((st) => st.workspace)
  const allOpen = useSettingsSections((st) => allSections().every((id) => st.open.includes(id)))
  const focus = useSettingsSections((st) => st.focus)
  const query = useSettingsSections((st) => st.query)
  const searching = useSearchWords().length > 0
  const scroller = useRef<HTMLDivElement>(null)
  // сколько нашлось — для экранной читалки: появление «Ничего не найдено» через CSS она не объявляет
  const [found, setFound] = useState<number | null>(null)
  useEffect(() => {
    if (!searching) return setFound(null)
    const id = requestAnimationFrame(() => {
      const box = scroller.current
      setFound(box ? [...box.querySelectorAll<HTMLElement>('.setting-row, .settings-hit, .settings-section.title-hit')].filter((e) => e.offsetParent !== null).length : 0)
    })
    return () => cancelAnimationFrame(id)
  }, [query, searching])
  // переход к разделу снаружи (openSettings) и из навигации справа: прокрутить, когда раздел раскрыт и нарисован
  useEffect(() => {
    if (!focus || !s) return
    const id = requestAnimationFrame(() => {
      const el = document.getElementById(`settings-${focus}`)
      // шапка с поиском липкая — раздел встаёт под неё, а не за неё
      if (el) scrollToTop(el, { offset: headHeight(scroller.current) + 8 })
      useSettingsSections.setState({ focus: null })
    })
    return () => cancelAnimationFrame(id)
  }, [focus, s])
  if (!s) return null
  const wsEntry = ws ? s.chat.byWorkspace?.[ws.id] : undefined
  const wsDefaults = wsEntry?.on ? wsEntry : null
  const num = (v: string, fallback: number) => (Number.isFinite(Number(v)) ? Number(v) : fallback)
  return (
    <div className={'settings-editor scroll-y' + (searching ? ' searching' : '')} ref={scroller}>
      <div className="settings-inner">
        <div className="settings-head">
          <h1>{t('Настройки')}</h1>
          {/* поиск по подписям и пояснениям: остаются только совпавшие строки; Esc очищает */}
          <input
            type="search"
            className="input settings-search"
            value={query}
            placeholder={t('Поиск в настройках')}
            aria-label={t('Поиск в настройках')}
            onChange={(e) => setSettingsQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key !== 'Escape' || !query) return
              e.stopPropagation()
              setSettingsQuery('')
            }}
          />
          <button className="btn small" disabled={searching} onClick={() => setAllSections(!allOpen)}>
            <i className={`codicon codicon-${allOpen ? 'collapse-all' : 'expand-all'}`} /> {allOpen ? t('Свернуть все') : t('Развернуть все')}
          </button>
        </div>
        <div className="settings-empty muted">{t('Ничего не найдено')}</div>
        <div className="sr-only" role="status" aria-live="polite">
          {found === null ? '' : found ? t('Найдено: {n}', { n: found }) : t('Ничего не найдено')}
        </div>

        <GroupHead id="ui" />
        <Section id="appearance" title={t('Оформление')}>
          <Row label={t('Тема')} hint={t('«Как в системе» следует теме Windows')}>
            <select className="select" value={s.theme} onChange={(e) => void update({ theme: e.target.value as AppSettings['theme'] })}>
              <option value="dark">{t('Тёмная')}</option>
              <option value="light">{t('Светлая')}</option>
              <option value="system">{t('Как в системе')}</option>
            </select>
          </Row>
          <Row label={LANGUAGE_LABEL} hint={t('Смена перезапускает приложение')}>
            <select className="select" value={s.ui.language} onChange={(e) => void changeLanguage(e.target.value as Lang)}>
              {(Object.keys(LANGS) as Lang[]).map((l) => (
                <option key={l} value={l}>
                  {LANGS[l]}
                </option>
              ))}
            </select>
          </Row>
          <Row label={t('Значок приложения')} hint={t('В окне — сразу; на панели задач, в «Пуске» и на рабочем столе — со следующего запуска')}>
            <select className="select" value={s.ui.appIcon} onChange={(e) => void update({ ui: { appIcon: e.target.value as AppSettings['ui']['appIcon'] } })}>
              <option value="mascot">{t('Колба, цветная')}</option>
              <option value="mono">{t('Колба, серая')}</option>
              <option value="atom">{t('Атом, как у проверочных запусков')}</option>
            </select>
          </Row>
          <Row label={t('Стиль')} hint={STYLES[s.style].description}>
            <select className="select" value={s.style} onChange={(e) => void update({ style: e.target.value as AppSettings['style'] })}>
              {(Object.keys(STYLES) as StyleId[]).map((id) => (
                <option key={id} value={id}>
                  {STYLES[id].label}
                </option>
              ))}
            </select>
          </Row>
          <Row label={t('Размер шрифта интерфейса')} hint={t('10–16; весь интерфейс крупнее — масштаб окна ({key} / {key2})', { key: formatKey('mod+='), key2: formatKey('mod+-') })}>
            <LazyInput
              width={80}
              value={String(s.ui.fontSize)}
              onCommit={(v) => void update({ ui: { fontSize: Math.min(16, Math.max(10, Math.round(num(v, s.ui.fontSize)))) } })}
            />
          </Row>
          <Row label={t('Значок вкладки чата')} hint={t('Буква различает Opus, Sonnet, Haiku и Fable, знак провайдера — как на вкладке расширения Claude Code в VS Code. Какая модель отвечает, написано в подсказке значка')}>
            <select className="select" value={s.ui.tabIcon} onChange={(e) => void update({ ui: { tabIcon: e.target.value as TabIconStyle } })}>
              {(Object.keys(TAB_ICONS) as TabIconStyle[]).map((id) => (
                <option key={id} value={id}>
                  {TAB_ICONS[id]()}
                </option>
              ))}
            </select>
            {/* образцы — украшение: вид уже назван в списке */}
            <span className="tab-icon-samples" aria-hidden="true">
              {TAB_ICON_SAMPLES.map((m) => (
                <ModelIcon key={m} model={m} look={s.ui.tabIcon} />
              ))}
            </span>
          </Row>

        </Section>
        <Contributed after="appearance" />
        <Section id="editor" title={t('Редактор')}>
          <Row label={t('Шрифт')} hint={t('Пока значение по умолчанию, в редакторе моноширинный шрифт стиля оформления')}>
            <LazyInput value={s.editor.fontFamily} onCommit={(v) => void update({ editor: { fontFamily: v } })} />
          </Row>
          <Row label={t('Размер шрифта')}>
            <LazyInput width={80} value={String(s.editor.fontSize)} onCommit={(v) => void update({ editor: { fontSize: num(v, s.editor.fontSize) } })} />
          </Row>
          <Row label={t('Ширина табуляции')}>
            <LazyInput width={80} value={String(s.editor.tabSize)} onCommit={(v) => void update({ editor: { tabSize: num(v, s.editor.tabSize) } })} />
          </Row>
          <Row label={t('Перенос строк')}>
            <select className="select" value={s.editor.wordWrap} onChange={(e) => void update({ editor: { wordWrap: e.target.value as 'on' | 'off' } })}>
              <option value="off">{t('Выключен')}</option>
              <option value="on">{t('Включён')}</option>
            </select>
          </Row>
          <Row label={t('Миникарта')}>
            <input type="checkbox" checked={s.editor.minimap} onChange={(e) => void update({ editor: { minimap: e.target.checked } })} />
          </Row>
          <Row label={t('Показывать пробелы')}>
            <select
              className="select"
              value={s.editor.renderWhitespace}
              onChange={(e) => void update({ editor: { renderWhitespace: e.target.value as AppSettings['editor']['renderWhitespace'] } })}
            >
              <option value="none">{t('Нет')}</option>
              <option value="selection">{t('В выделении')}</option>
              <option value="all">{t('Все')}</option>
            </select>
          </Row>
        </Section>
        <Contributed after="editor" />
        <Section id="terminal" title={t('Терминал')}>
          {isWin() ? (
            <Row label={t('Оболочка')} hint={t('Для новых вкладок терминала; «Авто» — PowerShell 7 (pwsh), если установлен, иначе Windows PowerShell')}>
              <select className="select" value={s.terminal.shell} onChange={(e) => void update({ terminal: { shell: e.target.value as AppSettings['terminal']['shell'] } })}>
                <option value="auto">{t('Авто')}</option>
                <option value="pwsh">PowerShell 7 (pwsh)</option>
                <option value="powershell">Windows PowerShell</option>
                <option value="cmd">{t('Командная строка (cmd)')}</option>
              </select>
            </Row>
          ) : (
            <Row label={t('Оболочка')} hint={t('Для новых вкладок терминала; «Авто» — ваша оболочка ($SHELL, в macOS обычно zsh) как при входе в систему')}>
              <select
                className="select"
                value={s.terminal.shell === 'zsh' || s.terminal.shell === 'bash' ? s.terminal.shell : 'auto'}
                onChange={(e) => void update({ terminal: { shell: e.target.value as AppSettings['terminal']['shell'] } })}
              >
                <option value="auto">{t('Авто')}</option>
                <option value="zsh">zsh</option>
                <option value="bash">bash</option>
              </select>
            </Row>
          )}
          <Row label={t('Размер шрифта терминала')}>
            <LazyInput width={80} value={String(s.terminal.fontSize)} onCommit={(v) => void update({ terminal: { fontSize: num(v, s.terminal.fontSize) } })} />
          </Row>

        </Section>
        <Contributed after="terminal" />
        <Section id="files" title={t('Файлы')}>
          <Row label={t('Кодировка для файлов не в UTF-8')} hint={t('Когда файл без BOM и не читается как UTF-8')}>
            <select
              className="select"
              value={s.files.nonUtf8Default}
              onChange={(e) => void update({ files: { nonUtf8Default: e.target.value as AppSettings['files']['nonUtf8Default'] } })}
            >
              <option value="windows-1251">{t('Windows-1251 (кириллица)')}</option>
              <option value="windows-1252">Windows-1252</option>
              <option value="utf-8">UTF-8</option>
            </select>
          </Row>
          <Row label={t('Скрывать в проводнике и поиске')} hint={t('Шаблоны glob, по одному в строке')}>
            <textarea
              className="input"
              rows={8}
              style={{ width: 320 }}
              defaultValue={s.files.exclude.join('\n')}
              onBlur={(e) =>
                void update({
                  files: {
                    exclude: e.target.value
                      .split('\n')
                      .map((x) => x.trim())
                      .filter(Boolean),
                  },
                })
              }
            />
          </Row>

        </Section>
        <Contributed after="files" />
        <GroupHead id="ai" />
        <Section id="chat" title={t('Чат')}>
          <Row label={t('Кнопки поля ввода')} hint={t('До 4 кнопок у поля ввода чата: скил, команда, текст запроса или действие приложения. Сейчас: {list}', { list: effectiveButtons(s.quickButtons.items).map((b) => b.label).join(', ') || t('кнопок нет') })}>
            <button className="btn small" onClick={openQuickButtonsEditor}>
              <i className="codicon codicon-settings-gear" /> {t('Настроить кнопки…')}
            </button>
          </Row>
          <Row label={t('Модель по умолчанию')} hint={t('Псевдоним Claude Code: opus, sonnet, haiku, fable — или полный id модели')}>
            <LazyInput width={200} value={s.chat.model} onCommit={(v) => void update({ chat: { model: v.trim() || 'opus' } })} />
          </Row>
          <Row label={t('Усилие по умолчанию')}>
            <select className="select" value={s.chat.effort} onChange={(e) => void update({ chat: { effort: e.target.value as AppSettings['chat']['effort'] } })}>
              <option value="low">{t('Низкое')}</option>
              <option value="medium">{t('Среднее')}</option>
              <option value="high">{t('Высокое')}</option>
              <option value="xhigh">{t('Очень высокое')}</option>
              <option value="max">{t('Максимальное')}</option>
            </select>
          </Row>
          <Row label={t('Режим разрешений по умолчанию')} hint={t('«Спрашивать» — каждое изменение файлов и команда требуют вашего подтверждения')}>
            <select className="select" value={s.chat.mode} onChange={(e) => void update({ chat: { mode: e.target.value as AppSettings['chat']['mode'] } })}>
              <option value="default">{t('Спрашивать')}</option>
              <option value="acceptEdits">{t('Принимать правки')}</option>
              <option value="plan">{t('Планирование')}</option>
              <option value="auto">{t('Авто')}</option>
            </select>
          </Row>
          {ws && (
            <Row
              label={t('Умолчания рабочей области «{name}»', { name: ws.name })}
              hint={t('Задаются из чата: палитра команд → «Модель, усилие и режим этого чата — по умолчанию в рабочей области»')}
            >
              {wsDefaults ? (
                <>
                  {[wsDefaults.model, wsDefaults.effort, wsDefaults.mode].filter(Boolean).join(' · ')}{' '}
                  <button className="btn small" onClick={() => void clearWorkspaceDefaults()}>
                    {t('Сбросить')}
                  </button>
                </>
              ) : (
                <span className="muted">{t('не заданы — действуют общие')}</span>
              )}
            </Row>
          )}
          <Row
            label={t('Ссылки на файлы в ответах')}
            hint={t('Что делает щелчок по ссылке на файл. Правая кнопка по ссылке — оба способа, «Открыть с помощью…» и показать файл в проводнике')}
          >
            <select className="select" value={s.chat.fileLinks} onChange={(e) => void update({ chat: { fileLinks: e.target.value as AppSettings['chat']['fileLinks'] } })}>
              <option value="auto">{t('Авто: документы Office и архивы — во внешней программе')}</option>
              <option value="ide">{t('Всегда во вкладке')}</option>
              <option value="system">{t('Всегда во внешней программе')}</option>
            </select>
          </Row>
          <Row
            label={t('Документы Office по ссылке')}
            hint={t('Word, Excel и PowerPoint могут сами загрузить из сети внешний шаблон или связанные файлы, а ссылка в ответе модели ведёт и на чужие документы')}
          >
            <select className="select" value={s.chat.officeLinks} onChange={(e) => void update({ chat: { officeLinks: e.target.value as AppSettings['chat']['officeLinks'] } })}>
              <option value="ask">{t('Всегда спрашивать')}</option>
              <option value="untrusted">{t('Спрашивать только в недоверенной папке')}</option>
              <option value="open">{t('Открывать без вопроса')}</option>
            </select>
          </Row>
          <Row
            label={t('Спрашивать перед отправкой, если лимит подписки заполнен, %')}
            hint={t('Окно 5 часов или 7 дней; спросив, до сброса окна не повторяет. 0 — не спрашивать')}
          >
            <LazyInput
              width={80}
              value={String(s.chat.confirmLimitPercent)}
              onCommit={(v) => void update({ chat: { confirmLimitPercent: Math.min(100, Math.max(0, Math.round(num(v, s.chat.confirmLimitPercent)))) } })}
            />
          </Row>
          <Row
            label={t('Спрашивать перед отправкой, если чат по ключу API стоит больше, $')}
            hint={t('Стоимость с открытия вкладки; вопрос на каждой следующей ступени. 0 — не спрашивать')}
          >
            <LazyInput
              width={80}
              value={String(s.chat.confirmCostUsd)}
              onCommit={(v) => void update({ chat: { confirmCostUsd: Math.min(1000, Math.max(0, num(v, s.chat.confirmCostUsd))) } })}
            />
          </Row>
          <Row label={t('Зверёк, пока ИИ работает')} hint={t('Бежит по строке «Агент работает…»: по очереди — свой на каждый ход')}>
            <select className="select" value={s.chat.critter} onChange={(e) => void update({ chat: { critter: e.target.value as AppSettings['chat']['critter'] } })}>
              {CRITTER_CHOICES.map((id) => (
                <option key={id} value={id}>
                  {critterName(id)}
                </option>
              ))}
            </select>
          </Row>
          <Row
            label={t('Сжимать длинный чат в простое, пока кеш тёплый')}
            hint={t('Подписка Claude, как в Claude Code: на 54-й минуте после ответа контекст сжимается (/compact) — из кеша это примерно в десять раз дешевле, чем перечитывать историю после сброса. Время до сброса кеша — в углу ленты чата')}
          >
            <input type="checkbox" checked={s.chat.autoCompact.idle} onChange={(e) => void update({ chat: { autoCompact: { ...s.chat.autoCompact, idle: e.target.checked } } })} />
          </Row>
          <Row
            label={t('Сжать перед первым сообщением, если простой пропущен')}
            hint={t('Компьютер спал или приложение было закрыто, кеш остыл: перед сообщением сначала /compact. Этого в Claude Code нет')}
          >
            <input type="checkbox" checked={s.chat.autoCompact.afterIdle} onChange={(e) => void update({ chat: { autoCompact: { ...s.chat.autoCompact, afterIdle: e.target.checked } } })} />
          </Row>
          <Row label={t('Сжимать, если контекст не меньше, тыс. токенов')} hint={t('Маленький чат дешевле перечитать целиком, а сжатие теряет детали. 200 — как в Claude Code, меньше 100 нельзя')}>
            <LazyInput
              width={80}
              value={String(Math.round(s.chat.autoCompact.minTokens / 1000))}
              onCommit={(v) => void update({ chat: { autoCompact: { ...s.chat.autoCompact, minTokens: Math.min(10_000, Math.max(100, Math.round(num(v, s.chat.autoCompact.minTokens / 1000)))) * 1000 } } })}
            />
          </Row>
          <Row label={t('Инструкция для сжатия')} hint={t('Что сохранить при сжатии; уходит как /compact <инструкция>. Пусто — сжатие по умолчанию')}>
            <LazyTextarea
              value={s.chat.autoCompact.prompt}
              maxLength={2000}
              placeholder={t('Например: сохрани принятые решения, открытые вопросы и пути к файлам')}
              onCommit={(v) => void update({ chat: { autoCompact: { ...s.chat.autoCompact, prompt: v } } })}
            />
          </Row>

        </Section>
        <Contributed after="chat" />
        <Section id="agentPanel" title={t('Панель «Агент»')}>
          <Row label={t('Субагент «завис» через, мин')} hint={t('Сколько минут без записей в транскрипте')}>
            <LazyInput width={80} value={String(s.agents.stalledMinutes)} onCommit={(v) => void update({ agents: { stalledMinutes: num(v, 5) } })} />
          </Row>
          <Row label={t('Держать завершённых, мин')} hint={t('Столько минут завершённый субагент виден в общем списке, потом уходит в свёрнутый «ещё N отработавших»')}>
            <LazyInput width={80} value={String(s.agents.finishedWindowMinutes)} onCommit={(v) => void update({ agents: { finishedWindowMinutes: num(v, 60) } })} />
          </Row>
          <Row
            label={t('Отмечать пункты плана по уликам')}
            hint={t('Отметки самой сессии (progress.json), правленые файлы и выполненные команды; ручные отметки сильнее')}
          >
            <input type="checkbox" checked={s.agents.autoCheck} onChange={(e) => void update({ agents: { autoCheck: e.target.checked } })} />
          </Row>
          <Row label={t('Показывать выполненные задачи')}>
            <input type="checkbox" checked={s.agents.showCompletedTasks} onChange={(e) => void update({ agents: { showCompletedTasks: e.target.checked } })} />
          </Row>

        </Section>
        <Contributed after="agentPanel" />
        <Section id="skills" title={t('Скилы')}>
          <Row label={t('Показывать встроенные и плагины')} hint={t('Их список берётся из журнала последней сессии папки')}>
            <input type="checkbox" checked={s.skills.includeBuiltin} onChange={(e) => void update({ skills: { includeBuiltin: e.target.checked } })} />
          </Row>

        </Section>
        <Contributed after="skills" />
        <GroupHead id="modules" />
        <Section id="modules" title={t('Модули')}>
          <div className="muted small">{t('Дополнительные возможности, которые включаются здесь галочкой.')}</div>
          {appModules().map((m) => (
            <SearchItem key={m.id}>{m.Card ? <m.Card /> : <ModuleCard m={m} />}</SearchItem>
          ))}

        </Section>
        <Contributed after="modules" />
        <GroupHead id="net" />
        <Section id="network" title={t('Сеть')}>
          <Row label={t('Прокси')} hint={t('Если заданы HTTPS_PROXY / NO_PROXY пользователя — они, иначе системный прокси Windows, как у браузера. Действует для новых сессий')}>
            <select className="select" value={s.proxy.mode} onChange={(e) => void update({ proxy: { mode: e.target.value as AppSettings['proxy']['mode'] } })}>
              <option value="env">{t('Из переменных окружения или системный')}</option>
              <option value="manual">{t('Вручную')}</option>
              <option value="direct">{t('Напрямую')}</option>
            </select>
          </Row>
          {s.proxy.mode === 'manual' && (
            <Row label={t('Адрес прокси')}>
              <LazyInput value={s.proxy.url ?? ''} placeholder="http://proxy.example.com:8080" onCommit={(v) => void update({ proxy: { url: v } })} />
            </Row>
          )}
          <Row label={t('Без прокси')} hint={t('Хосты через запятую, например *.example.com')}>
            <LazyInput
              value={s.proxy.bypass.join(', ')}
              onCommit={(v) =>
                void update({
                  proxy: {
                    bypass: v
                      .split(/[,;\s]+/)
                      .map((x) => x.trim())
                      .filter(Boolean),
                  },
                })
              }
            />
          </Row>
        </Section>
        <Contributed after="network" />
        <Section id="vpn" title="VPN">
          <VpnSettings s={s} update={update} />
        </Section>
        <Contributed after="vpn" />
      </div>
      <SettingsNav scroller={scroller} />
    </div>
  )
}
