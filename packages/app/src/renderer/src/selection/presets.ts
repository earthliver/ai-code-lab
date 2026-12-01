// Встроенные запросы к выделенному: общие и для функциональных спецификаций. Подпись — строка интерфейса (t()),
// задание — текст модели на языке окна (как у ✨ сообщения коммита). Меню собирается из разделов (`layout.ts`): пункт
// со ссылкой на встроенный берёт отсюда название и текст, пока их не переписали в редакторе запросов.
import { lang, t } from '@efpat/shared/i18n'

export interface SelectionPreset {
  id: string
  /** подпись в меню (на языке окна) */
  label: string
  /** задание модели (на языке окна) */
  text: string
  /** просьба поправить файл (агенту — заменить только выделенные строки) */
  edits: boolean
  /** только агенту, который видит файл целиком (сверка с остальным документом) */
  needsFile?: boolean
  icon: string
  /** подпись группы в меню — раздел; у встроенных здесь — раздел исходного меню (`general`, `spec`) */
  group: string
  /** встроенный запрос, на котором основан пункт меню */
  ref?: string
}

const RU: Record<string, string> = {
  explain: 'Объясни простыми словами, что здесь написано (или что делает этот код) и зачем. Неочевидные места отметь отдельно.', // i18n-ignore
  improve: 'Улучши формулировку: яснее, короче, без двусмысленностей, в том же стиле и тех же терминах. Смысл, требования и структуру не меняй.', // i18n-ignore
  shorten: 'Сократи и упрости текст: убери повторы и воду, сохрани все требования, условия и факты.', // i18n-ignore
  translate: 'Переведи фрагмент: русский — на английский, английский — на русский. Термины переводи единообразно, разметку и код сохрани. Ответь только переводом.', // i18n-ignore
  review: 'Проверь фрагмент как требование функциональной спецификации: полнота (участники, условие запуска, предусловия, основной и альтернативные сценарии, ошибки, данные), однозначность, проверяемость, противоречия. Дай список замечаний: строка, что не так, как исправить.', // i18n-ignore
  questions: 'Составь список открытых вопросов к заказчику по этому фрагменту: что не определено, где возможны разные толкования, каких данных или правил не хватает. Сгруппируй по темам.', // i18n-ignore
  acceptance: 'Сформулируй критерии приёмки по этому фрагменту в формате «Дано / Когда / Тогда» (Given / When / Then). Покрой основной сценарий, альтернативы и ошибки.', // i18n-ignore
  tests: 'Составь тест-кейсы по этому фрагменту таблицей: ID, название, предусловия, шаги, ожидаемый результат, тип (позитивный, негативный, граничный).', // i18n-ignore
  story: 'Перепиши фрагмент как user story («Как <роль>, я хочу <действие>, чтобы <ценность>») с критериями приёмки, а если это процесс — как use case: участники, предусловия, основной поток, альтернативные потоки, постусловия.', // i18n-ignore
  mermaid: 'Построй по фрагменту диаграмму Mermaid — последовательности, процесса (flowchart) или состояний, что подходит лучше. Ответь блоком ```mermaid и коротко перечисли допущения.', // i18n-ignore
  plantuml: 'Построй по фрагменту диаграмму PlantUML — последовательности, активности, состояний, компонентов или классов, что подходит лучше. Ответь блоком ```plantuml от @startuml до @enduml и коротко перечисли допущения.', // i18n-ignore
  fields: 'Выпиши из фрагмента сущности и поля таблицей: поле, тип, обязательность, формат или допустимые значения, правила проверки, источник. Чего не хватает — отметь «не определено».', // i18n-ignore
  consistency: 'Сверь фрагмент с остальным документом: противоречия, расхождения в терминах, ссылки на несуществующие разделы, требования, которые здесь нарушены. Укажи строки.', // i18n-ignore
}

const EN: Record<string, string> = {
  explain: 'Explain in plain words what this says (or what this code does) and why. Point out anything that is not obvious.',
  improve: 'Improve the wording: clearer, shorter, unambiguous, in the same style and terms. Do not change the meaning, the requirements or the structure.',
  shorten: 'Shorten and simplify the text: remove repetition and filler, keep every requirement, condition and fact.',
  translate: 'Translate the fragment: Russian into English, English into Russian. Translate terms consistently, keep markup and code. Answer with the translation only.',
  review: 'Review the fragment as a functional specification requirement: completeness (actors, trigger, preconditions, main and alternative flows, errors, data), clarity, testability, contradictions. List the issues: line, what is wrong, how to fix it.',
  questions: 'List the open questions for the customer about this fragment: what is undefined, what can be read in different ways, which data or rules are missing. Group them by topic.',
  acceptance: 'Write acceptance criteria for this fragment as Given / When / Then. Cover the main flow, the alternatives and the errors.',
  tests: 'Write test cases for this fragment as a table: ID, title, preconditions, steps, expected result, type (positive, negative, boundary).',
  story: 'Rewrite the fragment as a user story ("As a <role>, I want <action> so that <value>") with acceptance criteria, or, if it is a process, as a use case: actors, preconditions, main flow, alternative flows, postconditions.',
  mermaid: 'Draw a Mermaid diagram from the fragment: sequence, flowchart or state diagram, whichever fits best. Answer with a ```mermaid block and briefly list your assumptions.',
  plantuml: 'Draw a PlantUML diagram from the fragment: sequence, activity, state, component or class diagram, whichever fits best. Answer with a ```plantuml block from @startuml to @enduml and briefly list your assumptions.',
  fields: 'Extract the entities and fields from the fragment as a table: field, type, required, format or allowed values, validation rules, source. Mark anything missing as "not defined".',
  consistency: 'Check the fragment against the rest of the document: contradictions, inconsistent terms, references to sections that do not exist, requirements broken here. Give the lines.',
}

/** Встроенные запросы на языке окна, в порядке меню. */
export function builtinPresets(): SelectionPreset[] {
  const text = lang() === 'en' ? EN : RU
  const p = (id: string, label: string, icon: string, group: SelectionPreset['group'], edits = false, needsFile = false): SelectionPreset => ({
    id,
    label,
    text: text[id]!,
    edits,
    icon,
    group,
    ...(needsFile ? { needsFile } : {}),
  })
  return [
    p('explain', t('Объяснить'), 'question', 'general'),
    p('improve', t('Улучшить формулировку'), 'edit', 'general', true),
    p('shorten', t('Сократить и упростить'), 'fold', 'general', true),
    p('translate', t('Перевести RU ↔ EN'), 'globe', 'general'),
    p('review', t('Проверить требование'), 'checklist', 'spec'),
    p('questions', t('Вопросы к заказчику'), 'comment-unresolved', 'spec'),
    p('acceptance', t('Критерии приёмки (Given / When / Then)'), 'pass', 'spec'),
    p('tests', t('Тест-кейсы'), 'beaker', 'spec'),
    p('story', t('Переписать как user story или use case'), 'person', 'spec'),
    p('mermaid', t('Диаграмма Mermaid'), 'type-hierarchy', 'spec'),
    p('plantuml', t('Диаграмма PlantUML'), 'type-hierarchy-sub', 'spec'),
    p('fields', t('Таблица полей и проверок'), 'table', 'spec'),
    p('consistency', t('Сверить с остальным документом'), 'references', 'spec', false, true),
  ]
}

/** Тексты обоих языков — для проверки, что у каждого запроса они есть (presets.test.ts). */
export const PRESET_TEXTS = { ru: RU, en: EN }
