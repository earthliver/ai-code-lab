/**
 * Цвета оболочки. Стиль «Modern» — VS Code Dark Modern / Light Modern (MIT), акцент — бирюзовый
 * из палитры отчётов (#00879B), чтобы приложение не путалось с VS Code и Claude. Стили «Досье»,
 * «Лабжурнал», «Колба» и «Пульт» — ниже; всё, что не выразить токенами, — в styles/<стиль>.css.
 * Токены, которые уходят в Monaco и в кнопки окна, — только hex или rgba(…) через запятую (themes.test.ts).
 */
import { t } from '@efpat/shared/i18n'

export type ThemeKind = 'dark' | 'light'

export interface ThemeTokens {
  bg: string
  fg: string
  fgMuted: string
  border: string
  titlebarBg: string
  titlebarFg: string
  activityBg: string
  activityFg: string
  activityFgInactive: string
  sidebarBg: string
  sidebarFg: string
  panelBg: string
  statusbarBg: string
  statusbarFg: string
  statusbarHover: string
  tabActiveBg: string
  tabActiveFg: string
  tabInactiveBg: string
  tabInactiveFg: string
  tabsBg: string
  listHover: string
  listActive: string
  listActiveFg: string
  listInactive: string
  inputBg: string
  inputBorder: string
  inputFg: string
  inputPlaceholder: string
  accent: string
  accentFg: string
  accentHover: string
  button2Bg: string
  button2Fg: string
  link: string
  widgetBg: string
  widgetBorder: string
  shadow: string
  menuBg: string
  menuFg: string
  scrollbar: string
  scrollbarHover: string
  error: string
  warning: string
  info: string
  success: string
  badgeBg: string
  badgeFg: string
  codeBg: string
}

export const THEMES: Record<ThemeKind, ThemeTokens> = {
  dark: {
    bg: '#1f1f1f',
    fg: '#cccccc',
    fgMuted: '#9d9d9d',
    border: '#2b2b2b',
    titlebarBg: '#181818',
    titlebarFg: '#cccccc',
    activityBg: '#181818',
    activityFg: '#d7d7d7',
    activityFgInactive: '#868686',
    sidebarBg: '#181818',
    sidebarFg: '#cccccc',
    panelBg: '#181818',
    statusbarBg: '#181818',
    statusbarFg: '#cccccc',
    statusbarHover: 'rgba(241, 241, 241, 0.2)',
    tabActiveBg: '#1f1f1f',
    tabActiveFg: '#ffffff',
    tabInactiveBg: '#181818',
    tabInactiveFg: '#9d9d9d',
    tabsBg: '#181818',
    listHover: '#2a2d2e',
    listActive: '#0d4752',
    listActiveFg: '#ffffff',
    listInactive: '#37373d',
    inputBg: '#313131',
    inputBorder: '#7d7d7d',
    inputFg: '#cccccc',
    inputPlaceholder: '#989898',
    accent: '#0fa3b5',
    accentFg: '#1f1f1f',
    accentHover: '#0c8d9d',
    button2Bg: '#313131',
    button2Fg: '#cccccc',
    link: '#4dc3d2',
    widgetBg: '#202020',
    widgetBorder: '#313131',
    shadow: 'rgba(0, 0, 0, 0.36)',
    menuBg: '#1f1f1f',
    menuFg: '#cccccc',
    scrollbar: 'rgba(121, 121, 121, 0.4)',
    scrollbarHover: 'rgba(100, 100, 100, 0.7)',
    error: '#f85149',
    warning: '#cca700',
    info: '#3794ff',
    success: '#2ea043',
    badgeBg: '#0fa3b5',
    badgeFg: '#1f1f1f',
    codeBg: '#2b2b2b',
  },
  light: {
    bg: '#ffffff',
    fg: '#3b3b3b',
    fgMuted: '#727272',
    border: '#e5e5e5',
    titlebarBg: '#f8f8f8',
    titlebarFg: '#1e1e1e',
    activityBg: '#f8f8f8',
    activityFg: '#1f1f1f',
    activityFgInactive: '#616161',
    sidebarBg: '#f8f8f8',
    sidebarFg: '#3b3b3b',
    panelBg: '#f8f8f8',
    statusbarBg: '#f8f8f8',
    statusbarFg: '#3b3b3b',
    statusbarHover: 'rgba(31, 31, 31, 0.07)',
    tabActiveBg: '#ffffff',
    tabActiveFg: '#3b3b3b',
    tabInactiveBg: '#f8f8f8',
    tabInactiveFg: '#707070',
    tabsBg: '#f8f8f8',
    listHover: '#f2f2f2',
    listActive: '#cce9ed',
    listActiveFg: '#1e1e1e',
    listInactive: '#e4e6f1',
    inputBg: '#ffffff',
    inputBorder: '#939393',
    inputFg: '#3b3b3b',
    inputPlaceholder: '#767676',
    accent: '#007f92',
    accentFg: '#ffffff',
    accentHover: '#006b7b',
    button2Bg: '#e5e5e5',
    button2Fg: '#3b3b3b',
    link: '#00737f',
    widgetBg: '#f8f8f8',
    widgetBorder: '#e5e5e5',
    shadow: 'rgba(0, 0, 0, 0.16)',
    menuBg: '#ffffff',
    menuFg: '#3b3b3b',
    scrollbar: 'rgba(100, 100, 100, 0.4)',
    scrollbarHover: 'rgba(100, 100, 100, 0.7)',
    error: '#e51400',
    warning: '#9a6e02',
    info: '#1672db',
    success: '#368632',
    badgeBg: '#007f92',
    badgeFg: '#ffffff',
    codeBg: '#f0f0f0',
  },
}

