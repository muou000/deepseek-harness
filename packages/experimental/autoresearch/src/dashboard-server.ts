/**
 * Per-workspace local HTTP + SSE dashboard server manager.
 * Keyed by normalized `workCwd` so multiple DSH Sessions never cross-talk.
 * @module @muou000/dsh-autoresearch/dashboard-server
 */

import { existsSync, readFileSync } from 'node:fs'
import { createServer } from 'node:http'
import type { Server, ServerResponse } from 'node:http'
import { join, resolve } from 'node:path'
import { renderLiveDashboard } from './dashboard.ts'
import { AutoresearchError } from './error.ts'
import { readSessionConfig, rebuildState } from './ledger.ts'
import { LOG_FILE } from './paths.ts'

interface WorkspaceDashboard {
  readonly server: Server
  readonly port: number
  readonly url: string
  readonly clients: Set<ServerResponse>
}

function normalizeKey(workCwd: string): string {
  const abs = resolve(workCwd)
  return process.platform === 'win32' ? abs.toLowerCase() : abs
}

/** Manages one loopback HTTP + SSE server per active research directory. */
export class DashboardServerManager {
  private readonly servers = new Map<string, WorkspaceDashboard>()
  private readonly starting = new Map<string, Promise<{ port: number; url: string }>>()

  /**
   * Ensure a live dashboard server is listening for `workCwd`.
   * @param workCwd - effective research directory.
   * @param projectCwd - project directory holding `.auto/config.json`.
   * @returns loopback port and URL.
   */
  ensure(workCwd: string, projectCwd: string = workCwd): Promise<{ port: number; url: string }> {
    const key = normalizeKey(workCwd)
    const existing = this.servers.get(key)
    if (existing !== undefined) {
      return Promise.resolve({ port: existing.port, url: existing.url })
    }
    const pending = this.starting.get(key)
    if (pending !== undefined) return pending

    const clients = new Set<ServerResponse>()
    const srv = createServer((req, res) => {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1')
      if (url.pathname === '/events') {
        res.writeHead(200, {
          'Content-Type': 'text/event-stream',
          'Cache-Control': 'no-cache',
          Connection: 'keep-alive',
        })
        res.write('retry: 2000\n\n')
        clients.add(res)
        req.on('close', () => {
          clients.delete(res)
        })
        return
      }
      if (url.pathname === '/autoresearch.jsonl') {
        const log = join(workCwd, LOG_FILE)
        if (!existsSync(log)) {
          res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' })
          res.end('ledger not found (no active session)')
          return
        }
        res.writeHead(200, { 'Content-Type': 'application/x-ndjson; charset=utf-8' })
        res.end(readFileSync(log, 'utf8'))
        return
      }
      if (url.pathname === '/' || url.pathname === '') {
        const cfg = readSessionConfig(projectCwd)
        const state = rebuildState(workCwd, {
          maxIterations: Number(cfg.maxIterations) || 20,
          consecutiveFailures: Number(cfg.consecutiveFailures) || 3,
        })
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
        res.end(renderLiveDashboard(state))
        return
      }
      res.writeHead(404)
      res.end('not found')
    })

    const promise = new Promise<{ port: number; url: string }>((resolveStart, rejectStart) => {
      srv.on('error', (err) => {
        this.starting.delete(key)
        rejectStart(err)
      })
      srv.listen(0, '127.0.0.1', () => {
        this.starting.delete(key)
        const addr = srv.address()
        if (addr && typeof addr === 'object') {
          const port = addr.port
          const url = `http://127.0.0.1:${port}`
          this.servers.set(key, { server: srv, port, url, clients })
          resolveStart({ port, url })
        } else {
          rejectStart(new AutoresearchError('dashboard server failed to bind', 'AUTORESEARCH_UNAVAILABLE'))
        }
      })
    })
    this.starting.set(key, promise)
    return promise
  }

  /**
   * Notify SSE listeners attached to `workCwd`'s dashboard that the ledger changed.
   * @param workCwd - effective research directory.
   */
  broadcast(workCwd: string): void {
    const entry = this.servers.get(normalizeKey(workCwd))
    if (entry === undefined) return
    for (const res of entry.clients) {
      if (res.destroyed) {
        entry.clients.delete(res)
        continue
      }
      try {
        res.write(`event: jsonl-updated\ndata: ${Date.now()}\n\n`)
      } catch (_brokenClient) {
        entry.clients.delete(res)
      }
    }
  }

  /**
   * Return the running dashboard URL for `workCwd`, if any.
   * @param workCwd - effective research directory.
   * @returns server URL record, or `null` when not started.
   */
  info(workCwd: string): { url: string } | null {
    const entry = this.servers.get(normalizeKey(workCwd))
    return entry === undefined ? null : { url: entry.url }
  }

  /**
   * Close every active dashboard HTTP server and disconnect all SSE clients.
   */
  async closeAll(): Promise<void> {
    const entries = [...this.servers.values()]
    this.servers.clear()
    this.starting.clear()
    await Promise.all(entries.map(entry => new Promise<void>((resolveClose) => {
      for (const client of entry.clients) {
        try {
          client.end()
        } catch (_alreadyClosed) {
          // Ignore sockets already torn down by the peer.
        }
      }
      entry.clients.clear()
      entry.server.close(() => {
        resolveClose()
      })
    })))
  }
}
