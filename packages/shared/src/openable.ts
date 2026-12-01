// Какие файлы внешняя программа только показывает. Нужен там, где открыть файл просит не сам человек из проводника, а
// ссылка в ответе модели или в чужом документе: такой текст недоверенный, и одним щелчком по нему ничего исполняться
// не должно. Список — белый: всё, чего в нём нет, открывается внешней программой только после вопроса (main).

/** Документы без макросов, архивы, звук и видео: вкладка приложения их не покажет, внешняя программа — покажет. */
const DOCUMENTS = 'docx xlsx pptx vsdx odt ods odp zip 7z rar gz tar mp3 wav ogg m4a mp4 mkv mov avi webm'.split(' ')

/**
 * Всё, что внешняя программа только показывает: документы выше плюс PDF, картинки и текст с исходниками, у которых
 * обработчик по умолчанию — просмотрщик или редактор. Нарочно нет: форматов с макросами и старых двоичных (docm, xlsm,
 * pptm, doc, xls, ppt, rtf — в них бывают макросы и внедрённые объекты), показа слайдов (ppsx — запускается сразу, без
 * окна редактора), писем и заметок (msg, eml, one), таблиц csv (формулы), страниц и разметки (html, svg, xml — их
 * открывает браузер или Office), сценариев, которые обработчик запускает или подключает (py, sh, js, rdp, iqy…), и jsx
 * (у кого стоят программы Adobe, это их сценарий).
 */
const VIEWER_EXT = new Set([
  ...DOCUMENTS,
  ...'pdf png jpg jpeg gif webp bmp'.split(' '),
  ...'txt md markdown log json jsonc yaml yml toml ini css scss less ts tsx java kt cs go rs c h cpp hpp sql'.split(' '),
])
/**
 * Документы, которые вкладка тоже не покажет, но внешняя программа может не только показать: старые форматы Office и
 * форматы с макросами, показ слайдов, письма. Их место — тоже внешняя программа, только main сначала спросит.
 */
const DOCUMENTS_ASK = 'doc docm xls xlsm xlsb ppt pptm pps ppsx rtf vsd mpp msg eml'.split(' ')
const EXTERNAL_DOC = new Set([...DOCUMENTS, ...DOCUMENTS_ASK])
/**
 * Документы Office без макросов: внешняя программа их показывает, но может и сама сходить в сеть — за внешним шаблоном,
 * связанным файлом, картинкой по ссылке. У файла из клонированного репозитория нет отметки «из интернета», и защищённого
 * просмотра не будет. Поэтому по ссылке из недоверенного текста — с вопросом, как выбрано в настройке `chat.officeLinks`.
 */
const OFFICE = new Set('docx xlsx pptx vsdx odt ods odp'.split(' '))

/** Части пути: косая любая. */
const parts = (path: string): string[] => path.split(/[\\/]+/).filter(Boolean)

function extOf(path: string): string {
  const name = parts(path).pop() ?? ''
  const dot = name.lastIndexOf('.')
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : ''
}

/** Файл, который внешняя программа только показывает (по расширению). */
export function isViewerFile(path: string): boolean {
  return VIEWER_EXT.has(extOf(path))
}

/** Документ Office без макросов (Word, Excel, PowerPoint, Visio, OpenDocument). */
export function isOfficeDocument(path: string): boolean {
  return OFFICE.has(extOf(path))
}

/**
 * Документ, который вкладка приложения не покажет, — его место во внешней программе: Word, Excel, архив, видео, письмо.
 * Откроется ли он без вопроса, решает `isViewerFile`.
 */
export function isExternalDocument(path: string): boolean {
  return EXTERNAL_DOC.has(extOf(path))
}

/**
 * Имя, каким его откроет Windows: без потока NTFS (`.env::$DATA` — тот же `.env`, `.ssh::$INDEX_ALLOCATION` — та же
 * папка) и без точек и пробелов в конце (`id_rsa.` — тот же `id_rsa`). Иначе запрет по имени обходился бы приписью.
 */
function winName(name: string): string {
  const colon = name.indexOf(':')
  return (colon < 0 ? name : name.slice(0, colon)).replace(/[. ]+$/, '').toLowerCase()
}

/**
 * Файл, в имени которого обычно лежит секрет: окружение, ключи, сертификаты, сохранённые входы. Тот же список
 * закрывает такие файлы от страницы превью (main/previewPolicy.ts); по ссылке из недоверенного текста их открывают
 * только после вопроса. Проверка по имени: ярлык, ссылку NTFS и короткое имя 8.3 (`ENV~1`) она не узнаёт.
 */
const SECRET_NAME =
  /^(\.envrc|\.credentials\.json|\.npmrc|\.pypirc|[._]netrc|\.git-credentials|\.pgpass|\.htpasswd|id_[a-z0-9]+(\.pub)?|(secrets?|credentials?)(\.(json|ya?ml|toml|ini|txt|xml|properties))?)$/
/** `.env` частью имени: `.env`, `.env.local`, `prod.env`, `prod.env.bak`, `.env~` — но не `env.d.ts` и не `environment.md` */
const SECRET_ENV = /\.env([.~]|$)/
const SECRET_EXT = /\.(pem|key|pfx|p12|ppk|asc|gpg|jks|keystore|kdbx|password|pat|token|dpapi)$/
/** Папки, где лежат ключи и входы: `~\.ssh`, `~\.aws`, папка секретов по политике компании. */
const SECRET_DIR = new Set(['.ssh', '.aws', '.gnupg', '.kube', '.docker', '.azure'])

/** `name` — уже после `winName` */
const secretName = (name: string): boolean => SECRET_NAME.test(name) || SECRET_ENV.test(name) || SECRET_EXT.test(name)

export function isSecretName(name: string): boolean {
  return secretName(winName(name))
}

/** То же по полному пути: имя файла или папка над ним (`.ssh`, `.aws`, `.claude\secrets`…). */
export function isSecretPath(path: string): boolean {
  const names = parts(path).map(winName)
  if (secretName(names.pop() ?? '')) return true
  return names.some((dir, i) => SECRET_DIR.has(dir) || (dir === 'secrets' && names[i - 1] === '.claude'))
}
