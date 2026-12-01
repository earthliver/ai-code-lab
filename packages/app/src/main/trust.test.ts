import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { TrustStore } from './trust'

test('TrustStore: доверие наследуется вложенными папками и переживает перезапуск', { skip: process.platform !== 'win32' }, () => {
  const dir = mkdtempSync(join(tmpdir(), 'efpat-trust-'))
  try {
    const t = new TrustStore(dir)
    assert.equal(t.isTrusted('C:\\work\\repo'), false)
    t.trust('C:\\work\\repo')
    assert.equal(t.isTrusted('C:\\work\\repo'), true)
    // вложенная папка наследует доверие, соседняя — нет
    assert.equal(t.isTrusted('C:\\work\\repo\\src\\sub'), true)
    assert.equal(t.isTrusted('C:\\work\\repo2'), false)
    // регистр и завершающий слэш не важны (Windows)
    assert.equal(t.isTrusted('c:\\WORK\\Repo\\'), true)

    // новый экземпляр читает тот же trust.json
    const t2 = new TrustStore(dir)
    assert.equal(t2.isTrusted('C:\\work\\repo\\x'), true)
    t2.untrust('C:\\work\\repo')
    assert.equal(t2.isTrusted('C:\\work\\repo'), false)
    assert.equal(new TrustStore(dir).isTrusted('C:\\work\\repo'), false)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('TrustStore: исключение «!путь» — клон внутри доверенного профиля недоверенный, «Доверять» его снимает', { skip: process.platform !== 'win32' }, () => {
  const dir = mkdtempSync(join(tmpdir(), 'efpat-trust-'))
  try {
    // старый формат файла, как его пишет пользователь руками
    writeFileSync(join(dir, 'trust.json'), JSON.stringify(['C:\\Users\\me']))
    const t = new TrustStore(dir)
    assert.equal(t.isTrusted('C:\\Users\\me\\apps\\own'), true)
    t.deny('C:\\Users\\me\\src\\clone')
    assert.equal(t.isTrusted('C:\\Users\\me\\src\\clone'), false)
    assert.equal(t.isTrusted('C:\\Users\\me\\src\\clone\\deep'), false, 'исключение наследуется вложенными')
    assert.equal(t.isTrusted('C:\\Users\\me\\src\\other'), true)
    // в файле — массив строк, исключение с «!»
    const saved = JSON.parse(readFileSync(join(dir, 'trust.json'), 'utf8')) as string[]
    assert.ok(saved.includes('c:\\users\\me') && saved.includes('!c:\\users\\me\\src\\clone'), JSON.stringify(saved))
    assert.deepEqual(t.list(), ['c:\\users\\me'])

    // переживает перезапуск
    const t2 = new TrustStore(dir)
    assert.equal(t2.isTrusted('C:\\Users\\me\\src\\clone'), false)
    // доверие к вложенной папке клона длиннее исключения — побеждает
    t2.trust('C:\\Users\\me\\src\\clone\\docs')
    assert.equal(t2.isTrusted('C:\\Users\\me\\src\\clone\\docs'), true)
    assert.equal(t2.isTrusted('C:\\Users\\me\\src\\clone'), false)
    // «Доверять папке» на самом клоне снимает исключение, отдельная запись не нужна — его доверяет профиль
    t2.trust('C:\\Users\\me\\src\\clone')
    assert.equal(t2.isTrusted('C:\\Users\\me\\src\\clone'), true)
    const after = JSON.parse(readFileSync(join(dir, 'trust.json'), 'utf8')) as string[]
    assert.ok(!after.some((x) => x.startsWith('!')), JSON.stringify(after))
    assert.ok(!after.includes('c:\\users\\me\\src\\clone'))

    // при равной длине побеждает исключение: доверенную папку можно исключить
    t2.deny('C:\\Users\\me\\apps\\own')
    assert.equal(t2.isTrusted('C:\\Users\\me\\apps\\own'), false)
    // исключение без доверенного предка — просто недоверенная
    t2.deny('D:\\x')
    assert.equal(t2.isTrusted('D:\\x'), false)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('TrustStore в macOS: наследование, соседняя папка, «!путь», регистр — по тому (APFS без учёта регистра)', { skip: process.platform !== 'darwin' }, () => {
  const dir = mkdtempSync(join(tmpdir(), 'efpat-trust-'))
  try {
    const t = new TrustStore(dir)
    t.trust('/Users/me/work/repo')
    assert.equal(t.isTrusted('/Users/me/work/repo/src/sub'), true)
    assert.equal(t.isTrusted('/Users/me/work/repo2'), false)
    assert.equal(t.isTrusted('/users/ME/Work/Repo/'), true, 'APFS по умолчанию регистр не различает')
    // «\\» в POSIX — часть имени: «repo\\..\\x» — папка внутри repo, а не выход из неё
    assert.equal(t.isTrusted('/Users/me/work/repo\\..\\x'), false, 'соседняя папка с похожим именем')
    t.trust('/Users/me')
    t.deny('/Users/me/src/clone')
    assert.equal(t.isTrusted('/Users/me/src/clone/deep'), false)
    assert.equal(t.isTrusted('/Users/me/src/other'), true)
    const t2 = new TrustStore(dir)
    assert.equal(t2.isTrusted('/Users/me/src/clone'), false)
    t2.trust('/Users/me/src/clone')
    assert.equal(t2.isTrusted('/Users/me/src/clone'), true)
    const saved = JSON.parse(readFileSync(join(dir, 'trust.json'), 'utf8')) as string[]
    assert.ok(!saved.some((x) => x.startsWith('!')), JSON.stringify(saved))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
