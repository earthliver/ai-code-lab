// Открытие файла по ссылке из ответа модели, документа Markdown или карточки инструмента: во вкладке приложения,
// во внешней программе или через «Открыть с помощью…», и меню правой кнопки с теми же действиями.
// Куда ведёт адрес, решает markdown/linkTarget.ts; можно ли открыть во внешней программе — main (openPolicy.ts).
//
// Текст ответа и чужого документа — недоверенный: ссылка может называться одним путём, а вести на другой. Поэтому
// настоящий путь виден до открытия (подсказка ссылки, первая строка меню), внешняя программа без вопроса получает
// только то, что она лишь показывает (канал fs.openExternal без `trusted`), а файл с секретом открывается после вопроса.
import { isExternalDocument, isSecretPath } from '@efpat/shared/openable'
import { t } from '@efpat/shared/i18n'
import { invoke } from '../ipc'
import { useApp } from '../state/app'
import { useLayout } from '../state/layout'
import { notify } from '../state/notify'
import { openEditor } from '../editors/registry'
import { openFileAt } from '../editors/file/reveal'
import { isAbsolutePath, linkTarget, type LinkBases, type LinkTarget } from '../markdown/linkTarget'
import { revealInTree } from '../views/FileTree'
import { useContextMenu, type MenuEntry } from '../workbench/ContextMenu'
import { confirm } from '../workbench/Dialogs'
import { isInside, normalizePath, visibleName } from './paths'

export type OpenHow = 'ide' | 'system'
type FileTarget = Extract<LinkTarget, { kind: 'file' }>

interface Resolved {
  path: string
  kind: 'file' | 'dir'
  line?: number
}

const folders = () => useApp.getState().workspace?.folders ?? []

/** Папка чата или документа плюс папки рабочей области — от чего разрешать относительную ссылку. */
export function linkBases(cwd?: string | null): LinkBases {
  return { cwd: cwd || undefined, folders: folders() }
}

/** Первый существующий кандидат; ни одного — null и причина, если main отказался смотреть путь (сетевой). */
async function resolve(target: FileTarget): Promise<{ found: Resolved | null; error?: string }> {
  let error: string | undefined
  for (const path of target.paths) {
    try {
      const st = await invoke('fs.stat', { path })
      if (st.exists) return { found: { path, kind: st.kind ?? 'file', line: target.line } }
    } catch (e) {
      error ??= (e as Error).message
    }
  }
  return { found: null, error }
}

/**
 * Чем открыть по щелчку. «Авто»: Word, Excel, архив, видео, письмо — внешней программой (вкладка показала бы
 * кракозябры; перед старым форматом Office и документом с макросами main сначала спросит), всё остальное — во вкладке.
 */
function how(r: Resolved): OpenHow {
  const mode = useApp.getState().settings?.chat.fileLinks ?? 'auto'
  if (mode !== 'auto') return mode
  return r.kind === 'file' && isExternalDocument(r.path) ? 'system' : 'ide'
}

/** Показать в проводнике приложения; файл вне рабочей области — в Проводнике Windows. */
async function reveal(path: string): Promise<void> {
  if (revealInTree(path, folders())) useLayout.getState().showContainer('explorer')
  else await invoke('shell.showItemInFolder', { path })
}

async function open(r: Resolved, mode: OpenHow): Promise<void> {
  // внешняя программа: main спросит сам, если тип не из тех, что только показывают, или файл вне рабочей области
  // (без `trusted` — открыть просит ссылка, а не человек из проводника)
  if (mode === 'system') return void (await invoke('fs.openExternal', { path: r.path }))
  // папку во вкладке не открыть — показываем её в проводнике
  if (r.kind === 'dir') return reveal(r.path)
  if (isSecretPath(r.path)) {
    const answer = await confirm(
      t('Открыть файл с секретом?'),
      t('Ссылка ведёт на файл, в котором обычно лежат ключи или пароли. Его содержимое появится на экране.'),
      [
        { id: 'open', label: t('Открыть') },
        { id: 'cancel', label: t('Отмена'), primary: true },
      ],
      'cancel',
      visibleName(r.path),
    )
    if (answer !== 'open') return
  }
  if (r.line) openFileAt(r.path, r.line)
  else openEditor('file', { path: r.path })
}

const fail = (e: unknown): void => void notify('error', (e as Error).message)
const missing = (target: FileTarget, error?: string): void =>
  void notify('warning', error ?? t('Файл по ссылке не найден: {path}', { path: visibleName(target.paths[0]!) }))

async function openFile(target: FileTarget): Promise<void> {
  try {
    const { found, error } = await resolve(target)
    if (!found) return missing(target, error)
    await open(found, how(found))
  } catch (e) {
    fail(e)
  }
}

/** Щелчок по ссылке: веб-адрес — в браузер, файл — так, как выбрано в настройках. */
export async function openLink(href: string, bases: LinkBases): Promise<void> {
  const target = linkTarget(href, bases)
  if (target.kind === 'web') return void invoke('shell.openExternal', { url: target.url }).catch(fail)
  if (target.kind === 'file') await openFile(target)
}

/**
 * Путь из карточки инструмента — уже путь, а не адрес ссылки: «%20» и «#» в имени файла остаются как есть. Только
 * полный: относительный main разрешил бы от своей рабочей папки, то есть открыл бы не тот файл.
 */
const pathTarget = (path: string): FileTarget => ({ kind: 'file', paths: isAbsolutePath(path) ? [normalizePath(path)] : [] })

