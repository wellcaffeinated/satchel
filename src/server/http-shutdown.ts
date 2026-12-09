// Drains an HTTP server for shutdown. `server.close()` waits for every connection, and a
// keep-alive connection or an open SSE stream never ends on its own, so idle ones are closed
// as they free up, long-lived streams are asked to end, and whatever is left after a short
// grace is cut.
import type { Server } from 'node:http'

const IDLE_SWEEP_MS = 100

export interface HttpShutdownOptions {
  server: Server
  /** Ends long-lived streams that HTTP-level closing does not reach (SSE). */
  endStreams: () => Promise<void>
  /** How long in-flight requests get to finish before their sockets are destroyed. */
  graceMs: number
}

export async function drainServer(options: HttpShutdownOptions): Promise<void> {
  const { server, endStreams, graceMs } = options
  const closed = new Promise<void>((resolve) => server.close(() => resolve()))
  // close() stops accepting and closes idle sockets once; later ones go idle after their reply.
  server.closeIdleConnections()
  const sweep = setInterval(() => server.closeIdleConnections(), IDLE_SWEEP_MS)
  const cut = setTimeout(() => server.closeAllConnections(), graceMs)
  try {
    await endStreams()
    await closed
  } finally {
    clearInterval(sweep)
    clearTimeout(cut)
  }
}
