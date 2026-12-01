import { test } from 'node:test'
import assert from 'node:assert/strict'
import { isExternalDocument, isSecretName, isSecretPath, isViewerFile } from '@efpat/shared/openable'
import { isRunnable, openDecision, showBidi } from './openPolicy'

const WS = ['C:\\work\\proj']

test('F5: исполняемые и запускаемые файлы распознаются', () => {
  for (const f of ['a.exe', 'a.EXE', 'a.lnk', 'a.url', 'a.hta', 'a.scr', 'a.msi', 'a.ps1', 'a.reg', 'a.appref-ms', 'a.settingcontent-ms'])
    assert.equal(isRunnable(`C:\\work\\proj\\${f}`, '', 'win32'), true, f)
  for (const f of ['a.txt', 'a.pdf', 'a.png', 'a.docx', 'Makefile']) assert.equal(isRunnable(`C:\\work\\proj\\${f}`, '', 'win32'), false, f)
  // PATHEXT дополняет список
  assert.equal(isRunnable('C:\\work\\proj\\a.foo', '.COM;.EXE;.FOO', 'win32'), true)
})

test('F5: символы смены направления видны', () => {
  const name = 'photo\u202egpj.exe'
  assert.equal(showBidi(name), 'photo[U+202E]gpj.exe')
  assert.equal(showBidi('обычное имя.txt'), 'обычное имя.txt')
})

test('F5: решение об открытии', () => {
  assert.equal(openDecision('C:\\work\\proj\\report.pdf', WS, '', { platform: 'win32' }), 'open')
  assert.equal(openDecision('C:\\work\\proj\\setup.exe', WS, '', { platform: 'win32' }), 'ask')
  assert.equal(openDecision('C:\\work\\proj\\photo\u202egpj.txt', WS, '', { platform: 'win32' }), 'ask')
  assert.equal(openDecision('C:\\Users\\me\\Downloads\\report.pdf', WS, '', { platform: 'win32' }), 'ask')
  assert.equal(openDecision('\\\\evil\\share\\report.pdf', WS, '', { platform: 'win32' }), 'deny-network')
  assert.equal(openDecision('//evil/share/setup.exe', WS, '', { platform: 'win32' }), 'deny-network')
  assert.equal(openDecision('\\\\?\\UNC\\evil\\share\\a.txt', WS, '', { platform: 'win32' }), 'deny-network')
  // сетевая папка, открытая как рабочая область, — свои файлы открываются
  assert.equal(openDecision('\\\\nas\\team\\doc.pdf', ['\\\\nas\\team'], '', { platform: 'win32' }), 'open')
})

test('F5 в macOS: программы, сценарии, установщики и файлы с правом на запуск — только после вопроса', () => {
  for (const f of ['Tool.app', 'run.command', 'a.sh', 'setup.pkg', 'disk.dmg', 'flow.workflow', 'x.scpt', 'link.webloc', 'p.mobileconfig'])
    assert.equal(isRunnable(`/Users/me/proj/${f}`, '', 'darwin'), true, f)
  for (const f of ['a.txt', 'a.pdf', 'a.png', 'Makefile', 'a.exe']) assert.equal(isRunnable(`/Users/me/proj/${f}`, '', 'darwin'), false, f)
  const ws = ['/Users/me/proj']
  assert.equal(openDecision('/Users/me/proj/report.pdf', ws, '', { platform: 'darwin' }), 'open')
  assert.equal(openDecision('/Users/me/proj/run.command', ws, '', { platform: 'darwin' }), 'ask')
  // без расширения, но с правом на запуск — Finder выполнит его в Терминале
  assert.equal(openDecision('/Users/me/proj/build', ws, '', { platform: 'darwin', executable: true }), 'ask')
  assert.equal(openDecision('/Users/me/Downloads/report.pdf', ws, '', { platform: 'darwin' }), 'ask')
})

