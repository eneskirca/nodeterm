// @vitest-environment jsdom
//
// The bar is how a person remembers what a node is for, and how they delete "proceed". Pinned:
//  - nothing renders until the node has a prompt (a plain terminal carries no empty strip),
//  - COMPACT by default: only the latest prompt, with a `+N` toggle that opens every prompt oldest
//    first and closes again (one row = one terminal resize ever, not one per prompt),
//  - each row has its own ×, and it removes exactly that prompt,
//  - clicking a row sends that prompt again (the original, not the one-line copy), says "Sent", and when
//    it cannot be sent safely says why in a toast instead of typing anything,
//  - removing the last prompt removes the bar, and a later prompt brings it back.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { useAgentStatus } from '../state/agentStatus'
import { useNodePrompts } from '../state/nodePrompts'
import { NodePromptBar } from './NodePromptBar'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let host: HTMLElement
let root: Root
// The bar sends through core's chat-prompt path and asks the kernel who owns the pane first, the
// same two calls the chat composer makes. `owner` is what a live claude pane answers on this host.
const claudePane = { panePid: 10, tty: '/dev/pts/3', command: 'node', argv: ['node /usr/local/bin/claude --resume x'] }
const sendChatPrompt = vi.fn(
  async (_id: string, _text: string, _agent: string): Promise<boolean | 'pasted-not-submitted' | { blocked: 'screen'; dialog: string | null }> => true
)
const paneOwner = vi.fn(async (_id: string): Promise<typeof claudePane | null> => claudePane)
const sendText = vi.fn(async (): Promise<boolean> => true)
const toasts: string[] = []
const onToast = (e: Event): void => {
  toasts.push((e as CustomEvent<{ message: string }>).detail.message)
}
const flush = (): Promise<void> => act(async () => {})

const record = (nodeId: string, ...texts: string[]): void => {
  for (const t of texts) useNodePrompts.getState().record(nodeId, t)
}
const mount = (nodeId = 'n1', agentId: string | undefined = 'claude'): void => {
  act(() => root.render(<NodePromptBar nodeId={nodeId} agentId={agentId} />))
}
const click = (el: Element | null | undefined): void => {
  if (!el) throw new Error('element not found')
  act(() => {
    el.dispatchEvent(new MouseEvent('click', { bubbles: true }))
  })
}
const rows = (): string[] =>
  [...host.querySelectorAll('.prompt-bar__send')].map((n) => n.textContent ?? '')

