import { mkdirSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createRepoWatcher, type RepoWatcher } from './repo-watcher.ts'
import { createTempDir } from './test-helpers.ts'

const DEBOUNCE_MS = 10
const POLL_MS = 10
const TIMEOUT_MS = 2_000
const QUIET_MS = 100

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

async function waitUntil(condition: () => boolean) {
  const deadline = Date.now() + TIMEOUT_MS
  while (!condition() && Date.now() < deadline) {
    await sleep(POLL_MS)
  }
  return condition()
}

function replaceByRename(path: string, content: string) {
  const temp = `${path}.tmp`
  writeFileSync(temp, content)
  renameSync(temp, path)
}

describe('createRepoWatcher', () => {
  const tmp = createTempDir()
  let dir = ''
  let changes = 0
  let watcher: RepoWatcher | undefined

  beforeEach(() => {
    dir = join(tmp.path, `repo-${Math.random().toString(36).slice(2)}`)
    mkdirSync(join(dir, 'techniques'), { recursive: true })
    writeFileSync(join(dir, 'techniques', 't_one.md'), 'start')
    changes = 0
    watcher = createRepoWatcher({ dir, debounceMs: DEBOUNCE_MS, onChange: () => (changes += 1) })
  })

  afterEach(() => watcher?.close())

  async function expectChangeAfter(action: () => void) {
    const before = changes
    action()
    expect(await waitUntil(() => changes > before)).toBe(true)
  }

  it('notices a file replaced by rename every time', async () => {
    const file = join(dir, 'techniques', 't_one.md')
    for (const round of [1, 2, 3, 4]) {
      await expectChangeAfter(() => replaceByRename(file, `round ${round}`))
    }
  })

  it('notices an in-place append', async () => {
    await expectChangeAfter(() => writeFileSync(join(dir, 'techniques', 't_one.md'), 'more'))
  })

  it('notices files in a new subdirectory, and their replacement', async () => {
    await expectChangeAfter(() => mkdirSync(join(dir, 'topics')))
    const file = join(dir, 'topics', 'm_one.md')
    await expectChangeAfter(() => writeFileSync(file, 'one'))
    await expectChangeAfter(() => replaceByRename(file, 'two'))
    await expectChangeAfter(() => replaceByRename(file, 'three'))
  })

  it('ignores dotfiles and .git', async () => {
    mkdirSync(join(dir, '.git'))
    await sleep(QUIET_MS)
    const before = changes
    writeFileSync(join(dir, '.git', 'HEAD'), 'x')
    writeFileSync(join(dir, '.hidden'), 'x')
    await sleep(QUIET_MS)
    expect(changes).toBe(before)
  })
})