test('F5: по ссылке из недоверенного текста без вопроса — только то, что внешняя программа лишь показывает', () => {
  // документы Office здесь — как при настройке «Открывать без вопроса»; правило для них — в отдельном тесте ниже
  const link = (name: string) => openDecision(`C:\\work\\proj\\docs\\${name}`, WS, '', { platform: 'win32', untrusted: true, office: { mode: 'open', trusted: false } })
  // документы без макросов, архивы, картинки, текст
  for (const f of ['report.docx', 'table.xlsx', 'deck.pptx', 'scan.pdf', 'pic.png', 'data.zip', 'notes.md', 'config.json', 'App.tsx'])
    assert.equal(link(f), 'open', f)
  // макросы и старые двоичные форматы, показ слайдов, письма, таблицы с формулами, страницы и разметка, сценарии,
  // подключения, незнакомое
  for (const f of ['macro.docm', 'macro.xlsm', 'deck.pptm', 'show.ppsx', 'old.doc', 'old.xls', 'letter.rtf', 'mail.msg', 'mail.eml', 'data.csv', 'page.html', 'pic.svg', 'feed.xml', 'run.py', 'run.sh', 'app.mjs', 'Panel.jsx', 'host.rdp', 'query.iqy', 'thing.xyz', 'Makefile'])
    assert.equal(link(f), 'ask', f)
  // файл с секретом в имени — после вопроса, хотя его тип «только показывают» (без правила о секретах открылся бы)
  for (const f of ['secrets.json', 'credentials.yml', '.env.backup.txt', 'prod.env.json']) {
    assert.equal(isViewerFile(f), true, f)
    assert.equal(link(f), 'ask', f)
  }
  // и файл из папки с ключами, как бы он ни назывался
  for (const f of ['.ssh\\hosts.txt', '.aws\\config.json', '.docker\\config.json', '.claude\\secrets\\notes.md', '.gnupg\\readme.txt']) {
    assert.equal(isViewerFile(f), true, f)
    assert.equal(link(f), 'ask', f)
  }
  // тот же файл, открытый человеком из проводника (не по ссылке), — как раньше
  assert.equal(openDecision('C:\\work\\proj\\docs\\run.py', WS, '', { platform: 'win32' }), 'open')
  assert.equal(openDecision('C:\\work\\proj\\docs\\show.ppsx', WS, '', { platform: 'win32' }), 'open')
  // сетевой путь и файл вне рабочей области — прежние правила сильнее
  assert.equal(openDecision('\\\\evil\\share\\report.docx', WS, '', { platform: 'win32', untrusted: true }), 'deny-network')
  assert.equal(openDecision('C:\\Users\\me\\Downloads\\report.docx', WS, '', { platform: 'win32', untrusted: true }), 'ask')
})

test('документ, который вкладка не покажет, идёт во внешнюю программу: без макросов — сразу, прочие — после вопроса', () => {
  for (const f of ['a.docx', 'a.XLSX', 'a.pptx', 'a.zip', 'a.mp4']) {
    assert.equal(isExternalDocument(`C:\\work\\proj\\${f}`), true, f)
    assert.equal(isViewerFile(`C:\\work\\proj\\${f}`), true, f)
  }
  // старые форматы Office, макросы, показ слайдов, письма: место — внешняя программа, но main сначала спросит
  for (const f of ['a.doc', 'a.XLS', 'a.docm', 'a.xlsm', 'a.ppsx', 'a.rtf', 'a.msg']) {
    assert.equal(isExternalDocument(`C:\\work\\proj\\${f}`), true, f)
    assert.equal(isViewerFile(`C:\\work\\proj\\${f}`), false, f)
    assert.equal(openDecision(`C:\\work\\proj\\${f}`, WS, '', { platform: 'win32', untrusted: true }), 'ask', f)
  }
  for (const f of ['a.md', 'a.pdf', 'a.png', 'a.ts', 'a.csv', 'a.html', 'a.exe', 'README']) assert.equal(isExternalDocument(`C:/work/proj/${f}`), false, f)
})

