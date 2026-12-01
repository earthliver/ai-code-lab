import { test } from 'node:test'
import assert from 'node:assert/strict'
import net from 'node:net'
import { probe, vpnTarget, VpnMonitor, type ProbeResult } from './vpn'

const base = { required: true, host: '', port: 389, intervalSec: 15 }

test('VPN: хост проверки — из настроек, иначе USERDNSDOMAIN; пусто — «не задан»', async () => {
  assert.deepEqual(vpnTarget(base, { USERDNSDOMAIN: 'CORP.EXAMPLE.ORG' }), { host: 'corp.example.org', port: 389 })
  assert.deepEqual(vpnTarget({ ...base, host: ' Proxy.Example.Com ', port: 8080 }, { USERDNSDOMAIN: 'X' }), { host: 'proxy.example.com', port: 8080 })
  assert.equal(vpnTarget(base, {}).host, '')
  const r = await probe('', 389)
  assert.equal(r.up, false)
  assert.match(r.reason ?? '', /не задан/)
})

test('VPN: проба — TCP по приватному адресу; закрытый порт и нерезолвящееся имя — «нет»', async () => {
  const server = net.createServer((s) => s.end())
  await new Promise<void>((res) => server.listen(0, '127.0.0.1', res))
  const port = (server.address() as net.AddressInfo).port
  try {
    const up = await probe('127.0.0.1', port, 1000)
    assert.equal(up.up, true)
    assert.equal(up.address, '127.0.0.1')
  } finally {
    await new Promise((res) => server.close(res))
  }
  const closed = await probe('127.0.0.1', port, 500)
  assert.equal(closed.up, false)
  assert.match(closed.reason ?? '', /не отвечает/)
  const nodns = await probe('efpat-vpn-test.invalid', 389, 500)
  assert.equal(nodns.up, false)
  assert.match(nodns.reason ?? '', /не резолвится/)
})

test('VPN: монитор — выключенная проверка всегда «есть»; обрыв — после повторов; onChange — только на переходах', async () => {
  let settings = { ...base, host: 'dc.local', required: false }
  const answers: ProbeResult[] = []
  let calls = 0
  const changes: boolean[] = []
  const m = new VpnMonitor({
    settings: () => settings,
    onChange: (next) => changes.push(next.up),
    log: () => undefined,
    probe: async () => {
      calls++
      return answers.shift() ?? { up: false, reason: 'нет' }
    },
    retries: 2,
    retryDelayMs: 1,
  })
  assert.equal((await m.check()).up, true, 'проверка выключена')
  assert.equal(calls, 0)

  settings = { ...settings, required: true }
  answers.push({ up: true, address: '10.0.0.5' })
  assert.equal((await m.check()).up, true)
  // один пропавший ответ, затем «есть» — не обрыв
  answers.push({ up: false, reason: 'нет' }, { up: true, address: '10.0.0.5' })
  assert.equal((await m.check()).up, true)
  // три «нет» подряд — обрыв
  calls = 0
  answers.push({ up: false, reason: 'нет' }, { up: false, reason: 'нет' }, { up: false, reason: 'нет' })
  const down = await m.check()
  assert.equal(down.up, false)
  assert.equal(calls, 3, 'первая проба и два повтора')
  // уже «нет» — без повторов
  calls = 0
  await m.check()
  assert.equal(calls, 1)
  assert.deepEqual(changes, [true, false], 'onChange — на включении проверки и на переходе есть → нет; повторы и «нет» → «нет» молчат')
  m.stop()
})
