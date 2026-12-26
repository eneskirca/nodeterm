import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { execFileSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  chunkTranscriptPaths,
  parseTranscriptPage,
  parseTranscriptSizes,
  parseTranscriptWindow,
  TRANSCRIPT_SIZES_MAX_COMMAND_BYTES,
  TRANSCRIPT_SIZES_MAX_PATHS,
  transcriptPageCommand,
  transcriptSizesCommand,
  transcriptWindowCommand
} from './transcript-window'

const frame = (payload: string, status = 0): string => Buffer.from(payload + `\nNODETERM_READ_STATUS:${status}\n`).toString('base64')
describe('strict transcript window framing', () => {
  it('preserves bytes rather than re-encoding UTF-8 and trims block alignment', () => {
    const r = parseTranscriptWindow('1 1 3 0\n' + frame('aé'), 2)
    expect(r.data).toEqual(Buffer.from([0xc3]))
    expect(r.newOffset).toBe(2)
  })
  it.each([
    'bad\n', '0 5 4 0\n', '0 5 5 0\n', '0 0 0 1\nAAAA',
    '0 1 1 0\n' + frame('a', 1), '0 1 1 0\n' + frame(''),
    '0 1 1 0\n' + frame('a') + '!', '0 1 1 0\n' + Buffer.from('a').toString('base64')
  ])('rejects malformed, oversized, failed or short responses: %s', response => {
    expect(() => parseTranscriptWindow(response, 4)).toThrow()
  })
  it.each([-1, 1.5, NaN, Infinity])('rejects an invalid offset %s before invoking a shell', offset => {
    expect(() => transcriptWindowCommand('/fixture', offset, 1024)).toThrow()
  })
  it('reads the absent marker as an empty, absent window — and only the exact marker', () => {
    expect(parseTranscriptWindow('NODETERM_ABSENT\n', 4)).toMatchObject({ absent: true, data: Buffer.alloc(0) })
    for (const reply of ['NODETERM_ABSENT', 'NODETERM_ABSENT\n0 0 0 1\n', 'x NODETERM_ABSENT\n']) {
      expect(() => parseTranscriptWindow(reply, 4)).toThrow()
    }
  })
  it.each([0, -1, 1.5, Infinity, 1024 * 1024 + 1])('rejects an invalid cap %s', cap => {
    expect(() => transcriptWindowCommand('/fixture', null, cap)).toThrow()
  })
})

// Generated shell: run it for real, as the other remote scripts are (a composed fixture cannot tell
// you what `sh` does with it).
describe.skipIf(process.platform === 'win32')('transcript window command under a real /bin/sh', () => {
  let dir: string
  beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'nt-window-')) })
  afterEach(() => rmSync(dir, { recursive: true, force: true }))
  const run = (path: string, offset: number | null): string =>
    execFileSync('/bin/sh', ['-c', transcriptWindowCommand(path, offset, 1024)], { encoding: 'utf8' })

  it('answers a missing file — or a missing project directory — with the marker and status 0', () => {
    for (const path of [join(dir, "not ' yet.jsonl"), join(dir, 'no-project-dir', 'x.jsonl')]) {
      const stdout = run(path, null)
      expect(stdout).toBe('NODETERM_ABSENT\n')
      expect(parseTranscriptWindow(stdout, 1024).absent).toBe(true)
    }
  })
  it('still reads an existing file, empty or not', () => {
    const path = join(dir, "here ' now.jsonl")
    writeFileSync(path, '')
    expect(parseTranscriptWindow(run(path, null), 1024)).toMatchObject({ initial: true, newOffset: 0, data: Buffer.alloc(0) })
    writeFileSync(path, 'abc\n')
    const r = parseTranscriptWindow(run(path, null), 1024)
    expect(r).toMatchObject({ initial: true, start: 0, newOffset: 4 })
    expect(r.absent).toBeUndefined()
    expect(r.data.toString()).toBe('abc\n')
  })
})

