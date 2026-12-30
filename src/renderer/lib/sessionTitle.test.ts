import { afterEach, describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { createAgentStatusSession } from '../state/agentStatus'
import { sessionNameFromTitle } from './sessionTitle'

describe('sessionNameFromTitle', () => {
  it('reads one name from every frame of a spinner', () => {
    for (const frame of ['✳', '✳\uFE0F', '◐', '◑', '◒', '◓', '⠂', '⠐', '⠋']) {
      expect(sessionNameFromTitle(`${frame} Fix login`), frame).toBe('Fix login')
    }
    expect(sessionNameFromTitle('  Fix login ')).toBe('Fix login')
  })

  it('keeps a symbol that belongs to the name', () => {
    expect(sessionNameFromTitle('🚀 Launch')).toBe('🚀 Launch')
    expect(sessionNameFromTitle('✳Launch')).toBe('✳Launch') // no space: not a status prefix
    expect(sessionNameFromTitle('Turn ◐ around')).toBe('Turn ◐ around')
  })

  it('a bare spinner, an empty title and a prompt title carry no name', () => {
    for (const t of ['✳', '◐ ', '', '   ', 'me@host: ~/dir', '✳ me@host: ~/dir', '/usr/bin']) {
      expect(sessionNameFromTitle(t), t).toBeNull()
    }
  })
})

describe('an animated title and the persisted status table', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('writes the table once per name, not once per frame', () => {
    const setItem = vi.fn()
    vi.stubGlobal('localStorage', { getItem: () => null, setItem, removeItem: () => {} })
    const { store } = createAgentStatusSession('test.sessionTitle')
    const feed = (raw: string): void => {
      const name = sessionNameFromTitle(raw)
      if (name) store.getState().setSession('n1', name)
    }
    for (let i = 0; i < 60; i++) feed(`${'◐◑'[i % 2]} Fix login`)
    feed('✳ Fix login')
    expect(setItem).toHaveBeenCalledTimes(1)
    expect(store.getState().byId['n1'].session).toBe('Fix login')

    feed('◐ Write tests')
    expect(setItem).toHaveBeenCalledTimes(2)
  })

  it('TerminalNode hands setSession the cleaned name, never the raw title', () => {
    const src = readFileSync(join(__dirname, '../nodes/TerminalNode.tsx'), 'utf8')
    const listener = src.slice(src.indexOf('term.onTitleChange('), src.indexOf('term.onTitleChange(') + 900)
    expect(listener).toContain('sessionNameFromTitle(t)')
    expect(src.match(/\.setSession\(/g)).toHaveLength(1)
  })
})
