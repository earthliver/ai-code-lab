import { test } from 'node:test'
import assert from 'node:assert/strict'
import { cspForFile, isDeniedName, previewCsp, STRICT_CSP, withPicker } from './previewPolicy'

test('выбор элемента: скрипт — перед последним </body>, без него — в конец; остальное не меняется', () => {
  const html = '<html><body><p>a</p></BODY></html>'
  const out = withPicker(html)
  assert.ok(out.startsWith('<html><body><p>a</p><script>(function(){'))
  assert.ok(out.endsWith('</script></BODY></html>'))
  assert.ok(out.includes("parent.postMessage({efpatPick:1"))
  const bare = withPicker('<p>x</p>')
  assert.ok(bare.startsWith('<p>x</p><script>') && bare.endsWith('</script>'))
})

test('F4: CSP HTML-превью запирает object/base/form, внешнее — только по галочке', () => {
  const closed = previewCsp(false, 'app://efpat')
  assert.match(closed, /object-src 'none'/)
  assert.match(closed, /base-uri 'none'/)
  assert.match(closed, /form-action 'none'/)
  assert.match(closed, /frame-ancestors app:\/\/efpat/)
  assert.ok(!closed.includes('https:'), 'без галочки внешних адресов быть не должно')
  const open = previewCsp(true, 'app://efpat')
  assert.match(open, /connect-src efpat-preview: https:/)
})

test('F4: не-HTML документ (svg/xml) получает строгий CSP без скриптов', () => {
  assert.match(STRICT_CSP, /default-src 'none'/)
  assert.match(STRICT_CSP, /(^|; )sandbox($|;)/)
  assert.equal(cspForFile('C:/r/pic.svg', false, 'app://efpat'), STRICT_CSP)
  assert.equal(cspForFile('C:/r/data.xml', false, 'app://efpat'), STRICT_CSP)
  // html — свой CSP, прочее (картинки, css, js как подресурсы) — без CSP
  assert.ok(cspForFile('C:/r/report.html', false, 'app://efpat')?.includes('frame-ancestors'))
  assert.equal(cspForFile('C:/r/logo.png', false, 'app://efpat'), null)
  assert.equal(cspForFile('C:/r/app.js', false, 'app://efpat'), null)
})

test('F4: протокол превью не отдаёт секретные файлы рядом с просматриваемым', () => {
  for (const n of ['.env', '.env.local', '.credentials.json', '.npmrc', '.netrc', 'id_rsa', 'id_ed25519.pub', 'server.pem', 'private.key', 'cert.pfx']) {
    assert.ok(isDeniedName(n), `должно быть запрещено: ${n}`)
  }
  for (const n of ['report.html', 'logo.png', 'notes.md', 'environment.txt', 'keynote.pdf']) {
    assert.ok(!isDeniedName(n), `не должно быть запрещено: ${n}`)
  }
})
