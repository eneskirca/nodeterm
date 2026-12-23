// Real-layout fixture for issue #1479 (scripts/subagent-list-layout.test.ts): the REAL SubagentRows
// and card store under the real stylesheet, inside the card modal's column and the sessions
// sidebar's list. The frames around it are stand-ins that carry the real class names in the order
// CardModal.tsx and SessionsSidebar.tsx put them; their heights are the ones the app measured
// (header 51px, or 87px when its actions wrap on the narrowest modal; meta bar 67px).
import { createRoot, type Root } from 'react-dom/client'
import { SIDEBAR_FOLD_ABOVE, SubagentRows } from '../../src/renderer/components/SubagentRows'
import { useAgentNodes } from '../../src/renderer/state/agentNodes'
import { useSubagentFold } from '../../src/renderer/state/subagentFold'

const frame = (): Promise<void> => new Promise((resolve) => requestAnimationFrame(() => resolve()))
// Past the modal's 160ms pop-in: a rect read while it is scaled is not the layout.
const settle = async (): Promise<void> => {
  await frame()
  await frame()
  await new Promise((resolve) => setTimeout(resolve, 260))
}
const assert = (ok: boolean, message: string): void => {
  if (!ok) throw new Error(message)
}
const q = <T extends HTMLElement = HTMLElement>(selector: string): T => {
  const el = document.querySelector<T>(selector)
  if (!el) throw new Error(`missing ${selector}`)
  return el
}
const rect = (selector: string): DOMRect => q(selector).getBoundingClientRect()

/** `total` cards under the node, started in order; the LAST `working` stay working. */
function fanOut(total: number, working: number): void {
  const store = useAgentNodes.getState()
  store.clearForParent('orch')
  useSubagentFold.setState({ choice: {} })
  for (let i = 0; i < total; i++) {
    store.start(`a${i}`, { parentNodeId: 'orch', type: 'Explore', label: `Task ${i + 1} of the fan-out`, startedAt: 1000 + i })
  }
  for (let i = 0; i < total - working; i++) useAgentNodes.getState().finish(`a${i}`, {})
}

interface ModalCase {
  width: number
  height: number
  header: number
  /** A fixed strip between the list and the body, like the pull requests section. */
  strip?: number
}

function Modal({ width, height, header, strip }: ModalCase): JSX.Element {
  return (
    <div className="kanban-modal" style={{ width, height }}>
      <div className="kanban-modal__header" style={{ height: header }} />
      <div className="kanban-meta" style={{ height: 67 }} />
      <SubagentRows parentNodeId="orch" variant="list" />
      {strip ? <div className="card-pulls" style={{ height: strip, flex: '0 0 auto' }} /> : null}
      <div className="kanban-modal__body">
        <div className="kanban-modal__main">
          <div className="kanban-modal__pane" data-kind="terminal">
            <div className="kanban-modal__termwrap">
              <div className="kanban-modal__term" />
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}

const SESSIONS = ['API server', 'Orchestrator', 'Frontend', 'Tests', 'Docs', 'Shell']
function Sidebar(): JSX.Element {
  return (
    <div className="sessions-sidebar" style={{ position: 'relative', top: 0, left: 0, maxHeight: 520 }}>
      <div className="sessions-sidebar__body">
        {SESSIONS.map((name) => (
          <div key={name} className="ss-rowdrop">
            <div className="ss-row" style={{ height: 28 }}>
              {name}
            </div>
            {name === 'Orchestrator' && <SubagentRows parentNodeId="orch" />}
          </div>
        ))}
      </div>
    </div>
  )
}

let root: Root | null = null
async function mount(node: JSX.Element): Promise<void> {
  // A fresh mount each time: the card modal's fold is decided when the list opens.
  root?.unmount()
  root = createRoot(q('#root'))
  root.render(node)
  await settle()
}

/** The control is whole, inside `inside`, and nothing covers its centre. */
function clickable(selector: string, inside: string, label: string): void {
  const r = rect(selector)
  const box = rect(inside)
  assert(r.height >= 10 && r.top >= box.top - 0.5 && r.bottom <= box.bottom + 0.5, `${label}: ${selector} is clipped (${r.top}..${r.bottom} in ${box.top}..${box.bottom})`)
  const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)
  assert(!!hit && q(selector).contains(hit), `${label}: ${selector} is covered by ${hit?.className}`)
}

async function modal(c: ModalCase, label: string): Promise<{ body: number; term: number; section: number; list: number }> {
  await mount(<Modal {...c} />)
  const sheet = rect('.kanban-modal')
  const body = rect('.kanban-modal__body')
  const term = rect('.kanban-modal__term')
  const section = rect('.card-subagents')
  // Nothing may leave the sheet: it clips, and what it clips is the terminal's last rows.
  assert(body.bottom <= sheet.bottom + 0.5 && term.bottom <= sheet.bottom + 0.5, `${label}: the body overflows the modal by ${body.bottom - sheet.bottom}px`)
  // The heading that folds the list is always whole and clickable.
  clickable('.card-subagents__header', '.card-subagents', label)
  // The terminal's guarantee: 200px of body, or everything the fixed parts leave once the list has
  // given way down to its heading.
  const fixed = c.header + 67 + (c.strip ?? 0)
  const foldRow = rect('.card-subagents__head').height + 15 // the section's own padding and rule
  const most = sheet.height - 2 - fixed - foldRow
  const owed = Math.min(200, most)
  assert(body.height >= owed - 1, `${label}: the body is ${body.height}px, owed ${owed}px (${most}px possible)`)
  const list = document.querySelector<HTMLElement>('.card-subagents__list')
  return { body: body.height, term: term.height, section: section.height, list: list ? list.clientHeight : -1 }
}

