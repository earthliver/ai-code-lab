import { test } from 'node:test'
import assert from 'node:assert/strict'
import { modelFamily } from './modelFamily'

test('значок вкладки: семейство модели верхнего уровня', () => {
  const letter = (m?: string, p?: Parameters<typeof modelFamily>[1]) => modelFamily(m, p)?.letter ?? null
  assert.equal(letter('claude-opus-5-5', 'claude-subscription'), 'O')
  assert.equal(letter('opus[1m]', 'claude-subscription'), 'O')
  assert.equal(letter('sonnet', 'claude-subscription'), 'S')
  assert.equal(letter('claude-haiku-5-5', 'anthropic-api'), 'H')
  assert.equal(letter('claude-fable-5-1'), 'F')
  // модель ещё не известна — по провайдеру
  assert.equal(letter(undefined, 'claude-subscription'), 'C')
  assert.equal(letter('gpt-5.2', 'openai-api'), 'G')
  assert.equal(letter('grok-4.7', 'grok-subscription'), 'X')
  assert.equal(letter('llama3.1:8b', 'local-openai'), 'L')
  assert.equal(letter('fake-model', 'local-openai'), 'F')
  // журналы транскриптов: провайдера нет, только имя модели
  assert.equal(letter('claude-sonnet-5-5'), 'S')
  assert.equal(letter('something-unknown'), null)
})
