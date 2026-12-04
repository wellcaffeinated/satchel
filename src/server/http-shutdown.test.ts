import { Agent, createServer, request, type Server } from 'node:http'
import { setTimeout as delay } from 'node:timers/promises'
import { afterEach, describe, expect, it } from 'vitest'
import { drainServer } from './http-shutdown.ts'

const open: Server[] = []
const noStreams = () => Promise.resolve()

async function listen(handler: Parameters<typeof createServer>[1]): Promise<{
  server: Server
  port: number
}> {
  const server = createServer(handler)
  open.push(server)
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  if (address === null || typeof address === 'string') throw new Error('no TCP address')
  return { server, port: address.port }
}

function get(port: number, agent?: Agent): Promise<string> {
  return new Promise((resolve, reject) => {
    request({ port, host: '127.0.0.1', agent }, (res) => {
      const chunks: Buffer[] = []
      res.on('data', (chunk: Buffer) => chunks.push(chunk))
      res.on('end', () => resolve(Buffer.concat(chunks).toString()))
      res.on('error', reject)
    })
      .on('error', reject)
      .end()
  })
}

async function timed(work: Promise<unknown>): Promise<number> {
  const started = Date.now()
  await work
  return Date.now() - started
}

afterEach(() => {
  for (const server of open.splice(0)) server.closeAllConnections()
})

describe('drainServer', () => {
  it('closes a keep-alive connection that is idle', async () => {
    const { server, port } = await listen((_req, res) => void res.end('ok'))
    const agent = new Agent({ keepAlive: true })
    expect(await get(port, agent)).toBe('ok')
    expect(await timed(drainServer({ server, endStreams: noStreams, graceMs: 5000 }))).toBeLessThan(
      1000,
    )
    agent.destroy()
  })

  it('lets a request that is in flight finish its response', async () => {
    const { server, port } = await listen((_req, res) => {
      res.write('par')
      setTimeout(() => res.end('tial'), 300)
    })
    const response = get(port)
    await delay(100)
    await drainServer({ server, endStreams: noStreams, graceMs: 5000 })
    expect(await response).toBe('partial')
  })

  it('cuts a stream that never ends once the grace has passed', async () => {
    const { server, port } = await listen((_req, res) => void res.write('data: hi\n\n'))
    const response = get(port).catch(() => 'cut')
    await delay(100)
    const elapsed = await timed(drainServer({ server, endStreams: noStreams, graceMs: 300 }))
    expect(elapsed).toBeGreaterThanOrEqual(250)
    expect(elapsed).toBeLessThan(2000)
    expect(await response).toBe('cut')
  })

  it('asks streams to end before it waits', async () => {
    const ends: Array<() => void> = []
    const { server, port } = await listen((_req, res) => {
      res.write('data: hi\n\n')
      ends.push(() => res.end())
    })
    const response = get(port)
    await delay(100)
    const elapsed = await timed(
      drainServer({
        server,
        endStreams: async () => {
          for (const end of ends) end()
        },
        graceMs: 5000,
      }),
    )
    expect(elapsed).toBeLessThan(1000)
    expect(await response).toBe('data: hi\n\n')
  })
})
