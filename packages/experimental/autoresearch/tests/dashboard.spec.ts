import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { DashboardServerManager } from '../src/dashboard-server.ts'
import { renderDashboard, renderLiveDashboard } from '../src/dashboard.ts'
import { appendLedgerEntry, rebuildState } from '../src/ledger.ts'

const dirs: string[] = []
function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-ar-dash-'))
  dirs.push(dir)
  return dir
}

afterEach(() => {
  while (dirs.length > 0) {
    const dir = dirs.pop()
    if (dir) rmSync(dir, { recursive: true, force: true })
  }
})

describe('dashboard', () => {
  it('renders static and live HTML safely with SVG trend and revisit marker', () => {
    const cwd = tempDir()
    appendLedgerEntry(cwd, { type: 'config', segment: 1, name: '<script>x</script>', metricName: 'time_ms', direction: 'lower' })
    appendLedgerEntry(cwd, { type: 'run', run: 1, status: 'keep', metric: 50, description: 'baseline', commit: 'aaaaaaa' })
    appendLedgerEntry(cwd, { type: 'run', run: 2, status: 'keep', metric: 40, description: 'retry <b>', commit: 'bbbbbbb', asi: { revisits_run: 1 } })
    const state = rebuildState(cwd)

    const staticHtml = renderDashboard(state)
    expect(staticHtml).toContain('&lt;script&gt;x&lt;/script&gt;')
    expect(staticHtml).not.toContain('<script>x</script>')
    expect(staticHtml).toContain('<svg ')
    expect(staticHtml).toContain('Revisiting #1')
    expect(staticHtml).not.toContain('EventSource')

    const liveHtml = renderLiveDashboard(state)
    expect(liveHtml).toContain("new EventSource('/events')")
  })

  it('serves isolated per-workspace dashboards and shuts down cleanly', async () => {
    const dirA = tempDir()
    const dirB = tempDir()
    appendLedgerEntry(dirA, { type: 'config', segment: 1, name: 'ws-a', metricName: 'ms', direction: 'lower' })
    appendLedgerEntry(dirB, { type: 'config', segment: 1, name: 'ws-b', metricName: 'ms', direction: 'lower' })

    const manager = new DashboardServerManager()
    try {
      const a = await manager.ensure(dirA)
      const b = await manager.ensure(dirB)
      expect(a.url).not.toBe(b.url)
      const bodyA = await (await fetch(a.url)).text()
      const bodyB = await (await fetch(b.url)).text()
      expect(bodyA).toContain('ws-a')
      expect(bodyB).toContain('ws-b')
      const jsonlA = await (await fetch(`${a.url}/autoresearch.jsonl`)).text()
      expect(jsonlA).toContain('ws-a')
    } finally {
      await manager.closeAll()
    }
    expect(manager.info(dirA)).toBeNull()
    expect(manager.info(dirB)).toBeNull()
  })
})