/**
 * Стиль «Досье»: палитра аналитических досье (графит и индиго; страница — фон, карточки — поверхность).
 * Оболочка (заголовок, панели, строка состояния) — цвет страницы, редактор — цвет карточки.
 * Шрифты (Golos Text, JetBrains Mono), скругления и подписи — в styles/dossier.css.
 */
const DOSSIER: Record<ThemeKind, ThemeTokens> = {
  light: {
    bg: '#fbfbfc',
    fg: '#15181d',
    fgMuted: '#646a75',
    border: '#e1e3e8',
    titlebarBg: '#f1f2f4',
    titlebarFg: '#4a505a',
    activityBg: '#f1f2f4',
    activityFg: '#3a40a0',
    activityFgInactive: '#7d838e',
    sidebarBg: '#f1f2f4',
    sidebarFg: '#15181d',
    panelBg: '#f1f2f4',
    statusbarBg: '#f1f2f4',
    statusbarFg: '#4a505a',
    statusbarHover: 'rgba(21, 24, 29, 0.06)',
    tabActiveBg: '#fbfbfc',
    tabActiveFg: '#15181d',
    tabInactiveBg: '#f1f2f4',
    tabInactiveFg: '#646a75',
    tabsBg: '#f1f2f4',
    listHover: 'rgba(58, 64, 160, 0.06)',
    listActive: 'rgba(58, 64, 160, 0.14)',
    listActiveFg: '#15181d',
    listInactive: 'rgba(58, 64, 160, 0.08)',
    inputBg: '#ffffff',
    inputBorder: '#8a909a',
    inputFg: '#15181d',
    inputPlaceholder: '#646a75',
    accent: '#3a40a0',
    accentFg: '#ffffff',
    accentHover: '#30358a',
    button2Bg: '#e6e8ec',
    button2Fg: '#15181d',
    link: '#3a40a0',
    widgetBg: '#fbfbfc',
    widgetBorder: '#e1e3e8',
    shadow: 'rgba(21, 24, 29, 0.14)',
    menuBg: '#fbfbfc',
    menuFg: '#15181d',
    scrollbar: 'rgba(74, 80, 90, 0.28)',
    scrollbarHover: 'rgba(74, 80, 90, 0.5)',
    error: '#cf3a32',
    warning: '#97670c',
    info: '#2974d0',
    success: '#10836f',
    badgeBg: '#3a40a0',
    badgeFg: '#ffffff',
    codeBg: '#eef0f3',
  },
  dark: {
    bg: '#17191c',
    fg: '#eef0f3',
    fgMuted: '#858b95',
    border: '#2a2d33',
    titlebarBg: '#0e1012',
    titlebarFg: '#b8bdc6',
    activityBg: '#0e1012',
    activityFg: '#a5aaf6',
    activityFgInactive: '#858b95',
    sidebarBg: '#0e1012',
    sidebarFg: '#eef0f3',
    panelBg: '#0e1012',
    statusbarBg: '#0e1012',
    statusbarFg: '#b8bdc6',
    statusbarHover: 'rgba(238, 240, 243, 0.08)',
    tabActiveBg: '#17191c',
    tabActiveFg: '#eef0f3',
    tabInactiveBg: '#0e1012',
    tabInactiveFg: '#858b95',
    tabsBg: '#0e1012',
    listHover: 'rgba(165, 170, 246, 0.07)',
    listActive: 'rgba(165, 170, 246, 0.18)',
    listActiveFg: '#ffffff',
    listInactive: 'rgba(165, 170, 246, 0.10)',
    inputBg: '#1d2024',
    inputBorder: '#6c6f74',
    inputFg: '#eef0f3',
    inputPlaceholder: '#858b95',
    accent: '#a5aaf6',
    accentFg: '#0e1012',
    accentHover: '#b9bdf8',
    button2Bg: '#24272c',
    button2Fg: '#eef0f3',
    link: '#a5aaf6',
    widgetBg: '#17191c',
    widgetBorder: '#2a2d33',
    shadow: 'rgba(0, 0, 0, 0.5)',
    menuBg: '#17191c',
    menuFg: '#eef0f3',
    scrollbar: 'rgba(184, 189, 198, 0.22)',
    scrollbarHover: 'rgba(184, 189, 198, 0.4)',
    error: '#e0574e',
    warning: '#d39a33',
    info: '#3987e5',
    success: '#55cfae',
    badgeBg: '#a5aaf6',
    badgeFg: '#0e1012',
    codeBg: '#1f2226',
  },
}