describe('paged transcript read (⌘M panel) framing', () => {
  it('trims block alignment to exactly the asked range, lookbehind byte included', () => {
    const r = parseTranscriptPage('1 2 3\n' + frame('aéb'), null, 1)
    expect(r.data).toEqual(Buffer.from('é'))
    expect(r).toMatchObject({ start: 1, end: 3, size: 3 })
  })
  it('an empty file is a valid empty page', () => {
    expect(parseTranscriptPage('0 0 0\n', null, 65536)).toMatchObject({ start: 0, end: 0, size: 0 })
  })
  it.each([
    'bad\n', '0 5 4\n', '0 1 1 0\n' + frame('a'), '0 0 0\nAAAA',
    '0 1 1\n' + frame('a', 1), '0 1 1\n' + frame(''), '0 1 1\n' + Buffer.from('a').toString('base64')
  ])('rejects malformed, failed or short responses: %s', response => {
    expect(() => parseTranscriptPage(response, null, 65536)).toThrow()
  })
  it('rejects a reply wider than maxBytes + the lookbehind byte', () => {
    expect(() => parseTranscriptPage('0 3 3\n' + frame('abc'), null, 1)).toThrow()
    expect(parseTranscriptPage('0 2 2\n' + frame('ab'), null, 1).data.toString()).toBe('ab')
  })
  // The header is the host's word about WHICH window it read. A reply for another window than the
  // one asked for (a desynced master, a stale command) would splice the wrong history in under keys
  // that look right — so the window is re-derived here and compared, not trusted.
  it.each([
    ['end short of EOF when no `before` was asked', '0 1 3\n' + frame('a'), null, 65536],
    ['end past the asked `before`', '0 3 3\n' + frame('abc'), 2, 65536],
    ['end short of the asked `before`', '0 1 3\n' + frame('a'), 2, 65536],
    ['a `before` past EOF must end at EOF', '0 2 3\n' + frame('ab'), 10, 65536],
    ['start not where the window + lookbehind begins', '0 3 3\n' + frame('abc'), null, 1]
  ])('rejects a reply for another window than the one asked: %s', (_why, response, before, maxBytes) => {
    expect(() => parseTranscriptPage(response, before, maxBytes)).toThrow(/range/)
  })
  it('accepts the exact window for a `before` inside, and past, the file', () => {
    expect(parseTranscriptPage('0 2 3\n' + frame('ab'), 2, 65536)).toMatchObject({ start: 0, end: 2, size: 3 })
    expect(parseTranscriptPage('0 3 3\n' + frame('abc'), 10, 65536)).toMatchObject({ start: 0, end: 3, size: 3 })
  })
  it('rejects a reply with no newline at all — even one whose text would parse as a header', () => {
    // `'0 0 00'.slice(0, -1)` is '0 0 0': without the explicit check this read as an empty page.
    expect(() => parseTranscriptPage('0 0 00', null, 65536)).toThrow(/header/)
    expect(() => parseTranscriptPage('', null, 65536)).toThrow(/header/)
  })
  it.each([-1, 1.5, NaN, Infinity])('rejects an invalid before %s before invoking a shell', before => {
    expect(() => transcriptPageCommand('/fixture', before, 65536)).toThrow()
  })
  it.each([0, -1, 1.5, Infinity, 5 * 1024 * 1024 + 1])('rejects an invalid maxBytes %s', maxBytes => {
    expect(() => transcriptPageCommand('/fixture', null, maxBytes)).toThrow()
  })
})

// The idle poll of MANY transcripts in one round trip (remote-context-tail.ts). One exec per
// transcript is what saturated the ssh exec gate on an 86-terminal project: 82 idle sessions asked
// for 8 execs a second and each waited ~9 s behind the others (measured 2026-12-26).
describe('transcript sizes: strict reply parsing', () => {
  it('reads one answer per path, in order: a size, absent, or unknown', () => {
    expect(parseTranscriptSizes('0\n12\n-\n?\nNODETERM_SIZES_END\n', 4)).toEqual([0, 12, 'absent', 'unknown'])
  })
  it.each([
    ['a cut-off stream (no end marker)', '12\n', 1],
    ['fewer answers than paths', '12\nNODETERM_SIZES_END\n', 2],
    ['more answers than paths', '12\n13\nNODETERM_SIZES_END\n', 1],
    ['a line that is not an answer', '12 \nNODETERM_SIZES_END\n', 1],
    ['a negative size', '-5\nNODETERM_SIZES_END\n', 1],
    ['an unsafe integer', '99999999999999999999\nNODETERM_SIZES_END\n', 1],
    ['output after the end marker', '12\nNODETERM_SIZES_END\nextra\n', 1],
    ['a missing final newline', '12\nNODETERM_SIZES_END', 1],
    ['an empty reply', '', 1]
  ])('rejects %s', (_name, reply, count) => {
    expect(() => parseTranscriptSizes(reply, count)).toThrow()
  })
  it('refuses to build a command for no path, or for more than one chunk holds', () => {
    expect(() => transcriptSizesCommand([])).toThrow()
    expect(() => transcriptSizesCommand(Array.from({ length: TRANSCRIPT_SIZES_MAX_PATHS + 1 }, (_, i) => `/p/${i}`))).toThrow()
  })
})

