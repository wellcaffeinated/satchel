// biome-ignore-all lint/style/useNamingConvention: hook JSON fields and env names are fixed by Claude Code
// The plugin's session-log scripts (plugin/scripts/session-log-*.sh, session-end.sh), run as
// Claude Code runs them, with a fake `claude` that plays the model: it runs the hooks the job
// passes in --settings, as Claude Code would around a `log_session` call. Need sh, git and jq.
import { type ChildProcess, execFileSync, spawn } from 'node:child_process'
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from 'node:fs'
import { hostname, tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

const SCRIPTS = fileURLToPath(new URL('../plugin/scripts/', import.meta.url))
const FIXTURE = fileURLToPath(
  new URL('../fixtures/transcripts/checkout-session.jsonl', import.meta.url),
)
const HAS_JQ = (() => {
  try {
    execFileSync('jq', ['--version'], { stdio: 'ignore' })
    return true
  } catch {
    return false
  }
})()
const HOST = hostname().split('.')[0]?.toLowerCase() ?? ''
const SESSION = '0f1e2d3c-0000-4000-8000-000000000001'
const POLL_MS = 50
const WAIT_MS = 1000 * 10

// Plays `claude -p` with stream-json output: saves its stdin and arguments, reports Satchel's
// connection (FAKE_CLAUDE_SATCHEL, else connected) in its init event, then calls the job's
// PreToolUse hook with what a model would pass to log_session and the PostToolUse hook with
// the server's reply. Without a connection it answers as a model that found no such tool.
const FAKE_CLAUDE = `#!/bin/sh
dir=$FAKE_CLAUDE_DIR
settings=""
args="$*"
while [ $# -gt 0 ]; do
  case "$1" in --settings) settings=$2; shift ;; esac
  shift
done
n=$(( $(cat "$dir/count" 2>/dev/null || echo 0) + 1 ))
echo "$n" > "$dir/count"
cat > "$dir/prompt-$n.txt"
printf '%s\\n' "$args" > "$dir/args-$n.txt"
printf '%s\\n' "\${SATCHEL_SESSION_LOG_JOB:-unset}" > "$dir/job-env-$n.txt"
[ -n "\${FAKE_CLAUDE_SLEEP:-}" ] && sleep "$FAKE_CLAUDE_SLEEP"
satchel=\${FAKE_CLAUDE_SATCHEL:-connected}
printf '{"type":"system","subtype":"init","mcp_servers":[{"name":"satchel","status":"%s"}]}\\n' "$satchel"
[ -n "\${FAKE_CLAUDE_FAIL:-}" ] && exit 1
if [ "$satchel" != connected ]; then
  echo '{"type":"result","subtype":"success","is_error":false,"result":"The log_session tool is not available."}'
  exit 0
fi
if [ -n "\${FAKE_CLAUDE_LIMIT:-}" ]; then
  printf '%s\\n' "$FAKE_CLAUDE_LIMIT"
  exit 1
fi
pre=$(printf '%s' "$settings" | jq -r '.hooks.PreToolUse[0].hooks[0].command')
post=$(printf '%s' "$settings" | jq -r '.hooks.PostToolUse[0].hooks[0].command')
call='{"tool_name":"mcp__satchel__log_session","tool_input":{"session_id":"made-up","host":"wrong","summary":"Summary number '"$n"'.","topics":["checkout"]}}'
filled=$(printf '%s' "$call" | sh -c "$pre" | jq -c '.hookSpecificOutput.updatedInput')
printf '%s\\n' "$filled" >> "$dir/calls.jsonl"
printf '{"tool_input":%s,"tool_response":[{"type":"text","text":"Session log s_fakefake saved for session x."}]}' "$filled" | sh -c "$post"
echo '{"type":"result","subtype":"success","is_error":false,"total_cost_usd":0.001,"duration_ms":5}'
`

interface Sandbox {
  root: string
  repo: string
  state: string
  fake: string
  claudeDir: string
}

function createRepo(root: string): string {
  const repo = join(root, 'shop')
  mkdirSync(repo, { recursive: true })
  const git = (...args: string[]) => execFileSync('git', ['-C', repo, ...args], { stdio: 'ignore' })
  git('init', '-q', '-b', 'feat/checkout')
  git('remote', 'add', 'origin', 'git@github.com:Example/Shop.git')
  return repo
}

/** The fixture with its working directory pointed at the sandbox repository. */
function writeTranscript(sandbox: Sandbox, path: string, source = FIXTURE): string {
  mkdirSync(join(path, '..'), { recursive: true })
  writeFileSync(path, readFileSync(source, 'utf8').replaceAll('/work/shop', sandbox.repo))
  return path
}

/** The fixture as a session that `claude -p` or the Agent SDK started. */
function writeHeadlessTranscript(sandbox: Sandbox, path: string): string {
  writeTranscript(sandbox, path)
  const started = readFileSync(path, 'utf8').replaceAll(
    '"isSidechain": false',
    '"entrypoint": "sdk-cli", "isSidechain": false',
  )
  writeFileSync(path, started)
  return path
}

function userLine(text: string, timestamp: string): string {
  return `${JSON.stringify({
    type: 'user',
    sessionId: SESSION,
    cwd: '/work/shop',
    gitBranch: 'feat/checkout',
    isSidechain: false,
    timestamp,
    message: { role: 'user', content: text },
  })}\n`
}

describe.skipIf(!HAS_JQ)('session log scripts', () => {
  const sandbox: Sandbox = { root: '', repo: '', state: '', fake: '', claudeDir: '' }
  const running: ChildProcess[] = []
  const transcriptPath = () => join(sandbox.root, 'projects', '-work-shop', `${SESSION}.jsonl`)
  const sessionState = (name: string) => join(sandbox.state, SESSION, name)
  const fakeFile = (name: string) => join(sandbox.fake, name)
  const read = (path: string) => (existsSync(path) ? readFileSync(path, 'utf8') : '')
  const calls = () =>
    read(fakeFile('calls.jsonl'))
      .split('\n')
      .filter(Boolean)
      .map((line) => JSON.parse(line))

  function env(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
    return {
      ...process.env,
      SATCHEL_URL: 'http://satchel.test',
      SATCHEL_SESSION_LOG_STATE: sandbox.state,
      SATCHEL_SESSION_LOG_CLAUDE: join(sandbox.fake, 'claude'),
      SATCHEL_SESSION_LOG_MIN_BYTES: '10',
      SATCHEL_SESSION_LOG_GRACE: '0',
      CLAUDE_CONFIG_DIR: sandbox.claudeDir,
      CLAUDE_PLUGIN_DATA: join(sandbox.root, 'plugin-data'),
      FAKE_CLAUDE_DIR: sandbox.fake,
      SATCHEL_SESSION_LOG: '',
      SATCHEL_SESSION_LOG_JOB: '',
      ...extra,
    }
  }

  function runScript(script: string, args: string[], extra: Record<string, string> = {}) {
    return execFileSync('sh', [join(SCRIPTS, script), ...args], {
      env: env(extra),
      encoding: 'utf8',
    })
  }

  function runHook(script: string, input: object, extra: Record<string, string> = {}) {
    return execFileSync('sh', [join(SCRIPTS, script)], {
      input: JSON.stringify({ session_id: SESSION, cwd: sandbox.repo, ...input }),
      env: env(extra),
      encoding: 'utf8',
    })
  }

  function startJob(delaySeconds: number, extra: Record<string, string> = {}) {
    const child = spawn(
      'sh',
      [join(SCRIPTS, 'session-log-job.sh'), transcriptPath(), `${delaySeconds}`],
      {
        env: env(extra),
        stdio: 'ignore',
      },
    )
    running.push(child)
    return new Promise<number | null>((resolve) => child.on('exit', resolve))
  }

  async function waitFor(check: () => boolean): Promise<void> {
    const deadline = Date.now() + WAIT_MS
    while (!check() && Date.now() < deadline) await delay(POLL_MS)
    expect(check()).toBe(true)
  }

  beforeEach(() => {
    sandbox.root = mkdtempSync(join(tmpdir(), 'satchel-session-log-'))
    sandbox.repo = createRepo(sandbox.root)
    sandbox.state = join(sandbox.root, 'state')
    sandbox.fake = join(sandbox.root, 'fake')
    sandbox.claudeDir = join(sandbox.root, 'claude-config')
    mkdirSync(sandbox.fake, { recursive: true })
    writeFileSync(join(sandbox.fake, 'claude'), FAKE_CLAUDE, { mode: 0o755 })
    writeTranscript(sandbox, transcriptPath())
  })

  afterEach(() => {
    for (const child of running.splice(0)) child.kill()
    rmSync(sandbox.root, { recursive: true, force: true })
  })

  describe('trimming a transcript', () => {
    it('keeps prompts, replies and tool names, and drops output, thinking and meta entries', () => {
      const trimmed = runScript('session-log-trim.sh', [FIXTURE])
      expect(trimmed).toBe(
        [
          'USER: Redesign the checkout page so the order summary sits beside the payment form on wide screens.',
          "ASSISTANT: I'll look at the current layout first.",
          'TOOLS: Read: /work/shop/src/Checkout.svelte; Bash: Run the unit tests; Edit: /work/shop/src/Checkout.svelte',
          'ASSISTANT: The order summary now sits in a second column above 960px. Tests pass.',
          'USER: /review the checkout diff',
          'ASSISTANT: Review done: no problems found.',
          '',
        ].join('\n'),
      )
      for (const hidden of ['must not appear', 'secret reasoning', '12 passed', 'internal note']) {
        expect(trimmed).not.toContain(hidden)
      }
    })

    it('reads only the lines asked for', () => {
      const trimmed = runScript('session-log-trim.sh', [FIXTURE, '13', '3'])
      expect(trimmed).toBe(
        'ASSISTANT: The order summary now sits in a second column above 960px. Tests pass.\nUSER: /review the checkout diff\n',
      )
    })

    it('keeps the start and the end of a long transcript, saying how much it left out', () => {
      const trimmed = runScript('session-log-trim.sh', [FIXTURE], {
        SATCHEL_SESSION_LOG_MAX_BYTES: '200',
      })
      expect(trimmed.startsWith('USER: Redesign')).toBe(true)
      expect(trimmed).toMatch(/\[\.\.\. about \d+ bytes left out \.\.\.\]/)
      expect(trimmed.trimEnd().endsWith('Review done: no problems found.')).toBe(true)
      expect(trimmed.length).toBeLessThan(300)
    })

    it('never splits a UTF-8 character when it cuts', () => {
      const accented = join(sandbox.root, 'accented.jsonl')
      const line = (text: string) =>
        `${JSON.stringify({ type: 'user', message: { content: text } })}\n`
      writeFileSync(accented, line('é'.repeat(300)) + line('ü'.repeat(300)))
      for (const max of ['101', '150', '201']) {
        const bytes = execFileSync('sh', [join(SCRIPTS, 'session-log-trim.sh'), accented], {
          env: env({ SATCHEL_SESSION_LOG_MAX_BYTES: max }),
        })
        expect(bytes.toString('utf8')).not.toContain('\uFFFD')
        expect(new TextDecoder('utf-8', { fatal: true }).decode(bytes)).toContain('bytes left out')
      }
    })

    it('names at most twelve tools in a row', () => {
      const many = join(sandbox.root, 'many.jsonl')
      const call = (index: number) =>
        `${JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Grep', input: { pattern: `p${index}` } }] } })}\n`
      writeFileSync(many, Array.from({ length: 15 }, (_, index) => call(index)).join(''))
      expect(runScript('session-log-trim.sh', [many])).toMatch(/Grep: p11; and 3 more\n$/)
    })
  })

  describe('the job', () => {
    it('summarises the transcript once, with the facts filled in by its own hook', () => {
      runScript('session-log-job.sh', [transcriptPath(), '0'])
      expect(calls()).toEqual([
        {
          session_id: SESSION,
          host: HOST,
          context: 'github.com/example/shop',
          thread: 'feat/checkout',
          cwd: sandbox.repo,
          transcript_path: transcriptPath(),
          started: '2026-11-20T10:00:00.500Z',
          last_activity: '2026-11-20T10:06:30.000Z',
          summary: 'Summary number 1.',
          topics: ['checkout'],
        },
      ])
      const prompt = read(fakeFile('prompt-1.txt'))
      expect(prompt).toContain('Project: github.com/example/shop')
      expect(prompt).toContain('Title Claude Code gave it: Checkout page redesign')
      expect(prompt).toContain('USER: Redesign the checkout page')
      expect(prompt).not.toContain('previous_summary')
      // The partial last line is left for the next run.
      expect(read(sessionState('position')).trim()).toBe('19')
      expect(JSON.parse(read(sessionState('summary.json')))).toEqual({
        summary: 'Summary number 1.',
        topics: ['checkout'],
        related: null,
      })
    })

    it('runs claude restricted to log_session, without saving its own session, flagged as the job', () => {
      runScript('session-log-job.sh', [transcriptPath(), '0'])
      const args = read(fakeFile('args-1.txt'))
      expect(args).toContain('-p --model claude-haiku-5-5 --no-session-persistence')
      expect(args).toContain('--tools ToolSearch')
      expect(args).toContain('--permission-mode dontAsk')
      expect(args).toContain('--output-format stream-json --verbose')
      expect(args).toContain('mcp__satchel__log_session mcp__plugin_satchel_satchel__log_session')
      expect(read(fakeFile('job-env-1.txt')).trim()).toBe('1')
      for (const tool of ['memorize', 'forget', 'save_reference', 'save_technique', 'checkpoint']) {
        expect(args).toContain(`mcp__satchel__${tool} mcp__plugin_satchel_satchel__${tool}`)
      }
      expect(args).toMatch(/--disallowedTools mcp__satchel__memorize/)
      // The prompt is a copy of the transcript; it is not kept.
      expect(existsSync(sessionState('prompt.txt'))).toBe(false)
    })

    it('sends only what is new next time, with the summary written before', () => {
      runScript('session-log-job.sh', [transcriptPath(), '0'])
      const fixture = readFileSync(transcriptPath(), 'utf8')
      // Finish the partial line, then add a turn.
      writeFileSync(transcriptPath(), `${fixture.slice(0, fixture.lastIndexOf('\n') + 1)}`)
      appendFileSync(transcriptPath(), userLine('Now add a coupon field.', '2026-11-20T11:00:00Z'))
      runScript('session-log-job.sh', [transcriptPath(), '0'])
      const prompt = read(fakeFile('prompt-2.txt'))
      expect(prompt).toContain('<previous_summary>\nSummary number 1.\n</previous_summary>')
      expect(prompt).toContain('USER: Now add a coupon field.')
      expect(prompt).not.toContain('Redesign the checkout page')
      expect(calls()[1]).toMatchObject({
        started: '2026-11-20T10:00:00.500Z',
        last_activity: '2026-11-20T11:00:00Z',
      })
      expect(read(sessionState('position')).trim()).toBe('20')

      runScript('session-log-job.sh', [transcriptPath(), '0'])
      expect(calls()).toHaveLength(2)
    })

    it('keeps its place when the summary run fails, so the next run retries', () => {
      expect(() =>
        runScript('session-log-job.sh', [transcriptPath(), '0'], { FAKE_CLAUDE_FAIL: '1' }),
      ).toThrow()
      expect(existsSync(sessionState('position'))).toBe(false)
      expect(read(join(sandbox.state, 'job.log'))).toMatch(/summary run failed/)
      // the backoff holds a job back until its time has passed
      runScript('session-log-job.sh', [transcriptPath(), '0'])
      expect(calls()).toHaveLength(0)
      rmSync(sessionState('retry-after'))
      runScript('session-log-job.sh', [transcriptPath(), '0'])
      expect(calls()).toHaveLength(1)
      expect(read(sessionState('position')).trim()).toBe('19')
    })

    it('waits while a session is too short to be worth logging', () => {
      runScript('session-log-job.sh', [transcriptPath(), '0'], {
        SATCHEL_SESSION_LOG_MIN_BYTES: '100000',
      })
      expect(read(fakeFile('count'))).toBe('')
      expect(existsSync(sessionState('position'))).toBe(false)
    })

    it('skips headless sessions (claude -p, the Agent SDK) without keeping state for them', () => {
      writeHeadlessTranscript(sandbox, transcriptPath())
      runScript('session-log-job.sh', [transcriptPath(), '0'])
      expect(read(fakeFile('count'))).toBe('')
      expect(existsSync(join(sandbox.state, SESSION))).toBe(false)
      expect(read(join(sandbox.state, 'job.log'))).toMatch(/a headless session/)
    })

    it('skips subagent transcripts, by path and by content', () => {
      const nested = join(
        sandbox.root,
        'projects',
        '-work-shop',
        SESSION,
        'subagents',
        'agent-1.jsonl',
      )
      writeTranscript(sandbox, nested)
      runScript('session-log-job.sh', [nested, '0'])
      const sidechain = join(sandbox.root, 'projects', '-work-shop', 'side.jsonl')
      writeFileSync(
        sidechain,
        readFileSync(FIXTURE, 'utf8').replaceAll('"isSidechain": false', '"isSidechain": true'),
      )
      runScript('session-log-job.sh', [sidechain, '0'])
      expect(read(fakeFile('count'))).toBe('')
    })

    it('a newer turn cancels the older waiting job; the newer one logs', async () => {
      const older = startJob(2)
      await delay(500)
      appendFileSync(transcriptPath(), '\n')
      appendFileSync(transcriptPath(), userLine('One more thing.', '2026-11-20T12:00:00Z'))
      const newer = startJob(1)
      await Promise.all([older, newer])
      expect(calls()).toHaveLength(1)
      expect(read(fakeFile('prompt-1.txt'))).toContain('USER: One more thing.')
      expect(read(join(sandbox.state, 'job.log'))).toMatch(/transcript changed while waiting/)
    })

    it('runs one summary at a time per session; the second finds nothing new', async () => {
      const first = startJob(0, { FAKE_CLAUDE_SLEEP: '1' })
      await waitFor(() => existsSync(sessionState('lock')))
      const second = startJob(0)
      await Promise.all([first, second])
      expect(calls()).toHaveLength(1)
      expect(read(join(sandbox.state, 'job.log'))).toMatch(/nothing new/)
    })
  })

  describe('the job under strain', () => {
    const log = () => read(join(sandbox.state, 'job.log'))
    const holdLock = (pid?: number) => {
      mkdirSync(sessionState('lock'), { recursive: true })
      if (pid !== undefined) writeFileSync(sessionState('lock/pid'), `${pid}\n`)
    }
    const DEAD_PID = 2 ** 22 + 12345

    it('lines written during the grace period after a turn do not cancel the job', async () => {
      const job = startJob(2, { SATCHEL_SESSION_LOG_GRACE: '1' })
      await delay(300)
      appendFileSync(transcriptPath(), '{"type":"system","subtype":"stop_hook_summary"}\n')
      await job
      expect(calls()).toHaveLength(1)
    })

    it('gives up, leaving the lock alone, when a live run holds it past the lock wait', () => {
      holdLock(process.pid)
      runScript('session-log-job.sh', [transcriptPath(), '0'], {
        SATCHEL_SESSION_LOG_LOCK_WAIT: '1',
      })
      expect(calls()).toHaveLength(0)
      expect(log()).toMatch(/another run held the lock too long/)
      expect(read(sessionState('lock/pid')).trim()).toBe(`${process.pid}`)
    })

    it('skips while the session waits to retry, so a usage limit is not hit again', () => {
      mkdirSync(sessionState('.'), { recursive: true })
      writeFileSync(sessionState('retry-after'), `${Math.floor(Date.now() / 1000) + 3600}\n`)
      runScript('session-log-job.sh', [transcriptPath(), '0'])
      expect(calls()).toHaveLength(0)
      expect(log()).toMatch(/waiting for retry-after; skipped/)
      writeFileSync(sessionState('retry-after'), `${Math.floor(Date.now() / 1000) - 1}\n`)
      runScript('session-log-job.sh', [transcriptPath(), '0'])
      expect(calls()).toHaveLength(1)
    })

    it('takes over a lock whose job died', () => {
      holdLock(DEAD_PID)
      runScript('session-log-job.sh', [transcriptPath(), '0'], {
        SATCHEL_SESSION_LOG_LOCK_WAIT: '5',
      })
      expect(calls()).toHaveLength(1)
      expect(log()).toMatch(/removing a stale lock/)
      expect(existsSync(sessionState('lock'))).toBe(false)
    })

    it('treats a lock without a pid as held for a few seconds, then as left behind', () => {
      holdLock()
      runScript('session-log-job.sh', [transcriptPath(), '0'], {
        SATCHEL_SESSION_LOG_LOCK_WAIT: '2',
      })
      expect(calls()).toHaveLength(0)
      expect(existsSync(sessionState('lock'))).toBe(true)
      runScript('session-log-job.sh', [transcriptPath(), '0'], {
        SATCHEL_SESSION_LOG_LOCK_WAIT: '10',
      })
      expect(calls()).toHaveLength(1)
    }, 20_000)

    it('on SIGTERM releases the lock and stops, without moving its position', async () => {
      const job = startJob(0, { FAKE_CLAUDE_SLEEP: '1' })
      await waitFor(() => existsSync(sessionState('lock/pid')))
      running.at(-1)?.kill('SIGTERM')
      expect(await job).toBe(1)
      expect(existsSync(sessionState('lock'))).toBe(false)
      expect(existsSync(sessionState('position'))).toBe(false)
    })

    it('stops a summary run that takes longer than SATCHEL_SESSION_LOG_TIMEOUT', () => {
      const started = Date.now()
      expect(() =>
        runScript('session-log-job.sh', [transcriptPath(), '0'], {
          SATCHEL_SESSION_LOG_TIMEOUT: '1',
          FAKE_CLAUDE_SLEEP: '5',
        }),
      ).toThrow()
      expect(Date.now() - started).toBeLessThan(4000)
      expect(log()).toMatch(/summary run timed out after 1 s/)
      expect(existsSync(sessionState('position'))).toBe(false)
      expect(existsSync(sessionState('lock'))).toBe(false)
    })

    it('works from a plugin directory whose path has a quote and a space in it', () => {
      const odd = join(sandbox.root, "it's scripts")
      execFileSync('cp', ['-R', SCRIPTS, odd])
      execFileSync('sh', [join(odd, 'session-log-job.sh'), transcriptPath(), '0'], { env: env() })
      expect(calls()).toHaveLength(1)
      expect(calls()[0]).toMatchObject({ session_id: SESSION, host: HOST })
    })
  })

  describe('the hooks', () => {
    it('SessionEnd starts the job detached and returns at once', async () => {
      const started = Date.now()
      runHook(
        'session-end.sh',
        { transcript_path: transcriptPath(), reason: 'exit' },
        {
          FAKE_CLAUDE_SLEEP: '3',
        },
      )
      expect(Date.now() - started).toBeLessThan(1000)
      await waitFor(() => calls().length === 1)
    })

    it('Stop starts the job with the idle delay from SATCHEL_SESSION_LOG_IDLE', async () => {
      const started = Date.now()
      runHook(
        'session-log-stop.sh',
        { transcript_path: transcriptPath() },
        {
          SATCHEL_SESSION_LOG_IDLE: '1',
        },
      )
      expect(Date.now() - started).toBeLessThan(1000)
      await delay(500)
      expect(calls()).toHaveLength(0)
      await waitFor(() => calls().length === 1)
    })

    it('do nothing when switched off, unconfigured or for a subagent transcript', async () => {
      const input = { transcript_path: transcriptPath() }
      runHook('session-end.sh', input, { SATCHEL_SESSION_LOG: 'off' })
      runHook('session-end.sh', input, { SATCHEL_URL: '' })
      runHook('session-end.sh', input, { SATCHEL_SESSION_LOG_CLAUDE: '/nonexistent/claude' })
      const nested = join(sandbox.root, 'projects', '-work-shop', SESSION, 'subagents', 'a.jsonl')
      writeTranscript(sandbox, nested)
      runHook('session-log-stop.sh', { transcript_path: nested }, { SATCHEL_SESSION_LOG_IDLE: '0' })
      await delay(1000)
      expect(read(fakeFile('count'))).toBe('')
    })

    describe('the automatic sweep at SessionStart', () => {
      const sweepLog = () => read(join(sandbox.state, 'job.log'))
      const sweepsStarted = () =>
        sweepLog()
          .split('\n')
          .filter((line) => line.startsWith('logging ')).length
      const staleTranscript = () => {
        const path = writeTranscript(
          sandbox,
          join(sandbox.claudeDir, 'projects', '-work-shop', 'dddd-stale.jsonl'),
        )
        const then = new Date(Date.now() - 1000 * 60 * 30)
        utimesSync(path, then, then)
        return path
      }

      it('starts the sweep detached, which logs what was missed', async () => {
        staleTranscript()
        const started = Date.now()
        runHook('session-start.sh', {}, { FAKE_CLAUDE_SLEEP: '3' })
        expect(Date.now() - started).toBeLessThan(1000)
        await waitFor(() => sweepsStarted() === 1)
      })

      it('runs at most once per interval, even when sessions start together', async () => {
        staleTranscript()
        const starts = Array.from({ length: 6 }, () =>
          execFileSync('sh', ['-c', `sh '${join(SCRIPTS, 'session-start.sh')}' </dev/null &`], {
            env: env({ FAKE_CLAUDE_SLEEP: '1' }),
          }),
        )
        expect(starts).toHaveLength(6)
        await delay(1500)
        runHook('session-start.sh', {})
        await delay(1000)
        expect(read(join(sandbox.state, 'sweep-last')).trim()).toMatch(/^\d+$/)
        expect(sweepsStarted()).toBe(1)
        writeFileSync(join(sandbox.state, 'sweep-last'), '1\n')
        runHook('session-start.sh', {})
        await waitFor(() => read(join(sandbox.state, 'sweep-last')).trim() !== '1')
      })

      it('stays off inside the job, when the log is off, and when the sweep is switched off', async () => {
        staleTranscript()
        runHook('session-start.sh', {}, { SATCHEL_SESSION_LOG_JOB: '1' })
        runHook('session-start.sh', {}, { SATCHEL_SESSION_LOG: 'off' })
        runHook('session-start.sh', {}, { SATCHEL_SESSION_LOG_SWEEP: 'off' })
        runHook('session-start.sh', {}, { SATCHEL_SESSION_LOG_SWEEP: '0' })
        runHook('session-start.sh', {}, { SATCHEL_URL: '' })
        await delay(1000)
        expect(read(fakeFile('count'))).toBe('')
        expect(existsSync(join(sandbox.state, 'sweep-last'))).toBe(false)
      })

      it('takes a gate left behind by a killed hook once it is old', async () => {
        staleTranscript()
        const gate = join(sandbox.state, 'sweep.gate')
        mkdirSync(gate, { recursive: true })
        runHook('session-start.sh', {})
        await delay(500)
        expect(read(fakeFile('count'))).toBe('')
        const then = new Date(Date.now() - 1000 * 60 * 5)
        utimesSync(gate, then, then)
        runHook('session-start.sh', {})
        await waitFor(() => calls().length === 1)
      })
    })

    it('every Satchel hook stays quiet inside the job, so its own run is never logged', async () => {
      const job = { SATCHEL_SESSION_LOG_JOB: '1', SATCHEL_SESSION_LOG_IDLE: '0' }
      const input = { transcript_path: transcriptPath() }
      expect(runHook('session-end.sh', input, job)).toBe('')
      expect(runHook('session-log-stop.sh', input, job)).toBe('')
      expect(runHook('session-start.sh', {}, job)).toBe('')
      expect(runHook('subagent-start.sh', {}, job)).toBe('')
      expect(
        runHook('fill-arguments.sh', { tool_name: 'mcp__satchel__brief', tool_input: {} }, job),
      ).toBe('')
      expect(
        runHook(
          'commit-checkpoint.sh',
          { tool_name: 'Bash', tool_input: { command: 'git commit -m x' } },
          job,
        ),
      ).toBe('')
      expect(
        runHook(
          'edit-check.sh',
          { tool_name: 'Edit', tool_input: { file_path: join(sandbox.repo, 'a.ts') } },
          job,
        ),
      ).toBe('')
      expect(
        runHook(
          'labels-seen.sh',
          {
            tool_name: 'mcp__satchel__brief',
            tool_response: [{ type: 'text', text: 'Tags: code (1)' }],
          },
          job,
        ),
      ).toBe('')
      await delay(500)
      expect(read(fakeFile('count'))).toBe('')
      expect(existsSync(join(sandbox.root, 'plugin-data'))).toBe(false)
    })
  })

  describe('the sweep', () => {
    const projectDir = () => join(sandbox.claudeDir, 'projects', '-work-shop')
    const ageMinutes = (path: string, minutes: number) => {
      const then = new Date(Date.now() - 1000 * 60 * minutes)
      utimesSync(path, then, then)
    }

    it('logs quiet transcripts that changed since their last summary, newest first', () => {
      const done = writeTranscript(sandbox, join(projectDir(), 'aaaa-done.jsonl'))
      const pending = writeTranscript(sandbox, join(projectDir(), 'bbbb-pending.jsonl'))
      const active = writeTranscript(sandbox, join(projectDir(), 'cccc-active.jsonl'))
      const subagent = writeTranscript(
        sandbox,
        join(projectDir(), 'bbbb-pending', 'subagents', 'x.jsonl'),
      )
      mkdirSync(join(sandbox.state, 'aaaa-done'), { recursive: true })
      writeFileSync(join(sandbox.state, 'aaaa-done', 'position'), '19\n')
      for (const path of [done, pending, subagent]) ageMinutes(path, 30)
      ageMinutes(active, 1)

      const dryRun = runScript('session-log-sweep.sh', ['--dry-run'], {
        SATCHEL_SESSION_LOG_IDLE: `${60 * 10}`,
      })
      expect(dryRun).toBe(`would log ${pending}\n`)
      expect(read(fakeFile('count'))).toBe('')

      runScript('session-log-sweep.sh', [], { SATCHEL_SESSION_LOG_IDLE: `${60 * 10}` })
      expect(calls().map((call) => call.session_id)).toEqual(['bbbb-pending'])
      expect(runScript('session-log-sweep.sh', ['--dry-run'])).toBe('')
    })

    it('skips a session found too short until it grows, without spending --limit on it', () => {
      const long = writeTranscript(sandbox, join(projectDir(), 'aaaa-long.jsonl'))
      const short = join(projectDir(), 'bbbb-short.jsonl')
      writeFileSync(short, userLine('hi', '2026-11-20T10:00:00Z'))
      ageMinutes(long, 40)
      ageMinutes(short, 30)
      const quiet = { SATCHEL_SESSION_LOG_IDLE: `${60 * 10}`, SATCHEL_SESSION_LOG_MIN_BYTES: '100' }
      expect(runScript('session-log-sweep.sh', ['--limit', '1'], quiet)).toBe(`logging ${short}\n`)
      expect(read(join(sandbox.state, 'bbbb-short', 'short')).trim()).toBe('1')
      expect(calls()).toHaveLength(0)
      expect(runScript('session-log-sweep.sh', ['--limit', '1'], quiet)).toBe(`logging ${long}\n`)
      expect(calls().map((call) => call.session_id)).toEqual(['aaaa-long'])
    })

    it('never lists a headless session, so a backfill cannot log one', () => {
      const headless = writeHeadlessTranscript(sandbox, join(projectDir(), 'aaaa-naming.jsonl'))
      const pending = writeTranscript(sandbox, join(projectDir(), 'bbbb-pending.jsonl'))
      for (const path of [headless, pending]) ageMinutes(path, 30)
      expect(runScript('session-log-sweep.sh', ['--dry-run'])).toBe(`would log ${pending}\n`)
      runScript('session-log-sweep.sh', [])
      expect(calls().map((call) => call.session_id)).toEqual(['bbbb-pending'])
    })

    it('drops state not touched for a month', () => {
      const old = join(sandbox.state, 'old-session')
      mkdirSync(old, { recursive: true })
      writeFileSync(join(old, 'position'), '3\n')
      ageMinutes(old, 60 * 24 * 40)
      runScript('session-log-sweep.sh', [])
      expect(existsSync(old)).toBe(false)
    })

    it('--dry-run writes nothing, not even a state folder per transcript', () => {
      const pending = writeTranscript(sandbox, join(projectDir(), 'bbbb-pending.jsonl'))
      ageMinutes(pending, 30)
      expect(runScript('session-log-sweep.sh', ['--dry-run'])).toBe(`would log ${pending}\n`)
      expect(existsSync(sandbox.state)).toBe(false)
    })

    describe('retrying failures', () => {
      const quiet = { SATCHEL_SESSION_LOG_IDLE: `${60 * 10}` }
      const retryAfter = () => Number(read(join(sandbox.state, 'bbbb-pending', 'retry-after')))
      const nowSeconds = () => Math.floor(Date.now() / 1000)
      const pendingState = (name: string) => join(sandbox.state, 'bbbb-pending', name)
      const usageLimit = (message: string) =>
        JSON.stringify({
          type: 'result',
          is_error: true,
          api_error_status: 429,
          api_error: 'usage_limit_reached',
          result: message,
        })
      let pending = ''

      beforeEach(() => {
        pending = writeTranscript(sandbox, join(projectDir(), 'bbbb-pending.jsonl'))
        ageMinutes(pending, 30)
      })

      it('waits out a usage limit until its stated reset, and stops the sweep at it', () => {
        const other = writeTranscript(sandbox, join(projectDir(), 'cccc-other.jsonl'))
        ageMinutes(other, 40)
        const limit = usageLimit("You've hit your 5-hour limit · resets 9pm (America/Toronto)")
        runScript('session-log-sweep.sh', [], { ...quiet, FAKE_CLAUDE_LIMIT: limit })
        expect(read(fakeFile('count')).trim()).toBe('1')
        expect(existsSync(pendingState('position'))).toBe(false)
        expect(existsSync(pendingState('failures'))).toBe(false)
        const secondsAway = retryAfter() - nowSeconds()
        expect(secondsAway).toBeGreaterThan(0)
        expect(secondsAway).toBeLessThanOrEqual(60 * 60 * 24 + 60)
        expect(read(join(sandbox.state, 'job.log'))).toMatch(/usage limit hit/)
        expect(runScript('session-log-sweep.sh', ['--dry-run'], quiet)).toBe(`would log ${other}\n`)
      })

      it('falls back to an hour when the limit message names no reset time', () => {
        const limit = usageLimit('Usage limit reached. Try again later.')
        runScript('session-log-sweep.sh', [], { ...quiet, FAKE_CLAUDE_LIMIT: limit })
        const secondsAway = retryAfter() - nowSeconds()
        expect(secondsAway).toBeGreaterThan(60 * 60 - 60)
        expect(secondsAway).toBeLessThanOrEqual(60 * 60)
      })

      it('waits an hour when Satchel was not reachable, and stops the sweep at it', () => {
        const other = writeTranscript(sandbox, join(projectDir(), 'cccc-other.jsonl'))
        ageMinutes(other, 40)
        runScript('session-log-sweep.sh', [], { ...quiet, FAKE_CLAUDE_SATCHEL: 'needs-auth' })
        expect(read(fakeFile('count')).trim()).toBe('1')
        expect(existsSync(pendingState('position'))).toBe(false)
        expect(existsSync(pendingState('failures'))).toBe(false)
        const secondsAway = retryAfter() - nowSeconds()
        expect(secondsAway).toBeGreaterThan(60 * 60 - 60)
        expect(secondsAway).toBeLessThanOrEqual(60 * 60)
        expect(read(join(sandbox.state, 'job.log'))).toMatch(
          /Satchel was not reachable \(status: needs-auth\); if it needs signing in, run \/mcp/,
        )
        expect(runScript('session-log-sweep.sh', ['--dry-run'], quiet)).toBe(`would log ${other}\n`)
      })

      it('never gives up on a session because Satchel was down, however often', () => {
        const unreachable = {
          ...quiet,
          FAKE_CLAUDE_SATCHEL: 'failed',
          SATCHEL_SESSION_LOG_MAX_FAILURES: '2',
        }
        for (const _attempt of [1, 2, 3]) {
          runScript('session-log-sweep.sh', [], unreachable)
          writeFileSync(pendingState('retry-after'), `${nowSeconds() - 1}\n`)
        }
        expect(read(fakeFile('count')).trim()).toBe('3')
        expect(existsSync(pendingState('short'))).toBe(false)
        expect(existsSync(pendingState('failures'))).toBe(false)
        runScript('session-log-sweep.sh', [], quiet)
        expect(calls().map((call) => call.session_id)).toEqual(['bbbb-pending'])
      })

      it('counts a run as failed when Satchel was connected but nothing was logged', () => {
        runScript('session-log-sweep.sh', [], { ...quiet, FAKE_CLAUDE_FAIL: '1' })
        expect(read(pendingState('failures')).trim()).toBe('1')
        expect(read(pendingState('satchel-status')).trim()).toBe('connected')
      })

      it('retries once the retry time has passed, and clears it on success', () => {
        runScript('session-log-sweep.sh', [], { ...quiet, FAKE_CLAUDE_FAIL: '1' })
        expect(read(pendingState('failures')).trim()).toBe('1')
        expect(runScript('session-log-sweep.sh', ['--dry-run'], quiet)).toBe('')
        writeFileSync(pendingState('retry-after'), `${nowSeconds() - 1}\n`)
        expect(runScript('session-log-sweep.sh', ['--dry-run'], quiet)).toBe(
          `would log ${pending}\n`,
        )
        runScript('session-log-sweep.sh', [], quiet)
        expect(calls().map((call) => call.session_id)).toEqual(['bbbb-pending'])
        expect(existsSync(pendingState('failures'))).toBe(false)
        expect(existsSync(pendingState('retry-after'))).toBe(false)
      })

      it('doubles the wait with each failure, then gives up until the session grows', () => {
        const failing = { ...quiet, FAKE_CLAUDE_FAIL: '1', SATCHEL_SESSION_LOG_MAX_FAILURES: '3' }
        const expireRetry = () =>
          writeFileSync(pendingState('retry-after'), `${nowSeconds() - 1}\n`)
        runScript('session-log-sweep.sh', [], failing)
        expect(retryAfter() - nowSeconds()).toBeLessThanOrEqual(60 * 60)
        expireRetry()
        runScript('session-log-sweep.sh', [], failing)
        expect(retryAfter() - nowSeconds()).toBeGreaterThan(60 * 60)
        expireRetry()
        runScript('session-log-sweep.sh', [], failing)
        expect(read(fakeFile('count')).trim()).toBe('3')
        expect(existsSync(pendingState('retry-after'))).toBe(false)
        expect(runScript('session-log-sweep.sh', ['--dry-run'], quiet)).toBe('')
        appendFileSync(pending, userLine('one more thing to do', '2026-11-20T12:00:00Z'))
        ageMinutes(pending, 30)
        expect(runScript('session-log-sweep.sh', ['--dry-run'], quiet)).toBe(
          `would log ${pending}\n`,
        )
      })
    })

    it('refuses to run when the session log is off, and on unknown arguments', () => {
      expect(() => runScript('session-log-sweep.sh', [], { SATCHEL_SESSION_LOG: 'off' })).toThrow()
      expect(() => runScript('session-log-sweep.sh', ['--bogus'])).toThrow()
    })
  })
})