/**
 * Стиль «Лабжурнал»: история и транскрипты как журнал опытов. Светлая — миллиметровка (бумага, чернила,
 * графит; синие чернила — кнопки и ссылки), тёмная — цианотипия (прусская синь, мел, жёлтый карандаш).
 * Сетка, линия полей и шрифты (Literata, Commissioner, Victor Mono) — в styles/journal.css.
 */
const JOURNAL: Record<ThemeKind, ThemeTokens> = {
  light: {
    bg: '#fbfcfa',
    fg: '#1b2a4a',
    fgMuted: '#5a6472',
    border: '#d9e1e8',
    titlebarBg: '#eef2f4',
    titlebarFg: '#2c3b5a',
    activityBg: '#eef2f4',
    activityFg: '#1f4e9a',
    activityFgInactive: '#5a6472',
    sidebarBg: '#eef2f4',
    sidebarFg: '#1b2a4a',
    panelBg: '#eef2f4',
    statusbarBg: '#eef2f4',
    statusbarFg: '#3b4658',
    statusbarHover: 'rgba(27, 42, 74, 0.07)',
    tabActiveBg: '#fbfcfa',
    tabActiveFg: '#1b2a4a',
    tabInactiveBg: '#eef2f4',
    tabInactiveFg: '#5a6472',
    tabsBg: '#eef2f4',
    listHover: 'rgba(31, 78, 154, 0.06)',
    listActive: 'rgba(31, 78, 154, 0.14)',
    listActiveFg: '#1b2a4a',
    listInactive: 'rgba(31, 78, 154, 0.08)',
    inputBg: '#ffffff',
    inputBorder: '#8a96a3',
    inputFg: '#1b2a4a',
    inputPlaceholder: '#6b7583',
    accent: '#1f4e9a',
    accentFg: '#ffffff',
    accentHover: '#183f7d',
    button2Bg: '#e3e9ee',
    button2Fg: '#1b2a4a',
    link: '#1f4e9a',
    widgetBg: '#fbfcfa',
    widgetBorder: '#c9d3dc',
    shadow: 'rgba(27, 42, 74, 0.14)',
    menuBg: '#fbfcfa',
    menuFg: '#1b2a4a',
    scrollbar: 'rgba(27, 42, 74, 0.22)',
    scrollbarHover: 'rgba(27, 42, 74, 0.4)',
    error: '#b42318',
    warning: '#9a5b00',
    info: '#1d6fa5',
    success: '#2e7d46',
    badgeBg: '#1f4e9a',
    badgeFg: '#ffffff',
    codeBg: '#eef2f4',
  },
  dark: {
    bg: '#13304d',
    fg: '#e6eef6',
    fgMuted: '#a7bacd',
    border: '#2a4a6a',
    titlebarBg: '#0f2840',
    titlebarFg: '#c9d7e5',
    activityBg: '#0f2840',
    activityFg: '#f4d27a',
    activityFgInactive: '#8fa6bd',
    sidebarBg: '#0f2840',
    sidebarFg: '#e6eef6',
    panelBg: '#0f2840',
    statusbarBg: '#0f2840',
    statusbarFg: '#c9d7e5',
    statusbarHover: 'rgba(230, 238, 246, 0.08)',
    tabActiveBg: '#13304d',
    tabActiveFg: '#e6eef6',
    tabInactiveBg: '#0f2840',
    tabInactiveFg: '#a7bacd',
    tabsBg: '#0f2840',
    listHover: 'rgba(143, 211, 244, 0.07)',
    listActive: 'rgba(143, 211, 244, 0.16)',
    listActiveFg: '#ffffff',
    listInactive: 'rgba(143, 211, 244, 0.1)',
    inputBg: '#0c2238',
    inputBorder: '#5b7b9a',
    inputFg: '#e6eef6',
    inputPlaceholder: '#93a9be',
    accent: '#f4d27a',
    accentFg: '#13304d',
    accentHover: '#f8dd96',
    button2Bg: '#1d3d5e',
    button2Fg: '#e6eef6',
    link: '#8fd3f4',
    widgetBg: '#13304d',
    widgetBorder: '#2f5275',
    shadow: 'rgba(3, 12, 24, 0.5)',
    menuBg: '#13304d',
    menuFg: '#e6eef6',
    scrollbar: 'rgba(201, 215, 229, 0.22)',
    scrollbarHover: 'rgba(201, 215, 229, 0.4)',
    error: '#ff8a80',
    warning: '#ffb86b',
    info: '#8fd3f4',
    success: '#7fd7a6',
    badgeBg: '#f4d27a',
    badgeFg: '#13304d',
    codeBg: '#0f2840',
  },
}

