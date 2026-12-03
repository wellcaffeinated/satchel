import { type FSWatcher, readdirSync, watch } from 'node:fs'
import { join } from 'node:path'
import { log } from '../log.ts'

export interface RepoWatcher {
  close(): void
}

function isIgnoredName(name: string): boolean {
  return name.startsWith('.')
}

function isIgnored(filename: string | Buffer | null): boolean {
  if (filename === null) return false
  return isIgnoredName(filename.toString())
}

function listVisibleDirectories(dir: string): string[] {
  try {
    return readdirSync(dir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && !isIgnoredName(entry.name))
      .map((entry) => join(dir, entry.name))
  } catch {
    return []
  }
}

function listDirectoryTree(root: string): string[] {
  return [root, ...listVisibleDirectories(root).flatMap(listDirectoryTree)]
}

/**
 * Calls `onChange` (debounced) when files under `dir` change. `.git` and dotfiles are ignored.
 *
 * Every directory gets its own non-recursive watcher. Node's recursive watcher on Linux
 * tracks each file by inode, so after one rename-style replacement (`sed -i`, `git reset`,
 * most editors) it goes deaf to that file. A directory is never replaced that way, so
 * watching directories keeps seeing every later rename into them.
 */
export function createRepoWatcher({
  dir,
  debounceMs,
  onChange,
}: {
  dir: string
  debounceMs: number
  onChange: () => void
}): RepoWatcher {
  const watchers = new Map<string, FSWatcher>()
  let timer: NodeJS.Timeout | undefined
  let closed = false

  function schedule() {
    clearTimeout(timer)
    timer = setTimeout(() => {
      if (!closed) onChange()
    }, debounceMs)
  }

  function onEvent(filename: string | Buffer | null) {
    if (closed || isIgnored(filename)) return
    syncWatchers()
    schedule()
  }

  function watchDirectory(path: string) {
    try {
      const watcher = watch(path, (_event, filename) => onEvent(filename))
      watcher.on('error', (error) => {
        log.warn('repo watcher failed', { path, error: String(error) })
        dropWatcher(path)
      })
      watchers.set(path, watcher)
    } catch (error) {
      log.warn('cannot watch a repo directory; its direct edits are picked up on restart only', {
        path,
        error: String(error),
      })
    }
  }

  function dropWatcher(path: string) {
    watchers.get(path)?.close()
    watchers.delete(path)
  }

  // Cheap: the repo has a handful of directories (one per topic area).
  function syncWatchers() {
    const wanted = new Set(listDirectoryTree(dir))
    for (const path of [...watchers.keys()].filter((path) => !wanted.has(path))) {
      dropWatcher(path)
    }
    for (const path of [...wanted].filter((path) => !watchers.has(path))) {
      watchDirectory(path)
    }
  }

  syncWatchers()

  return {
    close() {
      closed = true
      clearTimeout(timer)
      for (const path of [...watchers.keys()]) dropWatcher(path)
    },
  }
}