test('файл с секретом узнаётся по имени и по папке', () => {
  for (const n of ['.env', '.ENV.local', 'app.env', 'prod.env.bak', '.env~', '.envrc', 'id_ed25519', 'id_rsa.pub', 'Server.PEM', '_netrc', '.pypirc', '.htpasswd', '.git-credentials', '.pgpass', 'vault.kdbx', 'release.jks', 'jira.pat', 'gitlab.token', 'db.password', 'gitlab-token.dpapi', 'secrets.json', 'Credentials', 'secret.yaml'])
    assert.equal(isSecretName(n), true, n)
  for (const n of ['environment.md', 'env.d.ts', 'vite-env.d.ts', 'keynote.pdf', 'token.ts', 'passwords.md', 'secrets.md', 'patch.diff', 'README']) assert.equal(isSecretName(n), false, n)
  // Windows откроет тот же файл: поток NTFS и точки с пробелами в конце имени запрет не обходят
  for (const n of ['.env::$DATA', 'id_rsa.', 'server.pem ', 'id_rsa:x.md']) assert.equal(isSecretName(n), true, n)

  for (const p of ['C:\\Users\\me\\.ssh\\known_hosts', 'C:/Users/me/.aws/config', 'C:\\Users\\me\\.azure\\msal.json', 'D:\\work\\.claude\\secrets\\keys.md', 'C:\\Users\\me\\.gnupg\\note.txt', 'C:\\Users\\me\\.SSH::$INDEX_ALLOCATION\\config', 'C:\\work\\proj\\.env'])
    assert.equal(isSecretPath(p), true, p)
  // сама папка — не секрет; `secrets` без `.claude` над ней и `.claude` без `secrets` — тоже
  for (const p of ['C:\\Users\\me\\.ssh', 'C:\\work\\secrets\\plan.md', 'C:\\Users\\me\\.claude\\rules\\notes.md', 'C:\\work\\proj\\docs\\ssh.md']) assert.equal(isSecretPath(p), false, p)
})

test('документ Office по ссылке: по умолчанию всегда с вопросом, в настройках — только в недоверенной папке или без вопроса', () => {
  const doc = 'C:\\work\\proj\\docs\\report.docx'
  const link = (mode: 'ask' | 'untrusted' | 'open', trusted: boolean, path = doc) => openDecision(path, WS, '', { platform: 'win32', untrusted: true, office: { mode, trusted } })
  // по умолчанию — вопрос, даже в доверенной папке
  assert.equal(openDecision(doc, WS, '', { platform: 'win32', untrusted: true }), 'ask')
  assert.equal(link('ask', true), 'ask')
  assert.equal(link('untrusted', false), 'ask')
  assert.equal(link('untrusted', true), 'open')
  assert.equal(link('open', false), 'open')
  for (const f of ['a.xlsx', 'a.pptx', 'a.vsdx', 'a.odt']) assert.equal(link('ask', true, `C:\\work\\proj\\${f}`), 'ask', f)
  // архив, PDF, картинка — правило Office их не касается
  for (const f of ['a.zip', 'a.pdf', 'a.png', 'a.mp4']) assert.equal(link('ask', true, `C:\\work\\proj\\${f}`), 'open', f)
  // человек из проводника — как раньше, без вопроса
  assert.equal(openDecision(doc, WS, '', { platform: 'win32', office: { mode: 'ask', trusted: false } }), 'open')
  // «без вопроса» не снимает прочих правил: секрет, вне рабочей области, сетевой путь
  assert.equal(link('open', true, 'C:\\work\\proj\\.aws\\keys.xlsx'), 'ask')
  assert.equal(link('open', true, 'C:\\Users\\me\\Downloads\\report.docx'), 'ask')
  assert.equal(link('open', true, '\\\\evil\\share\\report.docx'), 'deny-network')
})