/**
 * Стиль «Колба»: цвета маскота. Шерсть — панель действий и счётчики, оправа очков — текст, заголовок окна и
 * строка состояния («рамка»), тёмная зелень — главные кнопки; мятный реактив (только «живые» состояния),
 * обводки, скругления по иерархии и шрифты (Onest, Unbounded, Ubuntu Sans Mono) — в styles/flask.css.
 */
const FLASK: Record<ThemeKind, ThemeTokens> = {
  light: {
    bg: '#fbfdfb',
    fg: '#0e2926',
    fgMuted: '#4f6b60',
    border: '#d3e2d6',
    titlebarBg: '#0e2926',
    titlebarFg: '#f3efe4',
    activityBg: '#3cb559',
    activityFg: '#0e2926',
    activityFgInactive: '#1f5a3b',
    sidebarBg: '#edf5ee',
    sidebarFg: '#0e2926',
    panelBg: '#edf5ee',
    statusbarBg: '#0e2926',
    statusbarFg: '#dde9df',
    statusbarHover: 'rgba(243, 239, 228, 0.12)',
    tabActiveBg: '#fbfdfb',
    tabActiveFg: '#0e2926',
    tabInactiveBg: '#edf5ee',
    tabInactiveFg: '#4f6b60',
    tabsBg: '#edf5ee',
    listHover: 'rgba(60, 181, 89, 0.1)',
    listActive: 'rgba(60, 181, 89, 0.24)',
    listActiveFg: '#0e2926',
    listInactive: 'rgba(60, 181, 89, 0.14)',
    inputBg: '#ffffff',
    inputBorder: '#6f8a7e',
    inputFg: '#0e2926',
    inputPlaceholder: '#5c766b',
    accent: '#117046',
    accentFg: '#ffffff',
    accentHover: '#0d5c39',
    button2Bg: '#e2eee4',
    button2Fg: '#0e2926',
    link: '#117046',
    widgetBg: '#fbfdfb',
    widgetBorder: '#0e2926',
    shadow: 'rgba(14, 41, 38, 0.16)',
    menuBg: '#fbfdfb',
    menuFg: '#0e2926',
    scrollbar: 'rgba(14, 41, 38, 0.24)',
    scrollbarHover: 'rgba(14, 41, 38, 0.42)',
    error: '#c0362c',
    warning: '#9a5b00',
    info: '#1f6fb2',
    success: '#24773a',
    badgeBg: '#3cb559',
    badgeFg: '#0e2926',
    codeBg: '#eaf2ec',
  },
  dark: {
    bg: '#17362f',
    fg: '#f1eee3',
    fgMuted: '#a9bdb3',
    border: '#2b5047',
    titlebarBg: '#0a1f1b',
    titlebarFg: '#f1eee3',
    activityBg: '#2e7d46',
    activityFg: '#f3efe4',
    activityFgInactive: '#bcd7c4',
    sidebarBg: '#123029',
    sidebarFg: '#f1eee3',
    panelBg: '#123029',
    statusbarBg: '#0a1f1b',
    statusbarFg: '#d9e6dc',
    statusbarHover: 'rgba(241, 238, 227, 0.1)',
    tabActiveBg: '#17362f',
    tabActiveFg: '#f1eee3',
    tabInactiveBg: '#123029',
    tabInactiveFg: '#a9bdb3',
    tabsBg: '#123029',
    listHover: 'rgba(104, 210, 100, 0.08)',
    listActive: 'rgba(104, 210, 100, 0.2)',
    listActiveFg: '#ffffff',
    listInactive: 'rgba(104, 210, 100, 0.12)',
    inputBg: '#0f2a24',
    inputBorder: '#5f8a7a',
    inputFg: '#f1eee3',
    inputPlaceholder: '#9cb3a8',
    accent: '#68d264',
    accentFg: '#0e2926',
    accentHover: '#7fdc7b',
    button2Bg: '#21463d',
    button2Fg: '#f1eee3',
    link: '#8ee08a',
    widgetBg: '#17362f',
    widgetBorder: '#5d8478',
    shadow: 'rgba(0, 0, 0, 0.45)',
    menuBg: '#17362f',
    menuFg: '#f1eee3',
    scrollbar: 'rgba(241, 238, 227, 0.2)',
    scrollbarHover: 'rgba(241, 238, 227, 0.36)',
    error: '#ff7a6e',
    warning: '#f0b45a',
    info: '#7cc4ff',
    success: '#7ee08a',
    badgeBg: '#68d264',
    badgeFg: '#0e2926',
    codeBg: '#123029',
  },
}

