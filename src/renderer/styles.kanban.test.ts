import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

// `.replace(/\r\n/g, '\n')` on every read below: a test that reads a checked-in file must not
// care how git checked it out. Git for Windows defaults to `core.autocrlf=true`, so a Windows
// clone has CRLF working files, and a slice on a literal containing `\n` (`indexOf('}\n}')`,
// `indexOf('\n}\n')`) then matches nothing and the assertion fails on a checkout with zero local
// changes (issue #578). `.gitattributes` is the durable half of the fix; this is the half that
// survives a working tree that was checked out before it landed.
const CSS = readFileSync(join(__dirname, 'styles.css'), 'utf8').replace(/\r\n/g, '\n')
const VIEW = readFileSync(join(__dirname, 'components/kanban/KanbanView.tsx'), 'utf8').replace(/\r\n/g, '\n')

describe('Kanban column row layout', () => {
  it('stretches empty columns to the height of the tallest column without filling the viewport', () => {
    expect(VIEW).toContain('className="kanban-board__columns"')
    expect(CSS).toMatch(
      /\.kanban-board__columns\s*{[^}]*display:\s*flex;[^}]*align-items:\s*stretch;[^}]*height:\s*fit-content;/s
    )
  })
})

describe('Card modal ⌘M view stacking (issue #389 resize handles)', () => {
  // Comments stripped first: the rule's own comment names the numbers it pins.
  const bare = CSS.replace(/\/\*[\s\S]*?\*\//g, '')
  const zOf = (re: RegExp): number => {
    const m = bare.match(re)
    expect(m, `rule not found: ${re}`).toBeTruthy()
    return Number(m![1])
  }

  it('lays the ⌘M face BELOW the sheet\'s resize handles, so resize keeps working while it is open', () => {
    const overlay = zOf(
      /\.kanban-modal__pane > \.term-md,\s*\.kanban-modal__pane > \.term-chat\s*{[^}]*z-index:\s*(\d+)/
    )
    const edges = zOf(/\.kanban-modal__resize\s*{[^}]*z-index:\s*(\d+)/)
    const corners = zOf(/\.kanban-modal__resize--sw\s*{[^}]*z-index:\s*(\d+)/)
    expect(overlay).toBeLessThan(edges)
    expect(overlay).toBeLessThan(corners)
  })

  it('still covers the viewer\'s copy pill and upload note (it is the later sibling, so equal z wins)', () => {
    const overlay = zOf(
      /\.kanban-modal__pane > \.term-md,\s*\.kanban-modal__pane > \.term-chat\s*{[^}]*z-index:\s*(\d+)/
    )
    const pill = zOf(/\.term-copy-pill\s*{[^}]*z-index:\s*(\d+)/)
    const upload = zOf(/\.kanban-modal__upload\s*{[^}]*z-index:\s*(\d+)/)
    expect(overlay).toBeGreaterThanOrEqual(pill)
    expect(overlay).toBeGreaterThanOrEqual(upload)
  })
})

describe('Header menus over the columns (issue #1350)', () => {
  const bare = CSS.replace(/\/\*[\s\S]*?\*\//g, '')

  it('ranks the header strip above the board, so its Filter / Views menus cannot sink under a column', () => {
    // Under Liquid Glass both the strip and every column carry a backdrop-filter (the glass chrome
    // rule below), i.e. each is a stacking context; a menu's own z-index cannot leave the strip,
    // so the strip must outrank the columns itself.
    const header = bare.match(/\n\.kanban-header\s*{([^}]*)}/)
    expect(header, '.kanban-header rule').toBeTruthy()
    expect(header![1]).toMatch(/position:\s*relative;/)
    const z = Number(/z-index:\s*(\d+)/.exec(header![1])?.[1])
    expect(z).toBeGreaterThanOrEqual(1)
    expect(bare).toMatch(/\.kanban-header,\s*\.kanban-col,[\s\S]{0,400}backdrop-filter/)
    // The columns themselves stay unranked: equal `auto` is what let a later column win.
    expect(bare.match(/\n\.kanban-col\s*{([^}]*)}/)![1]).not.toMatch(/z-index/)
  })
})