beforeEach(() => {
  sendChatPrompt.mockReset().mockResolvedValue(true)
  paneOwner.mockReset().mockResolvedValue(claudePane)
  sendText.mockClear()
  toasts.length = 0
  window.addEventListener('nodeterm:toast', onToast)
  // `sendText` is here only to prove the bar never takes the ungated path.
  ;(window as unknown as { nodeTerminal: unknown }).nodeTerminal = { pty: { sendChatPrompt, paneOwner, sendText } }
  useAgentStatus.setState({ byId: {} })
  localStorage.clear()
  // jsdom has no layout; the stack scrolls itself to the newest prompt on change.
  useNodePrompts.setState({ byId: {}, expanded: {} })
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(() => {
  window.removeEventListener('nodeterm:toast', onToast)
  act(() => root.unmount())
  host.remove()
})

describe('NodePromptBar', () => {
  it('renders nothing for a node with no prompts', () => {
    mount()
    expect(host.querySelector('.prompt-bar')).toBeNull()
  })

  it('shows only the latest prompt by default, with a +N toggle for the rest', () => {
    record('n1', 'build the exporter', 'use csv', 'proceed', 'yes')
    mount()
    expect(rows()).toEqual(['yes'])
    const toggle = host.querySelector('.prompt-bar__toggle')
    expect(toggle?.textContent).toBe('+3')
    expect(toggle?.getAttribute('aria-expanded')).toBe('false')
  })

  it('has no toggle for a single prompt', () => {
    record('n1', 'build the exporter')
    mount()
    expect(rows()).toEqual(['build the exporter'])
    expect(host.querySelector('.prompt-bar__toggle')).toBeNull()
  })

  it('expands to every prompt, oldest first, and collapses again', () => {
    record('n1', 'build the exporter', 'use csv', 'proceed', 'yes')
    mount()
    click(host.querySelector('.prompt-bar__toggle'))
    expect(rows()).toEqual(['build the exporter', 'use csv', 'proceed', 'yes'])
    expect(host.querySelector('.prompt-bar')?.classList.contains('prompt-bar--expanded')).toBe(true)
    const toggle = host.querySelector('.prompt-bar__toggle')
    expect(toggle?.getAttribute('aria-expanded')).toBe('true')
    click(toggle)
    expect(rows()).toEqual(['yes'])
  })

  it('shares its open state between two views of the same node (node header and card modal)', () => {
    record('n1', 'a', 'b')
    mount()
    click(host.querySelector('.prompt-bar__toggle'))
    const other = document.createElement('div')
    document.body.appendChild(other)
    const otherRoot = createRoot(other)
    act(() => otherRoot.render(<NodePromptBar nodeId="n1" />))
    expect([...other.querySelectorAll('.prompt-bar__send')].map((n) => n.textContent)).toEqual(['a', 'b'])
    act(() => otherRoot.unmount())
    other.remove()
  })

  it('gives every row its own ×', () => {
    record('n1', 'a', 'b', 'c')
    mount()
    click(host.querySelector('.prompt-bar__toggle'))
    expect(host.querySelectorAll('.prompt-bar__remove')).toHaveLength(3)
  })

  it('removes exactly the prompt whose × was clicked, and persists it', () => {
    record('n1', 'build the exporter', 'proceed', 'use csv')
    mount()
    click(host.querySelector('.prompt-bar__toggle'))
    click(host.querySelectorAll('.prompt-bar__remove')[1])
    expect(rows()).toEqual(['build the exporter', 'use csv'])
    expect(useNodePrompts.getState().byId.n1.map((p) => p.text)).toEqual(['build the exporter', 'use csv'])
    expect(JSON.parse(localStorage.getItem('nodeterm.nodePrompts') as string).n1).toHaveLength(2)
  })

  it('removing the latest prompt while compact shows the one before it', () => {
    record('n1', 'build the exporter', 'proceed')
    mount()
    click(host.querySelector('.prompt-bar__remove'))
    expect(rows()).toEqual(['build the exporter'])
    expect(host.querySelector('.prompt-bar__toggle')).toBeNull()
  })

  it('shows a prompt that arrives while mounted', () => {
    record('n1', 'first')
    mount()
    act(() => record('n1', 'second'))
    expect(rows()).toEqual(['second'])
    expect(host.querySelector('.prompt-bar__toggle')?.textContent).toBe('+1')
  })

  it('removes the whole bar when the last prompt is deleted, and a new prompt brings it back', () => {
    record('n1', 'proceed')
    mount()
    click(host.querySelector('.prompt-bar__remove'))
    expect(host.querySelector('.prompt-bar')).toBeNull()

    act(() => record('n1', 'next task'))
    expect(rows()).toEqual(['next task'])
  })

  it("does not show another node's prompts", () => {
    record('n2', 'someone else')
    mount('n1')
    expect(host.querySelector('.prompt-bar')).toBeNull()
  })

  describe('clicking a prompt', () => {
    it('sends that prompt again and says so', async () => {
      record('n1', 'build the exporter', 'proceed')
      mount()
      click(host.querySelector('.prompt-bar__toggle'))
      click(host.querySelectorAll('.prompt-bar__send')[1])
      await flush()
      expect(sendChatPrompt).toHaveBeenCalledWith('n1', 'proceed', 'claude')
      expect(sendText).not.toHaveBeenCalled()
      expect(host.querySelector('.prompt-bar__sent')?.textContent).toBe('Sent')
      expect(toasts).toEqual([])
    })

    it('sends the original multi-line prompt, not the one-line copy', async () => {
      record('n1', 'fix the login bug\nand add a test')
      mount()
      expect(rows()).toEqual(['fix the login bug and add a test'])
      click(host.querySelector('.prompt-bar__send'))
      await flush()
      expect(sendChatPrompt).toHaveBeenCalledWith('n1', 'fix the login bug\nand add a test', 'claude')
    })

    it('does not remove the prompt', async () => {
      record('n1', 'proceed')
      mount()
      click(host.querySelector('.prompt-bar__send'))
      await flush()
      expect(rows()).toEqual(['proceed'])
    })

    // A quit agent leaves a shell — or whatever the person started next (an editor, a REPL, an ssh
    // session). Only the agent's own process is a place to type a prompt.
    it.each([
      ['a shell', { ...claudePane, command: 'zsh', argv: ['-zsh'] }],
      ['another program', { ...claudePane, command: 'ssh', argv: ['ssh prod-db'] }],
      ['a different agent', { ...claudePane, command: 'node', argv: ['node /usr/local/bin/codex'] }]
    ])('types nothing and says why when %s owns the pane', async (_what, owner) => {
      paneOwner.mockResolvedValue(owner)
      record('n1', 'proceed')
      mount()
      click(host.querySelector('.prompt-bar__send'))
      await flush()
      expect(sendChatPrompt).not.toHaveBeenCalled()
      expect(toasts[0]).toMatch(/not running/)
      expect(host.querySelector('.prompt-bar__sent')).toBeNull()
    })

    it('types nothing when the pane cannot be read', async () => {
      paneOwner.mockResolvedValue(null)
      record('n1', 'proceed')
      mount()
      click(host.querySelector('.prompt-bar__send'))
      await flush()
      expect(sendChatPrompt).not.toHaveBeenCalled()
      expect(toasts[0]).toMatch(/Could not confirm/)
    })

    it.each(['blocked', 'waiting'] as const)('types nothing and says why while the agent is %s', async (state) => {
      useAgentStatus.setState({ byId: { n1: { state, unread: false } } as never })
      record('n1', 'proceed')
      mount()
      click(host.querySelector('.prompt-bar__send'))
      await flush()
      expect(paneOwner).not.toHaveBeenCalled()
      expect(sendChatPrompt).not.toHaveBeenCalled()
      expect(toasts[0]).toMatch(/waiting for an answer/)
    })

    it('says so when core finds a dialog on the screen that no hook reported', async () => {
      sendChatPrompt.mockResolvedValue({ blocked: 'screen', dialog: 'Do you trust the files in this folder?' })
      record('n1', 'proceed')
      mount()
      click(host.querySelector('.prompt-bar__send'))
      await flush()
      expect(host.querySelector('.prompt-bar__sent')).toBeNull()
      expect(toasts[0]).toMatch(/dialog/)
    })

    it('uses the agent the hooks reported when the node carries none', async () => {
      useAgentStatus.setState({ byId: { n1: { state: 'done', agentId: 'claude', unread: false } } as never })
      record('n1', 'proceed')
      mount('n1', '')
      click(host.querySelector('.prompt-bar__send'))
      await flush()
      expect(sendChatPrompt).toHaveBeenCalledWith('n1', 'proceed', 'claude')
    })

    it('refuses a prompt too long to have been kept, with a reason', async () => {
      record('n1', 'x'.repeat(5000))
      mount()
      click(host.querySelector('.prompt-bar__send'))
      await flush()
      expect(sendChatPrompt).not.toHaveBeenCalled()
      expect(toasts[0]).toMatch(/too long/)
    })

    it('does not say Sent when the text may be pasted but unconfirmed', async () => {
      sendChatPrompt.mockResolvedValue('pasted-not-submitted')
      record('n1', 'proceed')
      mount()
      click(host.querySelector('.prompt-bar__send'))
      await flush()
      expect(host.querySelector('.prompt-bar__sent')).toBeNull()
      expect(toasts).toHaveLength(1)
      expect(toasts[0]).toMatch(/Do not resend/)
    })

    it('reports a failure to reach the node instead of throwing', async () => {
      sendChatPrompt.mockRejectedValue(new Error('ipc down'))
      record('n1', 'proceed')
      mount()
      click(host.querySelector('.prompt-bar__send'))
      await flush()
      expect(toasts[0]).toMatch(/Could not send/)
    })
  })

  // After a real click the row button kept the keyboard, and the next Enter typed "into the
  // terminal" sent the prompt a second time. A cancelled press is what keeps focus where it was.
  it('a pointer press on any of its buttons does not take the keyboard', () => {
    record('n1', 'build the exporter', 'proceed')
    mount()
    const pressed = (sel: string): boolean => {
      const el = host.querySelector(sel)
      if (!el) throw new Error(`not found: ${sel}`)
      const press = new MouseEvent('mousedown', { bubbles: true, cancelable: true })
      act(() => {
        el.dispatchEvent(press)
      })
      return press.defaultPrevented
    }
    expect(pressed('.prompt-bar__send')).toBe(true)
    expect(pressed('.prompt-bar__toggle')).toBe(true)
    expect(pressed('.prompt-bar__remove')).toBe(true)
  })

  // Node ids come from project.json, which is hand-editable and git-shared, and the id charset
  // admits these names. A bare `byId[id]` answers a member of Object.prototype for each of them.
  describe('a node id that names a member of Object.prototype', () => {
    it.each(['constructor', '__proto__', 'toString', 'hasOwnProperty'])('%s renders nothing and records nothing', (id) => {
      expect(() => mount(id)).not.toThrow()
      expect(host.querySelector('.prompt-bar')).toBeNull()
      expect(() => act(() => record(id, 'proceed'))).not.toThrow()
      expect(host.querySelector('.prompt-bar')).toBeNull()
      expect(Object.keys(useNodePrompts.getState().byId)).toEqual([])
      expect(localStorage.getItem('nodeterm.nodePrompts')).toBeNull()
    })
  })
})
