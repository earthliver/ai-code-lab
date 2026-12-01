/**
 * Английский словарь: русская строка → английская. Разбит по областям, чтобы правки разных частей приложения
 * не пересекались; ключ, встречающийся в нескольких файлах, должен переводиться одинаково (i18n.test.ts).
 */
import core from './core'
import workbench from './workbench'
import editors from './editors'
import chat from './chat'
import history from './history'
import gitagent from './gitagent'
import modules from './modules'
import forge from './forge'
import stats from './stats'

export const EN_PARTS: Record<string, Record<string, string>> = { core, workbench, editors, chat, history, gitagent, modules, forge, stats }

const EN: Record<string, string> = Object.assign({}, core, workbench, editors, chat, history, gitagent, modules, forge, stats)
export default EN