describe('transcript sizes: chunking', () => {
  it('keeps every path, in order, and bounds each chunk by count and by command bytes', () => {
    const paths = Array.from({ length: 300 }, (_, i) => `/root/.claude/projects/-root-nodeterm/${String(i).padStart(4, '0')}.jsonl`)
    const chunks = chunkTranscriptPaths(paths)
    expect(chunks.flat()).toEqual(paths)
    expect(chunks.every(c => c.length >= 1 && c.length <= TRANSCRIPT_SIZES_MAX_PATHS)).toBe(true)
    // Long paths: the byte budget cuts before the count does. Linux caps ONE argv string at 128 KiB
    // (MAX_ARG_STRLEN) and the whole remote command is one argv element of the local ssh.
    const long = Array.from({ length: 64 }, (_, i) => `/${'d'.repeat(4000)}/${i}.jsonl`)
    const longChunks = chunkTranscriptPaths(long)
    expect(longChunks.flat()).toEqual(long)
    expect(longChunks.length).toBeGreaterThan(1)
    for (const c of longChunks) {
      expect(Buffer.byteLength(transcriptSizesCommand(c))).toBeLessThanOrEqual(TRANSCRIPT_SIZES_MAX_COMMAND_BYTES)
    }
  })
  it('gives a single over-long path a chunk of its own rather than dropping it', () => {
    const huge = `/${'x'.repeat(TRANSCRIPT_SIZES_MAX_COMMAND_BYTES)}.jsonl`
    expect(chunkTranscriptPaths(['/a.jsonl', huge, '/b.jsonl'])).toEqual([['/a.jsonl'], [huge], ['/b.jsonl']])
  })
  it('returns no chunk for no path', () => {
    expect(chunkTranscriptPaths([])).toEqual([])
  })
})

describe.skipIf(process.platform === 'win32')('transcript sizes command under a real /bin/sh', () => {
  let dir: string
  beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'nt-sizes-')) })
  afterEach(() => {
    try { chmodSync(join(dir, 'locked.jsonl'), 0o600) } catch { /* not created by this test */ }
    rmSync(dir, { recursive: true, force: true })
  })
  // cwd = the fixture dir, so a command substitution that escaped its quotes would leave its file
  // where the assertion below looks.
  const sh = (cmd: string): string =>
    execFileSync('/bin/sh', ['-c', cmd], { encoding: 'utf8', cwd: dir, stdio: ['ignore', 'pipe', 'ignore'] })

  it('answers size, absent and unknown per path, with hostile names kept as names', () => {
    const plain = join(dir, 'plain.jsonl')
    const empty = join(dir, 'empty.jsonl')
    const hostile = join(dir, "it's $(touch pwned) `id` ;echo 99 #.jsonl")
    const folder = join(dir, 'folder.jsonl')
    const missing = join(dir, 'missing.jsonl')
    writeFileSync(plain, 'x'.repeat(70_000))
    writeFileSync(empty, '')
    writeFileSync(hostile, 'é✓\n')
    mkdirSync(folder)
    const paths = [plain, missing, empty, hostile, folder]
    const reply = sh(transcriptSizesCommand(paths))
    expect(parseTranscriptSizes(reply, paths.length)).toEqual([70_000, 'absent', 0, Buffer.byteLength('é✓\n'), 'unknown'])
    // Nothing in a path was executed.
    expect(existsSync(join(dir, 'pwned'))).toBe(false)
  })

  // root reads through a 0000 mode, so the unreadable case is only observable as a normal user.
  it.skipIf(process.getuid?.() === 0)('answers unknown for a file it may not read', () => {
    const locked = join(dir, 'locked.jsonl')
    writeFileSync(locked, 'secret')
    chmodSync(locked, 0o000)
    expect(parseTranscriptSizes(sh(transcriptSizesCommand([locked])), 1)).toEqual(['unknown'])
  })

  it('agrees with the windowed read about what "nothing new" means', () => {
    const p = join(dir, 'grow.jsonl')
    writeFileSync(p, 'abc\n')
    const [size] = parseTranscriptSizes(sh(transcriptSizesCommand([p])), 1)
    // A windowed read from that offset is the empty, non-initial read the poller treats as idle.
    const window = parseTranscriptWindow(sh(transcriptWindowCommand(p, size as number, 1024)), 1024)
    expect(window).toMatchObject({ initial: false, newOffset: size })
    expect(window.data.length).toBe(0)
  })
})
