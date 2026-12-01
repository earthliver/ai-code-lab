import { test } from 'node:test'
import assert from 'node:assert/strict'
import { DEFAULT_SETTINGS, deepMerge, normalizeSettings } from './settings'
import { applyProxyEnv, bypassesProxy, chromiumBypassRules, effectiveProxy, noProxyFromWindows, parseScutilProxy, proxyFromResolve } from './proxy'
import { keyHint, redactSecrets } from './redact'

test('normalizeSettings: пустой ввод даёт значения по умолчанию', () => {
  const { settings, problems } = normalizeSettings(undefined)
  assert.deepEqual(settings, DEFAULT_SETTINGS)
  assert.deepEqual(problems, [])
})

test('normalizeSettings: чужие модули и разделы (файл из Efpat AI Code Lab) отбрасываются, остальное сохраняется', () => {
  const { settings, problems } = normalizeSettings({
    theme: 'light',
    modules: { stats: { enabled: false }, lab: { enabled: false }, anonymizer: { enabled: true, images: 'block' } },
    lab: { peopleSource: 'jira' },
    window: { closeToTray: true },
  })
  assert.deepEqual(problems, [])
  assert.equal(settings.theme, 'light')
  assert.equal(settings.modules.stats.enabled, false)
  assert.ok(!('anonymizer' in settings.modules) && !('lab' in settings.modules))
  assert.ok(!('lab' in settings) && !('window' in settings))
})

test('normalizeSettings: битый раздел заменяется, остальные сохраняются', () => {
  const { settings, problems } = normalizeSettings({ theme: 'light', editor: { fontSize: 'огромный' } })
  assert.equal(settings.theme, 'light')
  assert.deepEqual(settings.editor, DEFAULT_SETTINGS.editor)
  assert.deepEqual(problems, ['editor'])
})

test('normalizeSettings: старый файл без style — «modern», неизвестный стиль заменяется', () => {
  assert.equal(normalizeSettings({ theme: 'dark' }).settings.style, 'modern')
  for (const style of ['dossier', 'journal', 'flask', 'console'] as const) {
    assert.equal(normalizeSettings({ style }).settings.style, style)
  }
  const bad = normalizeSettings({ style: 'neon' })
  assert.equal(bad.settings.style, 'modern')
  assert.deepEqual(bad.problems, ['style'])
})

test('deepMerge: вложенные объекты сливаются, массивы заменяются', () => {
  const merged = deepMerge({ a: { b: 1, c: 2 }, list: [1, 2] }, { a: { c: 3 }, list: [9] })
  assert.deepEqual(merged, { a: { b: 1, c: 3 }, list: [9] })
})

test('parseScutilProxy: системный прокси macOS и исключения в формате NO_PROXY', () => {
  const out = [
    '<dictionary> {',
    '  ExceptionsList : <array> {',
    '    0 : *.local',
    '    1 : *.example.com',
    '    2 : localhost',
    '  }',
    '  FTPPassive : 1',
    '  HTTPEnable : 1',
    '  HTTPPort : 8080',
    '  HTTPProxy : proxy.example.com',
    '  HTTPSEnable : 1',
    '  HTTPSPort : 8443',
    '  HTTPSProxy : secure.example.com',
    '}',
  ].join('\n')
  assert.deepEqual(parseScutilProxy(out), { url: 'http://secure.example.com:8443', noProxy: '.local,.example.com,localhost' })
  // HTTPS выключен — берётся HTTP; ничего не включено (или только PAC) — напрямую
  assert.equal(parseScutilProxy(out.replace('HTTPSEnable : 1', 'HTTPSEnable : 0')).url, 'http://proxy.example.com:8080')
  assert.equal(parseScutilProxy('<dictionary> {\n  ProxyAutoConfigEnable : 1\n}').url, null)
  // чужое в имени хоста не пропускается
  assert.equal(parseScutilProxy('  HTTPSEnable : 1\n  HTTPSProxy : evil host;rm\n').url, null)
})

test('effectiveProxy: из окружения, с исключениями и локальными адресами', () => {
  const eff = effectiveProxy({ mode: 'env', bypass: ['*.corp'] }, { HTTPS_PROXY: 'http://proxy.example.com:8080', NO_PROXY: 'jira.example.com,.example.com' })
  assert.equal(eff.url, 'http://proxy.example.com:8080')
  assert.ok(eff.noProxy.includes('.example.com'))
  assert.ok(eff.noProxy.includes('127.0.0.1'))
  assert.equal(effectiveProxy({ mode: 'direct', bypass: [] }, { HTTPS_PROXY: 'http://x:1' }).url, null)
})

test('chromiumBypassRules: .домен превращается в *.домен', () => {
  assert.equal(chromiumBypassRules('.example.com,localhost'), '<local>;*.example.com;localhost')
})

