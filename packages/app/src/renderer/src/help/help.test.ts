import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { slugify } from '../markdown/slug'
import { editionFilter, GUIDE_CHAPTERS, imageKey, linkTarget, versionLabel } from './source'

// справка публичной сборки — help/public (docs.ts)
const DIR = join(import.meta.dirname, 'public')
const LANGS = ['ru', 'en'] as const
const DOCS = ['guide', 'whats-new'] as const
const read = (doc: string, lang: string) => readFileSync(join(DIR, `${doc}.${lang}.md`), 'utf8')

/** Текст без блоков кода: в них ни ссылки, ни заголовки не считаются. */
const prose = (md: string) => md.replace(/```[\s\S]*?```/g, '')

/** Якоря заголовков так же, как их ставит markdown/render.ts (headingIds): slugify и -1, -2 у повторов. */
function anchors(md: string): Set<string> {
  const seen = new Map<string, number>()
  const out = new Set<string>()
  for (const m of prose(md).matchAll(/^#{1,6}\s+(.+?)\s*$/gm)) {
    const base = slugify(m[1]!)
    if (!base) continue
    const n = seen.get(base) ?? 0
    seen.set(base, n + 1)
    out.add(n ? `${base}-${n}` : base)
  }
  return out
}

const links = (md: string) => [...prose(md).matchAll(/(?<!!)\[[^\]]*\]\(([^)\s]+)\)/g)].map((m) => m[1]!)
const images = (md: string) => [...prose(md).matchAll(/!\[[^\]]*\]\(([^)\s]+)\)/g)].map((m) => m[1]!)

test('блоки сборок: личная и для коллег видят каждая своё, комментариев не остаётся', () => {
  const md = 'a\n<!-- personal -->\nP\n<!-- /personal -->\n<!-- handoff -->\nH\n<!-- /handoff -->\nb <!-- заметка --> c\n'
  // пробелы вокруг убранного комментария Markdown всё равно схлопнет
  assert.equal(editionFilter(md, false), 'a\nP\nb  c\n')
  assert.equal(editionFilter(md, true), 'a\nH\nb  c\n')
  for (const doc of DOCS)
    for (const lang of LANGS)
      for (const handoff of [false, true]) assert.ok(!editionFilter(read(doc, lang), handoff).includes('<!--'), `${doc}.${lang}.md: незакрытый блок`)
})

test('ссылки справки: якоря, документы, только https наружу', () => {
  assert.deepEqual(linkTarget('#%D0%BE%D1%82%D0%BA%D0%B0%D1%82'), { kind: 'anchor', anchor: 'откат' })
  assert.deepEqual(linkTarget('guide.ru.md#откат'), { kind: 'doc', doc: 'guide', anchor: 'откат' })
  assert.deepEqual(linkTarget('whats-new.en.md'), { kind: 'doc', doc: 'whats-new', anchor: undefined })
  assert.deepEqual(linkTarget('https://gitlab.example.com/x'), { kind: 'external', url: 'https://gitlab.example.com/x' })
  for (const bad of ['http://x', 'file:///C:/x', 'javascript:alert(1)', 'C:\\x.md', '../guide.ru.md', '#']) assert.equal(linkTarget(bad), null, bad)
  assert.equal(imageKey('img/ru/chat-feed.png'), './img/ru/chat-feed.png')
  assert.equal(imageKey('img/../x.png'), null)
  assert.equal(imageKey('https://x/y.png'), null)
})

test('руководство: снимки на месте, одни и те же в обоих языках, лишних нет', () => {
  const ru = images(read('guide', 'ru')).map((p) => p.replace('img/ru/', ''))
  const en = images(read('guide', 'en')).map((p) => p.replace('img/en/', ''))
  assert.deepEqual(en, ru, 'порядок и состав снимков в RU и EN')
  for (const lang of LANGS) {
    const md = read('guide', lang)
    for (const src of images(md)) {
      assert.ok(src.startsWith(`img/${lang}/`), `${lang}: снимок из чужого языка — ${src}`)
      assert.ok(imageKey(src), `${lang}: неподходящий путь — ${src}`)
      assert.ok(existsSync(join(DIR, src)), `${lang}: нет файла ${src} (npm run guide:shots)`)
    }
    const files = readdirSync(join(DIR, 'img', lang)).filter((f) => /\.(png|jpg)$/.test(f))
    const used = new Set(images(md).map((p) => p.split('/').pop()))
    assert.deepEqual(files.filter((f) => !used.has(f)), [], `${lang}: снимки, на которые нет ссылок`)
  }
})

test('ссылки внутри справки ведут на существующие главы своего языка', () => {
  for (const lang of LANGS)
    for (const doc of DOCS) {
      const md = read(doc, lang)
      for (const href of links(md)) {
        const link = linkTarget(href)
        assert.ok(link, `${doc}.${lang}.md: ссылка никуда не ведёт — ${href}`)
        if (link.kind === 'external') continue
        if (link.kind === 'doc') assert.match(href, new RegExp(`\\.${lang}\\.md`), `${doc}.${lang}.md: ссылка на другой язык — ${href}`)
        const target = link.kind === 'anchor' ? doc : link.doc
        const anchor = link.anchor
        if (anchor) assert.ok(anchors(read(target, lang)).has(anchor), `${doc}.${lang}.md: нет главы «${anchor}» в ${target}.${lang}.md`)
      }
    }
})

test('главы для кнопок окна (GUIDE_CHAPTERS) есть в руководстве обоих языков', () => {
  for (const [name, by] of Object.entries(GUIDE_CHAPTERS))
    for (const lang of LANGS) assert.ok(anchors(read('guide', lang)).has(by[lang]), `guide.${lang}.md: нет главы «${by[lang]}» (${name})`)
})

test('«Что нового»: есть текущая версия, версии в RU и EN совпадают', () => {
  const pkg = JSON.parse(readFileSync(join(DIR, '..', '..', '..', '..', '..', 'package.json'), 'utf8')) as { version: string }
  const versions = (lang: string) => [...read('whats-new', lang).matchAll(/^## (\d+\.\d+\.\d+b?)\b/gm)].map((m) => m[1]!)
  assert.ok(versions('ru').includes(versionLabel(pkg.version)), `в whats-new.ru.md нет раздела «## ${versionLabel(pkg.version)}» — допишите, что нового в этой версии`)
  assert.deepEqual(versions('en'), versions('ru'))
})

test('английские тексты справки без кириллицы', () => {
  for (const doc of DOCS) {
    const bad = read(doc, 'en')
      .split('\n')
      .filter((l) => /[а-яё]/i.test(l))
    assert.deepEqual(bad, [], `${doc}.en.md`)
  }
})