describe('Session card top row: the status badge never gives way (issue #1493)', () => {
  // The badge was the last of a row of items that could not shrink, so a card with the team ring, a
  // subagent chip and a ports chip pushed RUNNING / NEEDS YOU past the card's edge. jsdom cannot
  // measure that (it lays nothing out); the visible result was checked in a real browser. What is
  // pinned here is the set of declarations that result rests on, and the DOM they apply to is
  // pinned in components/kanban/SessionCard.badge-layout.test.tsx.
  const bare = CSS.replace(/\/\*[\s\S]*?\*\//g, '')
  const CARD = readFileSync(join(__dirname, 'components/kanban/SessionCard.tsx'), 'utf8').replace(/\r\n/g, '\n')
  /** The body of the ONE rule whose selector list is exactly `selector`. */
  const rule = (selector: string): string => {
    const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+')
    const all = [...bare.matchAll(new RegExp(`(?:^|})\\s*${escaped}\\s*{([^}]*)}`, 'g'))]
    expect(all.length, `exactly one rule for "${selector}"`).toBe(1)
    return all[0][1]
  }

  it('the badge, the kind label and the unread dot hold their full width at the row level', () => {
    expect(rule('.kanban-card__row > :is(.kanban-badge, .kanban-card__kind, .kanban-card__unread)')).toMatch(
      /flex:\s*0 0 auto;/
    )
    // The badge is never truncated: no rule that reaches it may clip or ellipsise it.
    for (const m of bare.matchAll(/([^{}]*\.kanban-badge[^{}]*){([^}]*)}/g)) {
      expect(m[2], `rule "${m[1].trim()}"`).not.toMatch(/text-overflow|overflow:\s*hidden|flex-shrink:\s*[1-9]/)
    }
  })

  it('the title and the chips are the part that gives way: their group takes the rest and wraps', () => {
    const main = rule('.kanban-card__main')
    expect(main).toMatch(/flex:\s*1 1 0;/)
    expect(main).toMatch(/display:\s*flex;/)
    expect(main).toMatch(/flex-wrap:\s*wrap;/)
    // The title keeps a floor, so the chips drop below it instead of squeezing it to nothing.
    const floor = /flex:\s*1 1 (\d+)px;/.exec(rule('.kanban-card__main > .kanban-card__title'))
    expect(floor, 'a title floor in px').toBeTruthy()
    expect(Number(floor![1])).toBeGreaterThanOrEqual(64)
  })

  it('the chip cluster wraps, is never wider than the row, and a chip wider than a line is ellipsised', () => {
    const chips = rule('.kanban-card__chips')
    expect(chips).toMatch(/min-width:\s*0;/)
    expect(chips).toMatch(/flex-wrap:\s*wrap;/)
    // Dropped below the title, the cluster may run on under the badge, but only up to the ROW's
    // width: the row is the size container that `cqw` measures. The percentage before it is what a
    // browser without container units keeps (the cluster then wraps inside the group).
    expect(chips).toMatch(/max-width:\s*100%;[^}]*max-width:\s*100cqw;/s)
    expect(rule('.kanban-card--session > .kanban-card__row')).toMatch(/container-type:\s*inline-size;/)
    expect(rule('.kanban-card__chips:empty')).toMatch(/display:\s*none;/)
    const child = rule('.kanban-card__chips > *')
    expect(child).toMatch(/min-width:\s*0;/)
    expect(child).toMatch(/max-width:\s*100%;/)
    expect(rule('.kanban-card__chips :is(.kanban-subagent-chip, .ports-chip, .issue-ref-chip)')).toMatch(
      /overflow:\s*hidden;[^}]*text-overflow:\s*ellipsis;[^}]*white-space:\s*nowrap;/s
    )
  })

  it('a badge too wide for the title line takes the next one whole instead of being cut', () => {
    expect(rule('.kanban-card--session > .kanban-card__row')).toMatch(/flex-wrap:\s*wrap;/)
    const badge = rule('.kanban-card__row > .kanban-badge')
    expect(badge).toMatch(/max-width:\s*100%;/)
    expect(badge).toMatch(/overflow-wrap:\s*anywhere;/)
  })

  it('the card renders that structure: one wrapping group, the chips in one cluster inside it', () => {
    expect(CARD.match(/className="kanban-card__main"/g)?.length).toBe(1)
    expect(CARD.match(/className="kanban-card__chips"/g)?.length).toBe(1)
    const mainAt = CARD.indexOf('className="kanban-card__main"')
    const chipsAt = CARD.indexOf('className="kanban-card__chips"')
    const firstBadgeAt = CARD.indexOf('className="kanban-badge')
    expect(mainAt).toBeGreaterThan(0)
    expect(chipsAt).toBeGreaterThan(mainAt)
    expect(firstBadgeAt).toBeGreaterThan(chipsAt)
    // Every chip component is rendered between the cluster's opening tag and the first badge.
    for (const chip of ['<IssueRefChip', '<TeamProgressChip', '<SubagentChip', '<QueuedLaunchChip', '<PortsChip']) {
      const at = CARD.indexOf(chip)
      expect(at, chip).toBeGreaterThan(chipsAt)
      expect(at, chip).toBeLessThan(firstBadgeAt)
    }
  })
})