test('системный прокси: ответ resolveProxy и исключения Windows', () => {
  assert.equal(proxyFromResolve('PROXY proxy.example.com:8080; DIRECT'), 'http://proxy.example.com:8080')
  // так отвечает Chromium 44 (проба 27.11: PAC и fixed_servers) — без пробела после «;»
  assert.equal(proxyFromResolve('PROXY proxy.example.com:8080;DIRECT'), 'http://proxy.example.com:8080')
  assert.equal(proxyFromResolve('HTTPS secure.example:443'), 'https://secure.example:443')
  assert.equal(proxyFromResolve('SOCKS5 s:1080; PROXY p:3128'), 'http://p:3128')
  assert.equal(proxyFromResolve('DIRECT'), null)
  assert.equal(proxyFromResolve('DIRECT; PROXY p:1'), null)
  assert.equal(proxyFromResolve('SOCKS5 s:1080'), null)
  assert.equal(proxyFromResolve(''), null)
  assert.deepEqual(noProxyFromWindows('<local>;*.example.com;jira.local;10.*;192.168.1.5;*example.org'), ['.example.com', 'jira.local', '192.168.1.5'])
  assert.deepEqual(noProxyFromWindows(''), [])
})

test('bypassesProxy: правила NO_PROXY', () => {
  assert.ok(bypassesProxy('jira.example.com', '.example.com'))
  assert.ok(bypassesProxy('example.com', '.example.com'))
  assert.ok(!bypassesProxy('api.anthropic.com', '.example.com,localhost'))
})

test('applyProxyEnv: выставляет и снимает переменные в обоих регистрах', () => {
  const env: Record<string, string | undefined> = { https_proxy: 'old', OTHER: '1' }
  applyProxyEnv(env, { url: 'http://p:1', noProxy: 'a,b' })
  assert.equal(env.HTTPS_PROXY, 'http://p:1')
  assert.equal(env.https_proxy, 'http://p:1')
  assert.equal(env.NO_PROXY, 'a,b')
  applyProxyEnv(env, { url: null, noProxy: '' })
  assert.equal(env.HTTPS_PROXY, undefined)
  assert.equal(env.OTHER, '1')
})

test('redactSecrets: ключи, токены и пароли в URL', () => {
  const s = redactSecrets(
    'key sk-ant-api03-ABCDEFGHIJKLMNOP and sk-proj-abcdefghijklmnopqrstu Bearer abc.def.ghi123456789 http://user:pass@host:8080 {"accessToken":"xyz"}',
  )
  assert.ok(!s.includes('ABCDEFGHIJ'))
  assert.ok(!s.includes('abcdefghijklmnopq'))
  assert.ok(!s.includes('abc.def.ghi123456789'))
  assert.ok(!s.includes(':pass@'))
  assert.ok(!s.includes('xyz'))
})

test('redactSecrets: токены Git-серверов (GitHub, GitLab, заголовок PRIVATE-TOKEN)', () => {
  const s = redactSecrets(
    'ghp_ABCDEFGHIJKLMNOPQRSTUV1234 github_pat_11ABCDEFG0123456789_abcdefghijklmnop glpat-abcdefghijklmnop1234 gldt-qrstuvwxyz0123456789 glrt-ZYXWVUTSRQPONMLK9876 PRIVATE-TOKEN: shortsecret1 "PRIVATE-TOKEN":"jsonsecret2"',
  )
  for (const leak of ['ABCDEFGHIJKLMNOPQRSTUV', '11ABCDEFG0123456789', 'abcdefghijklmnop1234', 'qrstuvwxyz0123456789', 'ZYXWVUTSRQPONMLK9876', 'shortsecret1', 'jsonsecret2']) assert.ok(!s.includes(leak), `${leak} → ${s}`)
  assert.match(s, /github_pat_\*\*\*/)
  assert.match(s, /gldt-\*\*\*/)
})

test('keyHint: начало и конец ключа', () => {
  assert.equal(keyHint('sk-ant-api03-1234567890abcd'), 'sk-ant…abcd')
  assert.equal(keyHint('short'), '***')
})

test('parseUnifiedPatch: куски GitLab/GitHub, заголовки и хвост пропускаются', async () => {
  const { parseUnifiedPatch } = await import('./unifiedPatch')
  const h = parseUnifiedPatch('diff --git a/x b/x\n--- a/x\n+++ b/x\n@@ -1,3 +1,4 @@\n import x\n-const a = 1\n+const a = 2\n+export {}\n console.log(a)\n@@ -10 +11,0 @@ fn()\n-gone\n\ No newline at end of file\n')
  assert.equal(h.length, 2)
  assert.deepEqual(h[0], { oldStart: 1, newStart: 1, lines: [' import x', '-const a = 1', '+const a = 2', '+export {}', ' console.log(a)'] })
  assert.deepEqual(h[1]!.lines, ['-gone', '\ No newline at end of file'])
  assert.equal(h[1]!.newStart, 11)
})