export function openPath(path: string): Promise<void> {
  const target = pathTarget(path)
  if (target.paths.length) return openFile(target)
  void notify('warning', t('Файл по ссылке не найден: {path}', { path: visibleName(path) }))
  return Promise.resolve()
}

/**
 * Для какого адреса подсказка ссылки уже поставлена. Отметка — здесь, а не в атрибуте ссылки: разметка чужого
 * документа пишет ссылке и `title`, и `data-*`, и готовой отметкой оставила бы в подсказке свой путь.
 */
const shownFor = new WeakMap<Element, string>()

/** Подсказка ссылки: у HTML — атрибут title, у ссылки внутри SVG (чужой документ) — дочерний `<title>`. */
function setTip(a: Element, text: string): void {
  if (a instanceof HTMLElement) {
    a.title = text
    return
  }
  a.querySelector(':scope > title')?.remove()
  const tip = a.ownerDocument.createElementNS(a.namespaceURI, 'title')
  tip.textContent = text
  a.prepend(tip)
}

/**
 * Куда на самом деле ведёт ссылка — в её подсказку: текст ссылки от адреса не зависит, а относительный адрес
 * разрешается от нескольких папок. Вызывать при наведении; повторно для той же ссылки ничего не делает.
 */
export function showLinkPath(a: Element, href: string, bases: LinkBases): void {
  if (shownFor.get(a) === href) return
  shownFor.set(a, href)
  const target = linkTarget(href, bases)
  if (target.kind === 'none') return
  // подсказку показывает самый вложенный элемент с title: картинка или span внутри ссылки перекрыли бы настоящий путь
  for (const el of a.querySelectorAll('[title], title')) {
    if (el.localName === 'title') el.remove()
    else el.removeAttribute('title')
  }
  if (target.kind === 'web') return setTip(a, target.url)
  setTip(a, visibleName(target.paths[0]!))
  void resolve(target).then(({ found }) => {
    if (shownFor.get(a) !== href) return
    setTip(
      a,
      found
        ? `${visibleName(found.path)}${found.line ? `:${found.line}` : ''}`
        : t('Файл по ссылке не найден: {path}', { path: visibleName(target.paths[0]!) }),
    )
  })
}

const run = (fn: () => Promise<unknown>) => () => void fn().catch(fail)

function fileMenu(r: Resolved): MenuEntry[] {
  const inWorkspace = folders().some((f) => isInside(f, r.path))
  return [
    // настоящий путь — первой строкой: по тексту ссылки его не узнать
    { label: visibleName(r.path), disabled: true },
    { separator: true as const },
    ...(r.kind === 'file' ? [{ label: t('Открыть во вкладке'), icon: 'go-to-file', run: run(() => open(r, 'ide')) }] : []),
    { label: t('Открыть во внешней программе'), icon: 'link-external', run: run(() => open(r, 'system')) },
    ...(r.kind === 'file' ? [{ label: t('Открыть с помощью…'), run: run(() => invoke('fs.openWith', { path: r.path })) }] : []),
    { separator: true as const },
    ...(inWorkspace ? [{ label: t('Показать в панели «Проводник»'), icon: 'files', run: run(() => reveal(r.path)) }] : []),
    { label: t('Показать в Проводнике Windows'), run: run(() => invoke('shell.showItemInFolder', { path: r.path })) },
    { separator: true as const },
    { label: t('Копировать путь'), icon: 'copy', run: run(() => navigator.clipboard.writeText(r.path)) },
  ]
}

interface MenuEvent {
  clientX: number
  clientY: number
  preventDefault(): void
  stopPropagation(): void
}

/** `asWritten` — путь, как он написан: показать и скопировать, если файла нет (у относительного пути кандидатов нет). */
function showFileMenu(e: MenuEvent, target: FileTarget, asWritten = target.paths[0] ?? ''): void {
  e.preventDefault()
  e.stopPropagation()
  const { clientX: x, clientY: y } = e
  // меню появляется после проверки, есть ли файл (несколько миллисекунд)
  void resolve(target).then(({ found, error }) =>
    useContextMenu.getState().show(
      x,
      y,
      found
        ? fileMenu(found)
        : [
            { label: error ?? t('Файл по ссылке не найден'), disabled: true },
            { label: visibleName(asWritten), disabled: true },
            { separator: true },
            { label: t('Копировать путь'), icon: 'copy', run: run(() => navigator.clipboard.writeText(asWritten)) },
          ],
    ),
  )
}

/**
 * Меню правой кнопки для ссылки. Возвращает false, если адрес — не ссылка на файл и не веб-адрес (меню не показано,
 * событие не тронуто — сработает меню области).
 */
export function showLinkMenu(e: MenuEvent, href: string, bases: LinkBases): boolean {
  const target = linkTarget(href, bases)
  if (target.kind === 'none') return false
  if (target.kind === 'file') {
    showFileMenu(e, target)
    return true
  }
  e.preventDefault()
  e.stopPropagation()
  useContextMenu.getState().show(e.clientX, e.clientY, [
    { label: target.url, disabled: true },
    { separator: true },
    { label: t('Открыть в браузере'), icon: 'link-external', run: run(() => invoke('shell.openExternal', { url: target.url })) },
    { label: t('Копировать адрес'), icon: 'copy', run: run(() => navigator.clipboard.writeText(target.url)) },
  ])
  return true
}

/** Меню правой кнопки для пути из карточки инструмента. */
export function showPathMenu(e: MenuEvent, path: string): void {
  showFileMenu(e, pathTarget(path), path)
}