/**
 * Стиль «Пульт»: наблюдение за живыми агентами. Светлая — эмаль RAL 7035 и бакелит, тёмная — ночная смена
 * (сине-серый); главное — сигнальный оранжевый, строка состояния — табло с янтарными цифрами.
 * Лампы статусов, выпуклые кнопки, утопленные поля и шрифты (Geologica, Martian Mono) — в styles/console.css.
 */
const CONSOLE: Record<ThemeKind, ThemeTokens> = {
  light: {
    bg: '#f3f4f1',
    fg: '#2b2622',
    fgMuted: '#4d5559',
    border: '#a9b0ab',
    titlebarBg: '#cbd0cc',
    titlebarFg: '#2b2622',
    activityBg: '#bfc5c0',
    activityFg: '#2b2622',
    activityFgInactive: '#4d5559',
    sidebarBg: '#cbd0cc',
    sidebarFg: '#2b2622',
    panelBg: '#cbd0cc',
    statusbarBg: '#2b2622',
    statusbarFg: '#f5b335',
    statusbarHover: 'rgba(245, 179, 53, 0.14)',
    tabActiveBg: '#f3f4f1',
    tabActiveFg: '#2b2622',
    tabInactiveBg: '#cbd0cc',
    tabInactiveFg: '#4d5559',
    tabsBg: '#cbd0cc',
    listHover: 'rgba(43, 38, 34, 0.07)',
    listActive: 'rgba(234, 116, 36, 0.24)',
    listActiveFg: '#2b2622',
    listInactive: 'rgba(43, 38, 34, 0.1)',
    inputBg: '#f9faf7',
    inputBorder: '#7d8681',
    inputFg: '#2b2622',
    inputPlaceholder: '#5f676a',
    accent: '#ea7424',
    accentFg: '#2b2622',
    accentHover: '#f08a3f',
    button2Bg: '#dfe2dd',
    button2Fg: '#2b2622',
    link: '#1d5fa8',
    widgetBg: '#f3f4f1',
    widgetBorder: '#7d8681',
    shadow: 'rgba(43, 38, 34, 0.22)',
    menuBg: '#f3f4f1',
    menuFg: '#2b2622',
    scrollbar: 'rgba(43, 38, 34, 0.25)',
    scrollbarHover: 'rgba(43, 38, 34, 0.45)',
    error: '#c2321f',
    warning: '#9a6400',
    info: '#1d5fa8',
    success: '#1f7a3a',
    badgeBg: '#2b2622',
    badgeFg: '#f5b335',
    codeBg: '#e6e9e4',
  },
  dark: {
    bg: '#252c31',
    fg: '#dce2e6',
    fgMuted: '#9aa6ae',
    border: '#3a444b',
    titlebarBg: '#1e2428',
    titlebarFg: '#c5cdd2',
    activityBg: '#1a1f23',
    activityFg: '#ff7a2f',
    activityFgInactive: '#8d99a1',
    sidebarBg: '#1e2428',
    sidebarFg: '#dce2e6',
    panelBg: '#1e2428',
    statusbarBg: '#121619',
    statusbarFg: '#f5b335',
    statusbarHover: 'rgba(245, 179, 53, 0.12)',
    tabActiveBg: '#252c31',
    tabActiveFg: '#dce2e6',
    tabInactiveBg: '#1e2428',
    tabInactiveFg: '#9aa6ae',
    tabsBg: '#1e2428',
    listHover: 'rgba(220, 226, 230, 0.06)',
    listActive: 'rgba(255, 122, 47, 0.22)',
    listActiveFg: '#ffffff',
    listInactive: 'rgba(220, 226, 230, 0.09)',
    inputBg: '#181d21',
    inputBorder: '#66727a',
    inputFg: '#dce2e6',
    inputPlaceholder: '#8e9aa2',
    accent: '#ff7a2f',
    accentFg: '#1a1d1f',
    accentHover: '#ff9152',
    button2Bg: '#313a40',
    button2Fg: '#dce2e6',
    link: '#5cc8e6',
    widgetBg: '#252c31',
    widgetBorder: '#4a555d',
    shadow: 'rgba(0, 0, 0, 0.5)',
    menuBg: '#252c31',
    menuFg: '#dce2e6',
    scrollbar: 'rgba(220, 226, 230, 0.2)',
    scrollbarHover: 'rgba(220, 226, 230, 0.36)',
    error: '#ff6b5b',
    warning: '#f2c14e',
    info: '#5cc8e6',
    success: '#4cc26e',
    badgeBg: '#f5b335',
    badgeFg: '#1a1d1f',
    codeBg: '#1e2428',
  },
}

