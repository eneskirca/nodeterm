// The dialog watch (src/core/agents/dialog-watch.ts) does nothing until a SHELL constructs it, feeds
// it and starts it, and a shell that leaves one hookup out still compiles and still passes the
// watch's own suite, which drives the class directly. Pinned at source level, like the station
// notice's wiring (station-notice-wiring.test.ts), for both shells.
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'fs'
import { join } from 'path'

const read = (rel: string): string =>
  readFileSync(join(__dirname, '..', rel), 'utf8').replace(/\r\n/g, '\n')

/** The object literal handed to `new DialogWatch({ … })`. */
function watchDeps(source: string): string {
  const start = source.indexOf('new DialogWatch({')
  expect(start, 'new DialogWatch({ not found: this guard is looking at the wrong file').toBeGreaterThan(-1)
  const end = source.indexOf('\n  })', start)
  expect(end).toBeGreaterThan(start)
  return source.slice(start, end)
}

const COMMON = [
  'sessions: () => ptyManager.agentSessions()',
  'lastEventAt: (id) => mirrorEntry(id)?.updatedAt',
  // A restored session is not a first run: without this every one of them is read after a restart.
  'sessionKnown: (id) => !!mirrorEntry(id)?.sessionId',
  'ptyManager.readChatScreen(id, capabilityAgentId(agentId as AgentId))'
]

describe('both shells construct, feed and start the dialog watch', () => {
  it('desktop: through the hook-event path and the station monitor', () => {
    const src = read('main/index.ts')
    const deps = watchDeps(src)
    for (const line of COMMON) expect(deps).toContain(line)
    expect(deps).toContain('emit: emitAgentStatus')
    expect(deps).toContain('reportAtDialog: (id, on) => stationNotices.reportAtDialog(id, on)')
    expect(src).toContain('dialogWatch.start()')
  })

  it('Server Edition: through wireAgentStatus\'s emit, the notice only with canvas control on', () => {
    const src = read('server/index.ts')
    const deps = watchDeps(src)
    for (const line of COMMON) expect(deps).toContain(line)
    expect(deps).toContain('emit: emitAgentEvent')
    expect(deps).toContain('reportAtDialog: (id, on) => canvasControl?.stationNotices.reportAtDialog(id, on)')
    expect(src.slice(src.indexOf('new DialogWatch({'))).toMatch(/\n {2}\}\)\.start\(\)/)
    // …and the emit it is handed is the hook-event path itself, not a second broadcaster.
    expect(read('server/agent-status.ts')).toMatch(/antigravityContextTail,\n\s+emit\n/)
  })
})
