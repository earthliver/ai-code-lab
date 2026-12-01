import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { lang } from '@efpat/shared/i18n'
import '@vscode/codicons/dist/codicon.css'
import 'dockview-react/dist/styles/dockview.css'
import './styles/workbench.css'
import './styles/chat.css'
import './styles/history.css'
import './styles/agent.css'
import './styles/git.css'
import './styles/accounts.css'
import './styles/tabs.css'
import './styles/help.css'
// стиль «Досье»: шрифты лежат в сборке (без сети); браузер грузит их, только когда стиль включён
import '@fontsource-variable/golos-text'
import '@fontsource-variable/jetbrains-mono'
import './styles/forge.css'
import './styles/dossier.css'
// «Лабжурнал»: Commissioner (все оси), Literata с оптическими размерами и курсивом, Victor Mono с курсивом
import '@fontsource-variable/commissioner/full'
import '@fontsource-variable/literata/standard'
import '@fontsource-variable/literata/standard-italic'
import '@fontsource-variable/victor-mono/wght'
import '@fontsource-variable/victor-mono/wght-italic'
import './styles/journal.css'
// «Колба»: Onest, Unbounded (крупные заголовки), Ubuntu Sans Mono
import '@fontsource-variable/onest'
import '@fontsource-variable/unbounded'
import '@fontsource-variable/ubuntu-sans-mono/wght'
import '@fontsource-variable/ubuntu-sans-mono/wght-italic'
import './styles/flask.css'
// «Пульт»: Geologica (все оси — острота для заголовков), Martian Mono (ширина и насыщенность)
import '@fontsource-variable/geologica/full'
import '@fontsource-variable/martian-mono/standard'
import './styles/console.css'
import './editors'
import './views'
import { Workbench } from './workbench/Workbench'
import { os } from './platform'

// язык окна (из адреса, см. shared/i18n) — для переносов, проверки орфографии и чтения с экрана
document.documentElement.lang = lang()
// ОС окна — для стилей (место под «светофор» macOS в заголовке и т. п.)
document.documentElement.dataset.os = os()

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <Workbench />
  </StrictMode>,
)