export type StyleId = 'modern' | 'dossier' | 'journal' | 'flask' | 'console'

export const STYLES: Record<StyleId, { label: string; description: string; tokens: Record<ThemeKind, ThemeTokens> }> = {
  modern: { label: 'Modern', description: t('как VS Code, бирюзовый акцент, Segoe UI'), tokens: THEMES },
  dossier: { label: t('Досье'), description: t('графит и индиго, Golos Text и JetBrains Mono, карточки со скруглением'), tokens: DOSSIER },
  journal: {
    label: t('Лабжурнал'),
    description: t('миллиметровка и чернила (тёмная — цианотипия), лента как страница журнала; Literata, Commissioner, Victor Mono'),
    tokens: JOURNAL,
  },
  flask: {
    label: t('Колба'),
    description: t('яркие цвета, реактив для живых состояний; Onest, Unbounded, Ubuntu Sans Mono'),
    tokens: FLASK,
  },
  console: {
    label: t('Пульт'),
    description: t('эмаль и бакелит, лампы статусов, строка состояния — табло; Geologica, Martian Mono'),
    tokens: CONSOLE,
  },
}

export function tokensOf(style: StyleId, kind: ThemeKind): ThemeTokens {
  return (STYLES[style] ?? STYLES.modern).tokens[kind]
}

/** Имя темы Monaco и ключ для сравнения: стиль + светлая/тёмная. */
export function themeId(style: StyleId, kind: ThemeKind): string {
  return `${style}-${kind}`
}

function cssName(key: string): string {
  return '--c-' + key.replace(/[A-Z]/g, (m) => '-' + m.toLowerCase())
}

/** Ставит токены темы CSS-переменными на :root, на <html> — data-theme (светлая/тёмная) и data-style. */
export function applyTheme(style: StyleId, kind: ThemeKind): void {
  const root = document.documentElement
  const tokens = tokensOf(style, kind)
  for (const [k, v] of Object.entries(tokens)) root.style.setProperty(cssName(k), v)
  root.dataset.theme = kind
  root.dataset.style = style
  root.style.colorScheme = kind
}

export function systemTheme(): ThemeKind {
  return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'
}