async function run(): Promise<void> {
  const out: Record<string, unknown> = {}

  // --- the card modal: 30 subagents, the last 6 still working ---
  fanOut(30, 6)
  const roomy = await modal({ width: 1232, height: 656, header: 51 }, 'roomy')
  out.roomy = roomy
  assert(roomy.section <= 175, `roomy: the section is ${roomy.section}px with thirty rows`)
  assert(roomy.term >= 300, `roomy: the terminal keeps only ${roomy.term}px`)
  const list = q('.card-subagents__list')
  assert(list.clientHeight <= 132 && list.scrollHeight > 600, `roomy: the list is ${list.clientHeight}px of ${list.scrollHeight}px`)
  assert(getComputedStyle(list).overflowY === 'auto', 'roomy: the list does not scroll on its own')
  // It opened at its first working row (the 25th), not at the finished ones above it.
  const firstWorking = q('.card-subagents__list .subagent-row--working')
  const offset = firstWorking.getBoundingClientRect().top - list.getBoundingClientRect().top
  assert(Math.abs(offset) <= 1, `roomy: the first working row is ${offset}px from the list's top`)
  assert(firstWorking.textContent!.includes('Task 25 '), `roomy: first working row is "${firstWorking.textContent}"`)
  // The list scrolls back to the finished rows without moving the terminal.
  list.scrollTop = 0
  await frame()
  assert(list.scrollTop === 0 && Math.abs(rect('.kanban-modal__term').height - roomy.term) < 0.5, 'roomy: scrolling the list moved the terminal')
  // Folding it hands the height to the terminal; unfolding takes back no more than the cap.
  q('.card-subagents__header').click()
  await settle()
  const folded = rect('.card-subagents').height
  assert(folded <= 40 && !document.querySelector('.card-subagents__list'), `roomy: folded, the section is ${folded}px`)
  assert(rect('.kanban-modal__term').height >= roomy.term + 100, 'roomy: folding did not give the height to the terminal')
  q('.card-subagents__header').click()
  await settle()
  assert(Math.abs(rect('.kanban-modal__term').height - roomy.term) < 0.5, 'roomy: unfolding did not return to the same height')

  // A modal too short for the cap and the terminal: the LIST gives way, the terminal keeps 200px.
  fanOut(30, 6)
  const mid = await modal({ width: 976, height: 456, header: 51 }, 'mid')
  out.mid = mid
  assert(mid.list > 40 && mid.list < 132, `mid: the list is ${mid.list}px, it should have given way a little`)
  fanOut(30, 6)
  out.short = await modal({ width: 976, height: 356, header: 51 }, 'short')
  // The smallest modal the resize allows, with its header wrapped onto two lines.
  fanOut(30, 6)
  out.smallest = await modal({ width: 480, height: 340, header: 87 }, 'smallest')
  // …and with a fixed strip between the list and the body, where 200px cannot be had at all.
  fanOut(30, 6)
  out.strip = await modal({ width: 976, height: 356, header: 51, strip: 90 }, 'strip')

  // Opened while nothing is working: one line, and the terminal has the rest.
  fanOut(30, 0)
  const idle = await modal({ width: 1232, height: 656, header: 51 }, 'idle')
  out.idle = idle
  assert(idle.section <= 40 && idle.list === -1, `idle: the section is ${idle.section}px`)
  assert(idle.term >= roomy.term + 100, `idle: the terminal is ${idle.term}px`)

  // --- the sessions sidebar: the same thirty under one of six sessions ---
  fanOut(30, 6)
  await mount(<Sidebar />)
  const sideBody = rect('.sessions-sidebar__body')
  const block = rect('.ss-subagents')
  const sideList = q('.ss-subagents__list')
  out.sidebar = { block: block.height, list: sideList.clientHeight, scroll: sideList.scrollHeight }
  assert(block.height <= 175, `sidebar: one session's subagents take ${block.height}px`)
  assert(sideList.clientHeight <= 139 && sideList.scrollHeight > 600 && getComputedStyle(sideList).overflowY === 'auto', 'sidebar: the list is not capped and scrolling')
  // Every session is still in view: the fan-out pushed none of them out of the sidebar.
  for (const row of document.querySelectorAll('.ss-row')) {
    const r = row.getBoundingClientRect()
    assert(r.top >= sideBody.top - 0.5 && r.bottom <= sideBody.bottom + 0.5, `sidebar: "${row.textContent}" is out of view`)
  }
  clickable('.ss-subagents__header', '.sessions-sidebar__body', 'sidebar')
  // Opened at the working ones here too: the last row (working) is in the list's view.
  const last = [...sideList.querySelectorAll('.subagent-row')].at(-1)!.getBoundingClientRect()
  const view = sideList.getBoundingClientRect()
  assert(last.top >= view.top - 0.5 && last.bottom <= view.bottom + 0.5, 'sidebar: the newest working row is under the cap')
  // A short list is drawn as it always was: its rows, nothing else, nothing to scroll.
  fanOut(SIDEBAR_FOLD_ABOVE, 2)
  await mount(<Sidebar />)
  assert(!document.querySelector('.ss-subagents__header') && !document.querySelector('.ss-subagents__list'), 'sidebar: a short list got a fold row')
  const short = q('.ss-subagents')
  assert(short.children.length === SIDEBAR_FOLD_ABOVE && short.scrollHeight <= short.clientHeight, 'sidebar: a short list scrolls')

  q('#result').textContent = 'PASS ' + JSON.stringify(out)
}
run().catch((error: Error) => {
  q('#result').textContent = 'FAIL ' + error.message
})
