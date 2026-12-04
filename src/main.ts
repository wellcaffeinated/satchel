// Wiring and startup: config, store, app, listen, graceful shutdown.
import { readFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import type { Server } from 'node:http'
import { createAuthMiddleware } from './auth/auth.ts'
import { authModeNames, CONFIG_VARIABLES, type Config, loadConfig } from './config.ts'
import { resolveEnvFiles } from './env-files.ts'
import { log } from './log.ts'
import { type App, createApp } from './server/app.ts'
import { drainServer } from './server/http-shutdown.ts'
import { createStore } from './store/index.ts'
import type { Store } from './types.ts'

const SHUTDOWN_DEADLINE_MS = 1000 * 10
const IN_FLIGHT_GRACE_MS = 1000 * 3
const PACKAGE_JSON_URL = new URL('../package.json', import.meta.url)

async function packageVersion(): Promise<string> {
  const parsed: unknown = JSON.parse(await readFile(PACKAGE_JSON_URL, 'utf8'))
  if (typeof parsed !== 'object' || parsed === null || !('version' in parsed)) return '0.0.0'
  return typeof parsed.version === 'string' ? parsed.version : '0.0.0'
}

function listen(options: { app: App; config: Config }): Promise<Server> {
  const { app, config } = options
  return new Promise((resolve, reject) => {
    const server = app.express.listen(config.port, config.host, (error?: Error) => {
      if (error) return reject(error)
      resolve(server)
    })
  })
}

function boundAddress(server: Server, config: Config): string {
  const address = server.address()
  if (address === null || typeof address === 'string') return `${config.host}:${config.port}`
  return `${address.address}:${address.port}`
}

function installShutdown(options: { server: Server; app: App; store: Store }): void {
  const { server, app, store } = options
  const state = { stopping: false }

  const shutdown = async (signal: string) => {
    if (state.stopping) return
    state.stopping = true
    log.info('shutting down', { signal })
    setTimeout(() => {
      log.warn('shutdown timed out; exiting')
      process.exit(1)
    }, SHUTDOWN_DEADLINE_MS).unref()
    await drainServer({ server, endStreams: app.close, graceMs: IN_FLIGHT_GRACE_MS })
    await store.close()
    log.info('stopped')
    process.exit(0)
  }

  for (const signal of ['SIGTERM', 'SIGINT']) {
    process.once(signal, () => void shutdown(signal))
  }
}

function readSecretFile(path: string): string {
  return readFileSync(path, 'utf8')
}

function configOrExit(): Config {
  const files = resolveEnvFiles({
    env: process.env,
    names: CONFIG_VARIABLES,
    readFile: readSecretFile,
  })
  const result = files.ok ? loadConfig(files.env) : files
  if (result.ok) return result.config
  log.error(`config: ${result.error}`)
  process.exit(1)
}

async function main(): Promise<void> {
  const config = configOrExit()

  const store = await createStore({
    dataDir: config.dataDir,
    modelsDir: config.modelsDir,
    embedModel: config.embedModel,
    timeZone: config.timeZone,
  })
  const app = createApp({
    store,
    authenticate: createAuthMiddleware({
      auth: config.auth,
      onError: (error) => log.debug('access jwt rejected', { error: String(error) }),
      onReject: (presented) => log.debug('request rejected', { ...presented }),
    }),
    log,
    version: await packageVersion(),
    loopbackHostsOnly: config.auth.none,
    timeZone: config.timeZone,
  })
  const server = await listen({ app, config })
  installShutdown({ server, app, store })

  log.info(
    `satchel listening on ${boundAddress(server, config)}, auth: ${authModeNames(config.auth).join(', ')}, data: ${config.dataDir}, models: ${config.modelsDir}, embed: ${config.embedModel}`,
  )
}

main().catch((error: unknown) => {
  log.error('startup failed', { error: String(error) })
  process.exit(1)
})
