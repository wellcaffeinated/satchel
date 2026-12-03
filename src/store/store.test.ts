import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Embedder } from '../embed/index.ts'
import { SatchelError } from '../types.ts'
import { createStore, type SatchelStore } from './store.ts'
import { createConceptEmbedder, createTempDir, createTickingClock, git } from './test-helpers.ts'

const CONCEPTS = [
  ['car', 'automobile', 'vehicle', 'drive'],
  ['bread', 'loaf', 'baking', 'bake'],
  ['svelte', 'binding', 'bindings'],
]

describe('store', () => {
  const temp = createTempDir()
  const opened: SatchelStore[] = []
  const dataDir = () => join(temp.path, 'data')
  const repoDir = () => join(dataDir(), 'repo')

  async function open(options: Partial<Parameters<typeof createStore>[0]> = {}) {
    const store = await createStore({
      dataDir: dataDir(),
      modelsDir: join(temp.path, 'models'),
      embedModel: 'off',
      watchDebounceMs: 20,
      ...options,
    })
    opened.push(store)
    return store
  }

  const fakeLoader =
    (embedder: Embedder = createConceptEmbedder(CONCEPTS)) =>
    async () =>
      embedder

  async function memorize(store: SatchelStore, text: string, extra = {}) {
    return store.memorize({
      text,
      topic: 'general',
      topicTrigger: 'read before anything',
      source: 'test-client',
      ...extra,
    })
  }

  beforeEach(() => {
    mkdirSync(temp.path, { recursive: true })
  })

  afterEach(async () => {
    await Promise.all(opened.splice(0).map((store) => store.close().catch(() => undefined)))
    rmSync(dataDir(), { recursive: true, force: true })
  })

  describe('references', () => {
    const save = (
      store: SatchelStore,
      extra: Partial<Parameters<SatchelStore['saveReference']>[0]> = {},
    ) =>
      store.saveReference({
        title: 'Biome config',
        description: 'biome.json enforcing the code-style rules',
        content: '{\n  "linter": { "enabled": true }\n}',
        format: 'jsonc',
        topic: 'linting',
        topicTrigger: 'read before setting up a linter',
        tags: ['biome'],
        source: 'test-client',
        ...extra,
      })

    it('stores content verbatim in a fenced file, survives a rebuild, and reads back', async () => {
      const awkward = 'Use ``` fences:\n```ts\nconst x = 1\n```\nand ```` too.'
      const first = await open()
      const reference = await save(first, { content: awkward, format: 'markdown' })
      const plain = await save(first, { title: 'Second', format: 'sh', content: 'echo ```' })
      expect(reference.id).toMatch(/^r_[a-z2-7]{8}$/)
      const dir = join(repoDir(), 'references', 'linting')
      expect(readdirSync(dir)).toHaveLength(2)
      const shRaw = readFileSync(
        join(dir, readdirSync(dir).find((f) => f.includes(plain.id)) ?? ''),
        'utf8',
      )
      expect(shRaw).toContain('````sh\necho ```\n````')
      await first.close()
      rmSync(join(dataDir(), 'index.sqlite'), { force: true })
      const second = await open()
      const back = await second.read(reference.id)
      expect(back.kind === 'reference' && back.reference.content).toBe(awkward)
      const sh = await second.read(plain.id)
      expect(sh.kind === 'reference' && sh.reference.content).toBe('echo ```')
      expect(git(repoDir(), 'status', '--porcelain').trim()).toBe('')
    })

    it('is found by title, description, topic or label, never by content', async () => {
      const store = await open()
      const reference = await save(store)
      const ids = async (input: Parameters<SatchelStore['findReferences']>[0]) =>
        (await store.findReferences(input)).map((r) => r.id)
      expect(await ids({ query: 'biome' })).toEqual([reference.id])
      expect(await ids({ query: 'code-style rules' })).toEqual([reference.id])
      expect(await ids({ query: 'linter enabled' })).toEqual([])
      expect(await ids({ topic: 'linting' })).toEqual([reference.id])
      expect(await ids({ tags: ['biome', 'code'] })).toEqual([reference.id])
      expect(await ids({ tags: ['code'] })).toEqual([])
      const topic = (await store.topics()).find((t) => t.name === 'linting')
      expect(topic).toMatchObject({ count: 0, references: 1 })
      expect((await store.labels()).tags).toEqual([])
    })

    it('replaces in place and is forgotten like a memory', async () => {
      const store = await open()
      const reference = await save(store)
      const updated = await save(store, { content: '{}', replaces: reference.id })
      expect(updated.id).toBe(reference.id)
      expect(updated.created).toBe(reference.created)
      expect(readdirSync(join(repoDir(), 'references', 'linting'))).toHaveLength(1)
      await store.forget(reference.id, 'c')
      await expect(store.read(reference.id)).rejects.toMatchObject({ code: 'not_found' })
      await expect(save(store, { replaces: 'r_zzzzzzzz' })).rejects.toMatchObject({
        code: 'not_found',
      })
    })

    it.each([
      ['invalid', { content: '   ' }],
      ['too_long', { content: 'x'.repeat(64_001) }],
      ['too_long', { title: 't'.repeat(121) }],
      ['invalid', { format: 'Not A Format' }],
      ['unknown_topic', { topic: 'brand-new', topicTrigger: undefined }],
    ] as const)('rejects bad input with %s', async (code, override) => {
      const store = await open()
      await expect(save(store, override)).rejects.toMatchObject({ code })
    })
  })

  describe('techniques', () => {
    const saveWithSimilar = (
      store: SatchelStore,
      extra: Partial<Parameters<SatchelStore['saveTechnique']>[0]> = {},
    ) =>
      store.saveTechnique({
        title: 'Outlining',
        when: 'before outlining anything: a document, a plan, a talk',
        body: '1. Explore first.\n2. Ask questions one at a time.\n3. Write a nested list.',
        origin: 'stated',
        source: 'test-client',
        ...extra,
      })
    const save = async (...args: Parameters<typeof saveWithSimilar>) =>
      (await saveWithSimilar(...args)).technique
    const ids = async (store: SatchelStore, input: Parameters<SatchelStore['techniques']>[0]) =>
      (await store.techniques(input)).map((technique) => technique.id)

    it('is stored as a plain markdown file, survives a rebuild, and reads back', async () => {
      const first = await open()
      const technique = await save(first)
      expect(technique.id).toMatch(/^t_[a-z2-7]{8}$/)
      const files = readdirSync(join(repoDir(), 'techniques'))
      expect(files).toEqual([`outlining-${technique.id}.md`])
      const raw = readFileSync(join(repoDir(), 'techniques', files[0] ?? ''), 'utf8')
      expect(raw).toContain('when: "before outlining anything: a document, a plan, a talk"')
      expect(raw).toContain('origin: stated')
      expect(raw.endsWith('3. Write a nested list.\n')).toBe(true)
      await first.close()
      rmSync(join(dataDir(), 'index.sqlite'), { force: true })
      const second = await open()
      const back = await second.read(technique.id)
      expect(back.kind === 'technique' && back.technique).toEqual(technique)
      expect(git(repoDir(), 'status', '--porcelain').trim()).toBe('')
    })

    it("lists the global ones and the caller's own context and machine, local first", async () => {
      const store = await open()
      const global = await save(store, { title: 'Alpha' })
      const here = await save(store, { title: 'Zulu', scope: 'context', context: 'app' })
      await save(store, { title: 'Elsewhere', scope: 'context', context: 'other' })
      const machine = await save(store, { title: 'Yankee', scope: 'host', host: 'box' })
      expect(await ids(store, { context: 'app', host: 'box' })).toEqual([
        machine.id,
        here.id,
        global.id,
      ])
      expect(await ids(store, {})).toEqual([global.id])
    })

    it('lists a labelled technique only for work that shares its labels', async () => {
      const store = await open()
      const plain = await save(store)
      const svelte = await save(store, { title: 'Svelte components', tags: ['svelte'] })
      expect(await ids(store, { tags: [], filetypes: [] })).toEqual([plain.id])
      expect(await ids(store, { tags: ['code'], filetypes: ['ts'] })).toEqual([plain.id])
      expect(await ids(store, { tags: ['svelte'], filetypes: [] })).toEqual([plain.id, svelte.id])
      expect(await ids(store, {})).toEqual([plain.id, svelte.id])
    })

    it('is found by title or when, and kept apart from references', async () => {
      const store = await open()
      const technique = await save(store)
      await store.saveReference({
        title: 'Outline template',
        description: 'a blank outline to copy',
        content: '- section',
        topic: 'writing',
        topicTrigger: 'read before writing',
        source: 'test-client',
      })
      expect(await ids(store, { query: 'outlining' })).toEqual([technique.id])
      expect(await ids(store, { query: 'talk plan' })).toEqual([technique.id])
      expect(await ids(store, { query: 'nested list' })).toEqual([])
      const references = await store.findReferences({ query: 'outline' })
      expect(references.map((reference) => reference.title)).toEqual(['Outline template'])
      expect((await store.topics()).map((topic) => topic.name)).toEqual(['writing'])
    })

    it('replaces in place, moves its file with a new title, and is forgotten', async () => {
      const store = await open()
      const technique = await save(store, { origin: 'inferred' })
      const updated = await save(store, {
        title: 'Writing outlines',
        origin: 'stated',
        replaces: technique.id,
      })
      expect(updated).toMatchObject({ id: technique.id, created: technique.created })
      expect(updated.body).toBe(technique.body)
      expect(readdirSync(join(repoDir(), 'techniques'))).toEqual([
        `writing-outlines-${technique.id}.md`,
      ])
      const gone = await store.forget(technique.id, 'c')
      expect(gone).toMatchObject({ kind: 'technique' })
      await expect(store.read(technique.id)).rejects.toMatchObject({ code: 'not_found' })
      await expect(save(store, { replaces: 't_zzzzzzzz' })).rejects.toMatchObject({
        code: 'not_found',
      })
      expect(git(repoDir(), 'status', '--porcelain').trim()).toBe('')
    })

    describe('similar techniques on save', () => {
      // Each group is one direction, so "outline" and "outlining" mean the same and
      // "proofreading" something else: a stand-in for the model's sense of the task.
      const taskGroups = [
        ['outline', 'outlines', 'outlining', 'outlined'],
        ['proofread', 'proofreading'],
        ['document', 'doc', 'docs'],
      ]
      const titles = (similar: { title: string }[]) => similar.map((t) => t.title)

      it('names a technique for the same tasks in other words, by embedding', async () => {
        const store = await open({
          embedModel: 'fake',
          embedderLoader: fakeLoader(createConceptEmbedder(taskGroups)),
        })
        await store.embeddingsIdle()
        await save(store, { title: 'Outlining', when: 'before outlining a document' })
        await save(store, { title: 'Proofreading', when: 'before proofreading a document' })
        const { similar } = await saveWithSimilar(store, {
          title: 'Writing outlines',
          when: 'when drafting an outline for a doc',
        })
        expect(titles(similar)).toEqual(['Outlining'])
      })

      it('embeds only the new trigger, reusing the stored vectors of the rest', async () => {
        const embedder = createConceptEmbedder(taskGroups)
        const store = await open({ embedModel: 'fake', embedderLoader: fakeLoader(embedder) })
        await store.embeddingsIdle()
        await save(store, { title: 'Outlining', when: 'before outlining a document' })
        await save(store, { title: 'Proofreading', when: 'before proofreading a document' })
        await store.embeddingsIdle()
        const before = embedder.calls
        await saveWithSimilar(store, { title: 'Outlines', when: 'before outlining docs' })
        await store.embeddingsIdle()
        expect(embedder.calls - before).toBe(1)
      })

      it('falls back to shared task words without embeddings', async () => {
        const store = await open()
        await save(store, { title: 'Commit messages', when: 'before writing a commit message' })
        await save(store, {
          title: 'PR descriptions',
          when: 'before writing a pull request description',
        })
        const duplicate = await saveWithSimilar(store, {
          title: 'Writing a commit',
          when: 'before committing, when composing the commit message',
        })
        expect(titles(duplicate.similar)).toEqual(['Commit messages'])
        const distinct = await saveWithSimilar(store, {
          title: 'Blog posts',
          when: 'before writing a blog post',
        })
        expect(distinct.similar).toEqual([])
      })

      it('compares with what a brief listing it would list, and never with itself', async () => {
        const store = await open()
        await save(store, {
          title: 'Commit messages',
          when: 'before writing a commit message',
          scope: 'context',
          context: 'other',
        })
        const own = await saveWithSimilar(store, {
          title: 'Commit messages',
          when: 'before writing a commit message',
        })
        expect(own.similar).toEqual([])
        const again = await saveWithSimilar(store, {
          replaces: own.technique.id,
          body: 'New steps.',
        })
        expect(again.similar).toEqual([])
      })
    })

    describe('search by meaning', () => {
      const taskGroups = [
        ['outline', 'outlines', 'outlining', 'skeleton'],
        ['proofread', 'proofreading', 'typos'],
        ['document', 'doc', 'docs'],
      ]

      it('finds a technique by a query that shares no words with its trigger', async () => {
        const store = await open({
          embedModel: 'fake',
          embedderLoader: fakeLoader(createConceptEmbedder(taskGroups)),
        })
        await store.embeddingsIdle()
        const outlining = await save(store, {
          title: 'Outlining',
          when: 'before outlining a document',
        })
        await save(store, { title: 'Proofreading', when: 'before proofreading a document' })
        expect(await ids(store, { query: 'skeleton' })).toEqual([outlining.id])
        expect(await ids(store, { query: 'typos' })).not.toContain(outlining.id)
      })

      it('embeds techniques saved while embeddings were off, in the background', async () => {
        const first = await open()
        const outlining = await save(first, {
          title: 'Outlining',
          when: 'before outlining a document',
        })
        expect(await ids(first, { query: 'skeleton' })).toEqual([])
        await first.close()
        const second = await open({
          embedModel: 'fake',
          embedderLoader: fakeLoader(createConceptEmbedder(taskGroups)),
        })
        await second.embeddingsIdle()
        expect(await ids(second, { query: 'skeleton' })).toEqual([outlining.id])
      })

      it('keeps full-text matches when the model is not loaded', async () => {
        const store = await open()
        const outlining = await save(store, {
          title: 'Outlining',
          when: 'before outlining a document',
        })
        expect(await ids(store, { query: 'outline' })).toEqual([outlining.id])
      })
    })

    it('expires like a memory', async () => {
      const store = await open({ now: () => new Date('2026-11-20T12:00:00Z') })
      const old = await save(store, { expires: '2026-11-19' })
      expect(await ids(store, {})).toEqual([])
      expect(await store.sweepExpired()).toEqual([old.id])
    })

    it.each([
      ['invalid', { body: '   ' }],
      ['too_long', { body: 'x'.repeat(12_001) }],
      ['too_long', { when: 'w'.repeat(301) }],
      ['invalid', { title: '' }],
      ['invalid', { origin: 'guessed' as 'stated' }],
      ['invalid', { scope: 'context' as const }],
    ] as const)('rejects bad input with %s', async (code, override) => {
      const store = await open()
      await expect(save(store, override)).rejects.toMatchObject({ code })
    })
  })

  describe('first start', () => {
    it('creates a git repo with core.md, topics.yaml and one initial commit', async () => {
      await open()
      expect(readFileSync(join(repoDir(), 'core.md'), 'utf8')).toBe('')
      expect(readFileSync(join(repoDir(), 'topics.yaml'), 'utf8')).toBe('')
      expect(git(repoDir(), 'rev-list', '--count', 'HEAD').trim()).toBe('1')
      expect(git(repoDir(), 'log', '-1', '--format=%an <%ae>').trim()).toBe(
        'satchel <satchel@localhost>',
      )
    })

    it('caps core.md', async () => {
      await open().then((store) => store.close())
      writeFileSync(join(repoDir(), 'core.md'), 'x'.repeat(5000))
      const store = await open()
      expect((await store.core()).length).toBe(4000)
    })
  })

  describe('memorize and recall', () => {
    it('round trips and commits as satchel with the client name', async () => {
      const store = await open()
      const { memory } = await memorize(store, 'Function bindings in Svelte write to the getter.', {
        topic: 'svelte',
        topicTrigger: 'read before writing Svelte',
      })
      expect(memory.id).toMatch(/^m_[a-z2-7]{8}$/)
      const found = await store.recall({ query: 'svelte bindings' })
      expect(found.map((m) => m.id)).toEqual([memory.id])
      expect(found[0]?.text).toBe('Function bindings in Svelte write to the getter.')

      const files = readdirSync(join(repoDir(), 'memories', 'svelte'))
      expect(files).toEqual([`function-bindings-in-svelte-write-to-${memory.id}.md`])
      expect(git(repoDir(), 'log', '-1', '--format=%an <%ae>|%cn <%ce>|%s').trim()).toMatch(
        /^satchel <satchel@localhost>\|satchel <satchel@localhost>\|.*test-client/,
      )
      expect(await store.topics()).toEqual([
        { name: 'svelte', trigger: 'read before writing Svelte', count: 1 },
      ])
    })

    it('leaves the owner uncommitted edits out of its commits', async () => {
      const store = await open()
      writeFileSync(join(repoDir(), 'core.md'), 'owner edit')
      await memorize(store, 'Something else entirely.')
      expect(git(repoDir(), 'status', '--porcelain').trim()).toBe('M core.md')
    })

    it('rejects an unknown topic and lists the existing ones', async () => {
      const store = await open()
      await memorize(store, 'First fact.', { topic: 'alpha' })
      await memorize(store, 'Second fact.', { topic: 'beta' })
      const error = await store
        .memorize({ text: 'x', topic: 'gamma', source: 'c' })
        .catch((e: unknown) => e)
      expect(error).toBeInstanceOf(SatchelError)
      expect((error as SatchelError).code).toBe('unknown_topic')
      expect((error as SatchelError).message).toContain('alpha, beta')
    })

    it.each([
      ['too_long', { text: 'x'.repeat(6001) }],
      ['too_long', { topic: 'a'.repeat(33) }],
      ['invalid', { topic: 'Not Kebab' }],
      ['invalid', { topic: '../escape' }],
      ['invalid', { text: '   ' }],
      ['invalid', { scope: 'project' }],
      ['invalid', { filetypes: ['.TS', 'not a type'] }],
      ['invalid', { tags: ['Has Space'] }],
      ['invalid', { tags: Array.from({ length: 11 }, (_, i) => `tag-${i}`) }],
    ] as const)('rejects bad input with %s', async (code, override) => {
      const store = await open()
      const error = await memorize(store, 'ok text', override).catch((e: unknown) => e)
      expect(error).toBeInstanceOf(SatchelError)
      expect((error as SatchelError).code).toBe(code)
    })

    it('keeps labels and examples, normalised, through the file and a fresh index', async () => {
      const body = [
        'Use an options object instead of a positional boolean.',
        '',
        '```ts',
        'exportReport(report, { includeDrafts: true })',
        '```',
      ].join('\n')
      const first = await open()
      const { memory } = await memorize(first, body, {
        filetypes: ['.TS', 'ts', 'js'],
        tags: ['code'],
      })
      expect(memory).toMatchObject({ filetypes: ['ts', 'js'], tags: ['code'], text: body })
      const file = readdirSync(join(repoDir(), 'memories', 'general'))[0] ?? ''
      const raw = readFileSync(join(repoDir(), 'memories', 'general', file), 'utf8')
      expect(raw).toContain('filetypes: [ ts, js ]')
      expect(raw).toContain('tags: [ code ]')
      await first.close()
      rmSync(join(dataDir(), 'index.sqlite'), { force: true })
      const second = await open()
      const found = await second.recall({ query: 'options object' })
      expect(found[0]).toMatchObject({ id: memory.id, filetypes: ['ts', 'js'], tags: ['code'] })
    })

    it('compares only first paragraphs when looking for similar memories', async () => {
      const store = await open({ embedderLoader: fakeLoader() })
      await store.embeddingsIdle()
      const example = '\n\n```ts\nconst car = drive(automobile, vehicle)\n```'
      await memorize(store, `Bake the bread loaf slowly.${example}`)
      const { similar } = await memorize(store, `Bread loaves bake best slowly.${example}`)
      expect(similar.map((m) => m.text.split('\n')[0])).toEqual(['Bake the bread loaf slowly.'])
      const { similar: none } = await memorize(store, `Drive the car carefully.${example}`)
      expect(none).toEqual([])
    })

    it('replaces in place, keeping id and created', async () => {
      const clock = createTickingClock()
      const store = await open({ now: clock })
      const first = await memorize(store, 'Old wording of the fact.')
      const second = await memorize(store, 'New wording of the fact.', {
        replaces: first.memory.id,
      })
      expect(second.memory.id).toBe(first.memory.id)
      expect(second.memory.created).toBe(first.memory.created)
      expect(second.memory.updated).not.toBe(first.memory.updated)
      const found = await store.recall({ topic: 'general' })
      expect(found.map((m) => m.text)).toEqual(['New wording of the fact.'])
      expect(readdirSync(join(repoDir(), 'memories', 'general'))).toHaveLength(1)
      await expect(memorize(store, 'x', { replaces: 'm_zzzzzzzz' })).rejects.toMatchObject({
        code: 'not_found',
      })
    })

    it('patches with replaces: fields left out keep their values, [] and null clear', async () => {
      const store = await open()
      const first = await memorize(store, 'Alice prefers window seats.', {
        kind: 'preference',
        origin: 'stated',
        scope: 'context',
        context: 'github.com/o/r',
        tags: ['travel'],
        about: ['person:alice'],
        expires: '2027-01-01',
      })
      const patched = await store.memorize({
        replaces: first.memory.id,
        text: 'Alice prefers aisle seats.',
        source: 'c',
      })
      expect(patched.memory).toMatchObject({
        text: 'Alice prefers aisle seats.',
        kind: 'preference',
        origin: 'stated',
        scope: 'context',
        context: 'github.com/o/r',
        tags: ['travel'],
        about: ['person:alice'],
        expires: '2027-01-01',
        source: 'c',
      })
      const cleared = await store.memorize({
        replaces: first.memory.id,
        tags: [],
        expires: null,
        scope: 'global',
        source: 'c',
      })
      expect(cleared.memory.tags).toBeUndefined()
      expect(cleared.memory.expires).toBeUndefined()
      expect(cleared.memory.context).toBeUndefined()
      expect(cleared.memory).toMatchObject({ scope: 'global', about: ['person:alice'] })
      const raw = readFileSync(
        join(
          repoDir(),
          'memories',
          'general',
          readdirSync(join(repoDir(), 'memories', 'general'))[0] ?? '',
        ),
        'utf8',
      )
      expect(raw).toContain('kind: preference')
      expect(raw).toContain('origin: stated')
      expect(raw).not.toContain('expires')
      await expect(
        store.memorize({ replaces: first.memory.id, scope: 'host', source: 'c' }),
      ).rejects.toMatchObject({ code: 'invalid' })
    })

    it('needs text and topic for a new memory, and a date for an event', async () => {
      const store = await open()
      await expect(store.memorize({ text: 'x', source: 'c' })).rejects.toMatchObject({
        code: 'invalid',
      })
      await expect(memorize(store, 'Dentist.', { kind: 'event' })).rejects.toMatchObject({
        code: 'invalid',
      })
      await expect(
        memorize(store, 'Dentist.', { kind: 'event', date: 'soon' }),
      ).rejects.toMatchObject({
        code: 'invalid',
      })
      const { memory } = await memorize(store, 'Dentist.', {
        kind: 'event',
        date: '2026-12-03',
        about: ['Person:Alice', 'person:alice'],
      })
      expect(memory).toMatchObject({ kind: 'event', date: '2026-12-03', about: ['person:alice'] })
      await expect(memorize(store, 'x', { origin: 'guessed' })).rejects.toMatchObject({
        code: 'invalid',
      })
    })

    it('hides expired memories from recall, counts and similar, but reads them by id', async () => {
      const store = await open({ now: () => new Date('2026-06-01T00:00:00Z') })
      const live = await memorize(store, 'The pool is open this summer.', { expires: '2026-09-01' })
      const gone = await memorize(store, 'The pool is open this spring.', { expires: '2026-05-01' })
      expect((await store.recall({ topic: 'general' })).map((m) => m.id)).toEqual([live.memory.id])
      expect((await store.recall({ query: 'pool open' })).map((m) => m.id)).toEqual([
        live.memory.id,
      ])
      expect((await store.topics())[0]?.count).toBe(1)
      const read = await store.read(gone.memory.id)
      expect(read.kind === 'memory' && read.memory.expires).toBe('2026-05-01')
      const again = await memorize(store, 'The pool is open this spring.')
      expect(again.similar.map((m) => m.id)).toEqual([live.memory.id])
    })

    it('finds memories and references by what they are about', async () => {
      const store = await open()
      const alice = await memorize(store, 'Alice runs the garden committee.', {
        about: ['person:alice'],
      })
      await memorize(store, 'Bob keeps bees.', { about: ['person:bob'] })
      const reference = await store.saveReference({
        title: 'Garden plan',
        description: 'Planting plan for the shared garden',
        content: 'beds: 4',
        topic: 'general',
        about: ['person:alice', 'project:garden'],
        source: 'c',
      })
      expect((await store.recall({ about: ['person:alice'] })).map((m) => m.id)).toEqual([
        alice.memory.id,
      ])
      expect((await store.findReferences({ about: ['project:garden'] })).map((r) => r.id)).toEqual([
        reference.id,
      ])
      expect((await store.labels()).about).toEqual([
        { value: 'person:alice', count: 1 },
        { value: 'person:bob', count: 1 },
      ])
      const patched = await store.saveReference({
        replaces: reference.id,
        description: 'Planting plan, revised',
        source: 'c',
      })
      expect(patched).toMatchObject({
        title: 'Garden plan',
        content: 'beds: 4',
        about: ['person:alice', 'project:garden'],
      })
    })

    it('moves the file when a replace changes topic', async () => {
      const store = await open()
      const first = await memorize(store, 'A movable fact.', { topic: 'one' })
      await memorize(store, 'A movable fact.', {
        topic: 'two',
        topicTrigger: 'two trigger',
        replaces: first.memory.id,
      })
      expect(
        existsSync(join(repoDir(), 'memories', 'one', `a-movable-fact-${first.memory.id}.md`)),
      ).toBe(false)
      expect((await store.recall({ topic: 'two' })).map((m) => m.id)).toEqual([first.memory.id])
      expect(git(repoDir(), 'status', '--porcelain').trim()).toBe('')
    })

    it('requires a query or a topic', async () => {
      const store = await open()
      await expect(store.recall({})).rejects.toMatchObject({ code: 'invalid' })
      await expect(store.recall({ query: '  ' })).rejects.toMatchObject({
        code: 'invalid',
      })
    })

    it.each([
      'what\'s "this" -- AND OR NOT NEAR(',
      'foo-bar',
      "* ^ : { } [ ] ( ) ~ \\ ; '",
      'col:value',
      '"unbalanced',
      '日本語 クエリ',
      '',
    ])('survives odd query %j', async (query) => {
      const store = await open()
      await memorize(store, 'foo bar and a quoted "thing".')
      await expect(store.recall({ query, topic: 'general' })).resolves.toBeDefined()
    })

    it('finds stems and hyphenated words', async () => {
      const store = await open()
      await memorize(store, 'The self-hosted servers keep restarting overnight.')
      const found = await store.recall({ query: 'server restart self-hosted' })
      expect(found).toHaveLength(1)
    })

    it('filters by context and ranks the context first', async () => {
      const store = await open()
      await memorize(store, 'Deploy notes for alpha service.', {
        scope: 'context',
        context: 'alpha',
      })
      await memorize(store, 'Deploy notes for beta service.', { scope: 'context', context: 'beta' })
      await memorize(store, 'Deploy notes everywhere.')
      const found = await store.recall({ query: 'deploy notes', context: 'alpha' })
      expect(found.map((m) => m.text)).toEqual([
        'Deploy notes for alpha service.',
        'Deploy notes everywhere.',
      ])
      expect(await store.contextMemoryCount('alpha')).toBe(1)
    })

    it('keeps host memories to their machine and lists the machines', async () => {
      const store = await open()
      await memorize(store, 'The nas pool is called tank.', { scope: 'host', host: 'nas' })
      await memorize(store, 'The desktop pool is called scratch.', {
        scope: 'host',
        host: 'desktop',
      })
      await memorize(store, 'The user likes cheese.', { host: 'desktop' })
      const onNas = await store.recall({ query: 'pool called', host: 'nas' })
      expect(onNas.map((m) => m.text)).toEqual(['The nas pool is called tank.'])
      const aboutDesktop = await store.recall({ host: 'desktop' })
      expect(aboutDesktop.map((m) => m.text)).toEqual(['The desktop pool is called scratch.'])
      const cheese = await store.recall({ query: 'cheese', host: 'nas' })
      expect(cheese.map((m) => [m.scope, m.host])).toEqual([['global', undefined]])
      expect(await store.hosts()).toEqual([
        { name: 'desktop', count: 1 },
        { name: 'nas', count: 1 },
      ])
    })

    it('lists every memory of a kind when the kind is all that is asked', async () => {
      const store = await open()
      await memorize(store, 'Flight to Lisbon.', { kind: 'event', date: '2026-12-03' })
      await memorize(store, 'Alice likes aisle seats.', { kind: 'preference' })
      await memorize(store, 'Trailer pickup.', {
        kind: 'event',
        date: '2026-12-06',
        scope: 'host',
        host: 'nas',
      })
      const events = await store.recall({ kind: 'event' })
      expect(events.map((m) => m.text).toSorted()).toEqual(['Flight to Lisbon.', 'Trailer pickup.'])
      expect(await store.findReferences({ kind: 'event' })).toEqual([])
    })

    it('lists a whole topic oldest first and logs what the caller says it showed', async () => {
      const clock = createTickingClock()
      const store = await open({ now: clock })
      const first = await memorize(store, 'Logged fact number 0.')
      const second = await memorize(store, 'Logged fact number 1.')
      const third = await memorize(store, 'Logged fact number 2.')
      const ids = [first, second, third].map((result) => result.memory.id)
      const found = await store.recall({ topic: 'general' })
      expect(found.map((m) => m.id)).toEqual(ids)
      await store.logRecall({ ids: ids.slice(0, 2), client: 'logger', via: 'recall' })
      await store.close()
      const db = new DatabaseSync(join(dataDir(), 'index.sqlite'), { readOnly: true })
      const rows = db.prepare('SELECT memory_id, client FROM recall_log').all()
      db.close()
      expect(rows.map((row) => [row.memory_id, row.client])).toEqual([
        [ids[0], 'logger'],
        [ids[1], 'logger'],
      ])
    })

    it('reports similar memories with FTS when embeddings are off', async () => {
      const store = await open()
      await memorize(store, 'The staging database password rotates every ninety days.')
      const { similar } = await memorize(store, 'Staging database password rotates every quarter.')
      expect(similar).toHaveLength(1)
      const unrelated = await memorize(store, 'Completely different topic about bread baking.')
      expect(unrelated.similar).toEqual([])
    })

    it('pins with core: true, keeps the pin through a patch, and unpins with false', async () => {
      const store = await open()
      const { memory } = await memorize(store, 'Write in plain words.', { core: true })
      expect(memory.core).toBe(true)
      const file = git(repoDir(), 'ls-files', 'memories').trim()
      expect(readFileSync(join(repoDir(), file), 'utf8')).toContain('core: true')
      const patched = await store.memorize({ replaces: memory.id, origin: 'stated', source: 't' })
      expect(patched.memory.core).toBe(true)
      expect((await store.pinned({})).map((m) => m.id)).toEqual([memory.id])
      await store.memorize({ replaces: memory.id, core: false, source: 't' })
      expect(await store.pinned({})).toEqual([])
      expect((await store.read(memory.id)).kind).toBe('memory')
    })

    it('pairs near-duplicate memories by shared words when embeddings are off', async () => {
      const store = await open()
      const first = await memorize(
        store,
        'The staging database password rotates every ninety days.',
      )
      const second = await memorize(store, 'Staging database password rotates every quarter.')
      await memorize(store, 'Completely different topic about bread baking.')
      const pairs = await store.similarPairs()
      expect(pairs).toHaveLength(1)
      expect(pairs[0]?.method).toBe('text')
      expect([pairs[0]?.a.id, pairs[0]?.b.id].toSorted()).toEqual(
        [first.memory.id, second.memory.id].toSorted(),
      )
      expect(pairs[0]?.score).toBeGreaterThan(0.3)
      expect(pairs[0]?.score).toBeLessThan(1)
    })

    it('forgets memories and checkpoints, and errors on unknown ids', async () => {
      const store = await open()
      const { memory } = await memorize(store, 'Temporary fact.')
      const cp = await store.checkpoint({ context: 'p', thread: 'b', commit: 'abc', source: 'c' })
      await store.forget(memory.id, 'c')
      await store.forget(cp.id, 'c')
      expect(await store.recall({ topic: 'general' })).toEqual([])
      expect(await store.checkpoints('p')).toEqual([])
      await expect(store.forget(memory.id, 'c')).rejects.toMatchObject({ code: 'not_found' })
      expect(git(repoDir(), 'status', '--porcelain').trim()).toBe('')
    })

    it('serialises concurrent writes into one commit each', async () => {
      const store = await open()
      await Promise.all(
        Array.from({ length: 12 }, (_, i) => memorize(store, `Concurrent fact ${i}.`)),
      )
      expect(git(repoDir(), 'rev-list', '--count', 'HEAD').trim()).toBe('13')
      expect(git(repoDir(), 'status', '--porcelain').trim()).toBe('')
    })
  })

  describe('checkpoints', () => {
    it('upserts per project and branch and keeps the summary when undefined', async () => {
      const store = await open()
      const first = await store.checkpoint({
        context: 'github.com/o/r',
        thread: 'main',
        commit: 'aaa1111',
        summary: 'Did the store.',
        source: 'c',
      })
      const second = await store.checkpoint({
        context: 'github.com/o/r',
        thread: 'main',
        commit: 'bbb2222',
        source: 'c',
      })
      expect(second.id).toBe(first.id)
      expect(second.commit).toBe('bbb2222')
      expect(second.summary).toBe('Did the store.')
      const third = await store.checkpoint({
        context: 'github.com/o/r',
        thread: 'main',
        commit: 'ccc3333',
        summary: 'Rewritten.',
        source: 'c',
      })
      expect(third.summary).toBe('Rewritten.')
      await store.checkpoint({
        context: 'github.com/o/r',
        thread: 'dev',
        commit: 'ddd',
        source: 'c',
      })
      expect(await store.checkpoints('github.com/o/r')).toHaveLength(2)
      expect(await store.checkpoints('github.com/o/r', 'main')).toEqual([third])
      expect(await store.checkpoints('other')).toEqual([])
    })

    it('drops a checkpoint and tolerates dropping a missing one', async () => {
      const store = await open()
      await store.checkpoint({ context: 'p', thread: 'b', commit: 'abc', source: 'c' })
      await store.dropCheckpoint('p', 'b', 'c')
      await store.dropCheckpoint('p', 'b', 'c')
      expect(await store.checkpoints('p')).toEqual([])
    })

    it.each([
      ['../../x', 'main'],
      ['proj', 'feat/a/b'],
      ['proj', '../../../etc/passwd'],
      ['/abs/olute', '..'],
      ['..', '.'],
      ['proj', '.git/config'],
    ])('keeps %j @ %j inside checkpoints/', async (project, branch) => {
      const store = await open()
      const written = await store.checkpoint({
        context: project,
        thread: branch,
        commit: 'abc',
        source: 'c',
      })
      await store.close()
      const walk = (dir: string): string[] =>
        readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
          entry.isDirectory() ? walk(join(dir, entry.name)) : [join(dir, entry.name)],
        )
      const checkpointFiles = walk(join(repoDir(), 'checkpoints'))
      expect(checkpointFiles).toHaveLength(1)
      expect(readdirSync(temp.path)).toEqual(['data'])
      expect(readdirSync(dataDir()).filter((name) => !name.startsWith('index.sqlite'))).toEqual([
        'repo',
      ])
      expect(readdirSync(repoDir()).sort()).toEqual([
        '.git',
        'checkpoints',
        'core.md',
        'topics.yaml',
      ])
      const reopened = await open()
      expect(await reopened.checkpoints(project, branch)).toEqual([written])
    })

    it('records a thread without a commit and keeps the summary', async () => {
      const store = await open()
      const saved = await store.checkpoint({
        context: 'grant-proposal',
        thread: 'main',
        summary: 'Budget drafted.',
        source: 'c',
      })
      expect(saved.commit).toBeUndefined()
      const file = join(repoDir(), 'checkpoints', 'grant-proposal', 'main.md')
      expect(readFileSync(file, 'utf8')).not.toContain('commit')
      const kept = await store.checkpoint({
        context: 'grant-proposal',
        thread: 'main',
        source: 'c',
      })
      expect(kept.summary).toBe('Budget drafted.')
      expect((await store.recentCheckpoints(5)).map((c) => c.context)).toEqual(['grant-proposal'])
    })

    it('keeps lossy-slug branches distinct', async () => {
      const store = await open()
      await store.checkpoint({
        context: 'p',
        thread: 'feat/a',
        commit: '1',
        summary: 'slash',
        source: 'c',
      })
      await store.checkpoint({
        context: 'p',
        thread: 'feat-a',
        commit: '2',
        summary: 'dash',
        source: 'c',
      })
      expect((await store.checkpoints('p')).map((c) => c.summary).sort()).toEqual(['dash', 'slash'])
    })
  })

  describe('session log', () => {
    const first = {
      sessionId: '0b6c3f2e-aaaa',
      host: 'agent',
      context: 'github.com/o/r',
      thread: 'feat/ui',
      transcriptPath: '/home/me/.claude/projects/x/0b6c3f2e-aaaa.jsonl',
      started: '2026-11-12T17:00:00Z',
      lastActivity: '2026-11-12T17:30:00Z',
      summary: 'Sketched the front-end design.',
      topics: ['front-end design'],
      source: 'session-log',
    }

    it('creates one file per session, commits it, and patches it on the next call', async () => {
      const store = await open({ now: createTickingClock() })
      const created = await store.logSession(first)
      expect(created.created).toBe(true)
      expect(created.session.id).toMatch(/^s_[a-z2-7]{8}$/)
      const files = readdirSync(join(repoDir(), 'sessions'), { recursive: true }).map(String)
      expect(files.filter((file) => file.endsWith('.md'))).toHaveLength(1)
      expect(git(repoDir(), 'log', '-1', '--format=%s').trim()).toBe(
        `session: ${created.session.id} in github.com/o/r (via session-log)`,
      )

      const updated = await store.logSession({
        sessionId: first.sessionId,
        lastActivity: '2026-11-12T18:30:00Z',
        summary: 'Sketched the front-end design, then built the header.',
        related: ['PR #31'],
        source: 'session-log',
      })
      expect(updated.created).toBe(false)
      expect(updated.session).toMatchObject({
        id: created.session.id,
        host: 'agent',
        thread: 'feat/ui',
        started: '2026-11-12T17:00:00Z',
        lastActivity: '2026-11-12T18:30:00Z',
        topics: ['front-end design'],
        related: ['PR #31'],
        created: created.session.created,
      })
      expect(updated.session.updated > created.session.updated).toBe(true)
      expect(await store.findSessions({ query: 'header', limit: 5 })).toEqual([updated.session])
      expect(git(repoDir(), 'log', '-1', '--format=%s').trim()).toMatch(/^update: s_/)
    })

    it('keeps the file where it was when the context changes', async () => {
      const store = await open()
      const { session } = await store.logSession(first)
      const before = readdirSync(join(repoDir(), 'sessions'), { recursive: true }).map(String)
      await store.logSession({ sessionId: first.sessionId, context: 'elsewhere', source: 'c' })
      const after = readdirSync(join(repoDir(), 'sessions'), { recursive: true }).map(String)
      expect(after).toEqual(before)
      expect(await store.findSessions({ context: 'elsewhere', limit: 5 })).toMatchObject([
        { id: session.id },
      ])
    })

    it('refuses a new entry without its required fields, writing nothing', async () => {
      const store = await open()
      await expect(
        store.logSession({ sessionId: 'x', summary: 'No host.', context: 'c', source: 'c' }),
      ).rejects.toThrow(/host/)
      expect(existsSync(join(repoDir(), 'sessions'))).toBe(false)
    })

    it('forgets an entry by id, and survives an index rebuild', async () => {
      const store = await open()
      const { session } = await store.logSession(first)
      const other = await store.logSession({ ...first, sessionId: 'second' })
      await store.close()
      for (const suffix of ['', '-wal', '-shm'])
        rmSync(join(dataDir(), `index.sqlite${suffix}`), { force: true })
      const reopened = await open()
      expect(await reopened.findSessions({ limit: 5 })).toHaveLength(2)
      const gone = await reopened.forget(session.id, 'c')
      expect(gone).toMatchObject({ kind: 'session', session: { sessionId: first.sessionId } })
      expect((await reopened.findSessions({ limit: 5 })).map((entry) => entry.id)).toEqual([
        other.session.id,
      ])
    })
  })

  describe('index as a rebuildable cache', () => {
    it('rebuilds from the files after index.sqlite is deleted', async () => {
      const first = await open()
      const { memory } = await memorize(first, 'Persistent fact about kettles.')
      await first.checkpoint({
        context: 'p',
        thread: 'b',
        commit: 'abc',
        summary: 's',
        source: 'c',
      })
      await first.close()
      for (const suffix of ['', '-wal', '-shm'])
        rmSync(join(dataDir(), `index.sqlite${suffix}`), { force: true })
      const second = await open()
      expect((await second.recall({ query: 'kettles' })).map((m) => m.id)).toEqual([memory.id])
      expect(await second.checkpoints('p', 'b')).toHaveLength(1)
      expect(await second.topics()).toEqual([
        { name: 'general', trigger: 'read before anything', count: 1 },
      ])
    })

    it('recovers from a corrupt index.sqlite', async () => {
      const first = await open()
      await memorize(first, 'Survives corruption.')
      await first.close()
      for (const suffix of ['-wal', '-shm'])
        rmSync(join(dataDir(), `index.sqlite${suffix}`), { force: true })
      writeFileSync(join(dataDir(), 'index.sqlite'), 'this is not a database'.repeat(100))
      const second = await open()
      expect(await second.recall({ query: 'corruption' })).toHaveLength(1)
    })

    it('picks up direct edits, additions and deletions by the owner', async () => {
      const store = await open()
      await memorize(store, 'Seed fact.')
      const dir = join(repoDir(), 'memories', 'general')
      const handmade = join(dir, 'handmade-m_abcdefgh.md')
      writeFileSync(
        handmade,
        '---\nid: m_abcdefgh\ntopic: general\nscope: global\ncreated: 2026-01-01T00:00:00Z\nupdated: 2026-01-01T00:00:00Z\nsource: owner\n---\nThe owner typed a zeppelin fact.\n',
      )
      await vi.waitFor(async () => {
        expect(await store.recall({ query: 'zeppelin' })).toHaveLength(1)
      })
      writeFileSync(handmade, readFileSync(handmade, 'utf8').replace('zeppelin', 'blimp'))
      await vi.waitFor(async () => {
        expect(await store.recall({ query: 'blimp' })).toHaveLength(1)
        expect(await store.recall({ query: 'zeppelin' })).toHaveLength(0)
      })
      rmSync(handmade)
      await vi.waitFor(async () => {
        expect(await store.recall({ query: 'blimp' })).toHaveLength(0)
      })
    })

    it('moves an owner-made file that git never saw to another topic', async () => {
      const store = await open()
      await memorize(store, 'Seed fact.')
      await memorize(store, 'Other seed.', { topic: 'typescript', topicTrigger: 'read before TS' })
      const handmade = join(repoDir(), 'memories', 'general', 'handmade-m_abcdefgh.md')
      writeFileSync(
        handmade,
        '---\nid: m_abcdefgh\ntopic: general\nscope: global\ncreated: 2026-01-01T00:00:00Z\nupdated: 2026-01-01T00:00:00Z\nsource: owner\n---\nPrefer satisfies over as.\n',
      )
      await vi.waitFor(async () => {
        expect(await store.recall({ query: 'satisfies' })).toHaveLength(1)
      })
      const { memory } = await store.memorize({
        replaces: 'm_abcdefgh',
        topic: 'typescript',
        filetypes: ['ts'],
        source: 'test-client',
      })
      expect(memory.topic).toBe('typescript')
      expect(existsSync(handmade)).toBe(false)
      expect(git(repoDir(), 'status', '--porcelain', '--', 'memories')).toBe('')
      expect(git(repoDir(), 'ls-files', 'memories/typescript')).toContain('m_abcdefgh.md')
    })

    it('skips malformed files and keeps working', async () => {
      const first = await open()
      await memorize(first, 'Good fact about telescopes.')
      await first.close()
      const dir = join(repoDir(), 'memories', 'general')
      writeFileSync(join(dir, 'no-frontmatter.md'), 'just text')
      writeFileSync(join(dir, 'bad-yaml.md'), '---\n: : [\n---\nbody')
      writeFileSync(
        join(dir, 'bad-id.md'),
        '---\nid: nope\ntopic: general\ncreated: 2026-01-01T00:00:00Z\n---\nbody',
      )
      writeFileSync(join(repoDir(), 'topics.yaml'), 'this: [is, not: valid')
      const second = await open()
      expect(await second.recall({ query: 'telescopes' })).toHaveLength(1)
      expect(await second.topics()).toEqual([{ name: 'general', trigger: '', count: 1 }])
    })

    it('skips a duplicate id instead of crashing', async () => {
      const store = await open()
      const { memory } = await memorize(store, 'Original fact about lanterns.')
      const dir = join(repoDir(), 'memories', 'general')
      const [file] = readdirSync(dir)
      writeFileSync(join(dir, 'copy.md'), readFileSync(join(dir, file ?? ''), 'utf8'))
      await store.sync()
      expect((await store.recall({ query: 'lanterns' })).map((m) => m.id)).toEqual([memory.id])
    })
  })

  describe('embeddings', () => {
    const paraphrase = 'automobile vehicle'

    it('is usable full-text-only until the model loads, then ranks by meaning', async () => {
      let release: () => void = () => undefined
      const gate = new Promise<void>((resolve) => {
        release = resolve
      })
      const embedder = createConceptEmbedder(CONCEPTS)
      const store = await open({
        embedModel: 'fake-a',
        embedderLoader: async () => {
          await gate
          return embedder
        },
      })
      await memorize(store, 'Always drive the car carefully on ice.', {
        topic: 'cars',
        topicTrigger: 't',
      })
      await memorize(store, 'Bake the bread loaf at a lower heat.', {
        topic: 'food',
        topicTrigger: 't',
      })
      expect(await store.recall({ query: paraphrase })).toEqual([])
      expect(await store.recall({ query: 'ice' })).toHaveLength(1)

      release()
      await store.embeddingsIdle()
      const found = await store.recall({ query: paraphrase })
      expect(found.map((m) => m.topic)).toEqual(['cars'])
    })

    it('fuses full-text and vector rankings', async () => {
      const store = await open({ embedModel: 'fake-a', embedderLoader: fakeLoader() })
      await store.embeddingsIdle()
      await memorize(store, 'Drive carefully: an automobile needs winter tyres.', {
        topic: 'cars',
        topicTrigger: 't',
      })
      await memorize(store, 'Notes on vehicle taxes and a loaf of bread.', {
        topic: 'misc',
        topicTrigger: 't',
      })
      await memorize(store, 'Bake the bread loaf at a lower heat.', {
        topic: 'food',
        topicTrigger: 't',
      })
      const found = await store.recall({ query: 'vehicle automobile drive' })
      expect(found[0]?.topic).toBe('cars')
      expect(found.map((m) => m.topic)).not.toContain('food')
    })

    it('reports similar memories by vector', async () => {
      const store = await open({ embedModel: 'fake-a', embedderLoader: fakeLoader() })
      await store.embeddingsIdle()
      await memorize(store, 'The automobile needs winter tyres.')
      const { similar } = await memorize(store, 'Vehicle tyres must be changed for winter.')
      expect(similar).toHaveLength(1)
    })

    it('pairs near-duplicate memories by vector', async () => {
      const store = await open({ embedModel: 'fake-a', embedderLoader: fakeLoader() })
      await store.embeddingsIdle()
      await memorize(store, 'The automobile needs winter tyres.')
      await memorize(store, 'Vehicle tyres must be changed for winter.')
      await memorize(store, 'Bake the bread loaf at a lower heat.')
      const pairs = await store.similarPairs()
      expect(pairs.map((pair) => pair.method)).toEqual(['vector'])
      expect(pairs[0]?.score).toBeGreaterThanOrEqual(0.78)
    })

    it('falls back to full text when the model fails to load', async () => {
      const store = await open({
        embedModel: 'broken',
        embedderLoader: async () => {
          throw new Error('offline')
        },
      })
      await memorize(store, 'Kettles are great.')
      await store.embeddingsIdle()
      expect(await store.recall({ query: 'kettles' })).toHaveLength(1)
    })

    it('falls back to full text when embedding a query throws', async () => {
      const broken: Embedder = {
        embed: async () => {
          throw new Error('inference failed')
        },
      }
      const store = await open({ embedModel: 'fake-a', embedderLoader: fakeLoader(broken) })
      await store.embeddingsIdle()
      await memorize(store, 'Kettles are great.')
      expect(await store.recall({ query: 'kettles' })).toHaveLength(1)
    })

    function storedModels(): { id: string; model: string }[] {
      const db = new DatabaseSync(join(dataDir(), 'index.sqlite'), { readOnly: true })
      const rows = db.prepare('SELECT id, model FROM vectors ORDER BY id').all()
      db.close()
      return rows.map((row) => ({ id: String(row.id), model: String(row.model) }))
    }

    it('re-embeds everything when the configured model name changes', async () => {
      const first = await open({ embedModel: 'fake-a', embedderLoader: fakeLoader() })
      await first.embeddingsIdle()
      await memorize(first, 'The automobile needs winter tyres.')
      await memorize(first, 'Bake the bread loaf slowly.')
      await first.close()
      expect(storedModels().map((v) => v.model)).toEqual(['fake-a', 'fake-a'])

      const embedder = createConceptEmbedder(CONCEPTS)
      const second = await open({ embedModel: 'fake-b', embedderLoader: fakeLoader(embedder) })
      await second.embeddingsIdle()
      await second.close()
      expect(storedModels().map((v) => v.model)).toEqual(['fake-b', 'fake-b'])
      expect(embedder.calls).toBe(2)
    })

    it('does not re-embed when the model name is unchanged', async () => {
      const first = await open({ embedModel: 'fake-a', embedderLoader: fakeLoader() })
      await first.embeddingsIdle()
      await memorize(first, 'The automobile needs winter tyres.')
      await first.close()
      const embedder = createConceptEmbedder(CONCEPTS)
      const second = await open({ embedModel: 'fake-a', embedderLoader: fakeLoader(embedder) })
      await second.embeddingsIdle()
      expect(embedder.calls).toBe(0)
    })

    it('embeds memories added by direct edits', async () => {
      const store = await open({ embedModel: 'fake-a', embedderLoader: fakeLoader() })
      await store.embeddingsIdle()
      await memorize(store, 'Seed fact.')
      writeFileSync(
        join(repoDir(), 'memories', 'general', 'by-hand-m_abcdefgh.md'),
        '---\nid: m_abcdefgh\ntopic: general\ncreated: 2026-01-01T00:00:00Z\n---\nThe automobile needs winter tyres.\n',
      )
      await vi.waitFor(async () => {
        await store.embeddingsIdle()
        const found = await store.recall({ query: 'vehicle' })
        expect(found.map((m) => m.id)).toEqual(['m_abcdefgh'])
      })
    })
  })

  describe('close', () => {
    it('waits for in-flight writes and rejects later ones', async () => {
      const store = await open()
      const pending = memorize(store, 'In flight when closing.')
      await store.close()
      await expect(pending).resolves.toBeDefined()
      await expect(memorize(store, 'Too late.')).rejects.toThrow('closed')
      expect(git(repoDir(), 'status', '--porcelain').trim()).toBe('')
    })
  })
})
