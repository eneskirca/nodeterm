import { describe, expect, it, vi } from 'vitest'
import { tailFromOffsetArgs, tailFromOffsetCappedArgs, tailLastBytesArgs, RemoteFile, ContextReadError, remoteFileOver } from './remote-file'

const conn = { host: 'h', user: 'u' }
const ref = { conn, controlPath: '/s.sock', path: '/home/u/.claude/projects/p/x.jsonl' }

describe('remote-file builders', () => {
  it('tailFromOffsetArgs reads bytes after the offset (1-indexed +N)', () => {
    expect(tailFromOffsetArgs(conn, '/s.sock', '/a b.jsonl', 10).join(' '))
      .toContain(`tail -c +11 '/a b.jsonl'`)
  })
  it('tailLastBytesArgs reads the last N bytes', () => {
    expect(tailLastBytesArgs(conn, '/s.sock', '/a.jsonl', 4096).join(' ')).toContain(`tail -c 4096 '/a.jsonl'`)
  })
  it('tailFromOffsetCappedArgs caps the read and base64s it (byte-exact over a string stdout)', () => {
    expect(tailFromOffsetCappedArgs(conn, '/s.sock', '/a b.jsonl', 10, 4096).join(' '))
      .toContain(`tail -c +11 '/a b.jsonl' | head -c 4096 | base64`)
  })
})

describe('RemoteFile', () => {
  it('readFrom advances offset by the byte length of the returned text', async () => {
    const run = vi.fn(async () => ({ code: 0, stdout: 'hello\n' }))
    const rf = new RemoteFile(run)
    expect(await rf.readFrom(ref, 100)).toEqual({ text: 'hello\n', newOffset: 100 + Buffer.byteLength('hello\n') })
  })
  it('readFrom fails open: non-zero code → empty, offset unchanged', async () => {
    const rf = new RemoteFile(async () => ({ code: 1, stdout: '' }))
    expect(await rf.readFrom(ref, 100)).toEqual({ text: '', newOffset: 100 })
  })
  it('readTail returns stdout (empty on failure)', async () => {
    expect(await new RemoteFile(async () => ({ code: 0, stdout: 'X' })).readTail(ref, 10)).toBe('X')
    expect(await new RemoteFile(async () => ({ code: 1, stdout: '' })).readTail(ref, 10)).toBe('')
  })
})

// The fake host: slices the fixture BYTES exactly as `tail -c +N | head -c M` would, then
// base64-encodes — GNU's base64 wraps at 76 cols, so the wrap is reproduced here too.
function fakeHost(file: Buffer): (args: string[]) => Promise<{ code: number; stdout: string }> {
  return async (args: string[]) => {
    const m = /tail -c \+(\d+) .* \| head -c (\d+) \| base64/.exec(args.join(' '))
    if (!m) throw new Error(`unexpected command: ${args.join(' ')}`)
    const slice = file.subarray(Number(m[1]) - 1, Number(m[1]) - 1 + Number(m[2]))
    return { code: 0, stdout: (slice.toString('base64').match(/.{1,76}/g) ?? []).join('\n') + '\n' }
  }
}

describe('RemoteFile.readFromCapped', () => {
  it('decodes wrapped base64 and advances the offset by the exact decoded byte count', async () => {
    const payload = Buffer.from('x'.repeat(200) + '\n')
    const rf = new RemoteFile(fakeHost(payload))
    const { data, newOffset } = await rf.readFromCapped(ref, 0, 4096)
    expect(data.equals(payload)).toBe(true)
    expect(newOffset).toBe(payload.length)
  })

  it('fails open: non-zero code → empty buffer, offset unchanged', async () => {
    const rf = new RemoteFile(async () => ({ code: 1, stdout: 'garbage' }))
    const { data, newOffset } = await rf.readFromCapped(ref, 100, 4096)
    expect(data.length).toBe(0)
    expect(newOffset).toBe(100)
  })

  it('fails open: a thrown run → empty buffer, offset unchanged', async () => {
    const rf = new RemoteFile(async () => {
      throw new Error('ssh died')
    })
    const { data, newOffset } = await rf.readFromCapped(ref, 100, 4096)
    expect(data.length).toBe(0)
    expect(newOffset).toBe(100)
  })

  it('byte-exact: a multibyte char split by the cap reassembles across two reads', async () => {
    // 'é' is 2 bytes; the cap lands between them. A decoded-string read would turn the torn
    // halves into U+FFFD (3 bytes each) and drift the offset — base64 round-trips the bytes.
    const file = Buffer.from('aé-tail\n', 'utf-8')
    const cap = 2 // cuts mid-'é'
    const rf = new RemoteFile(fakeHost(file))
    const chunks: Buffer[] = []
    let offset = 0
    for (let i = 0; i < 10 && offset < file.length; i++) {
      const r = await rf.readFromCapped(ref, offset, cap)
      expect(r.newOffset).toBe(offset + r.data.length)
      offset = r.newOffset
      chunks.push(r.data)
    }
    expect(offset).toBe(file.length)
    expect(Buffer.concat(chunks).equals(file)).toBe(true)
    expect(Buffer.concat(chunks).toString('utf-8')).toBe('aé-tail\n')
  })
})

describe('RemoteFile.readContextWindow', () => {
  it('propagates transport failure instead of returning an idle snapshot', async () => {
    for (const run of [async () => ({ code: 1, stdout: '' }), async () => { throw new Error('offline') }]) {
      await expect(new RemoteFile(run).readContextWindow(ref, 42, 1024)).rejects.toThrow()
    }
  })
  it('rejects malformed responses instead of advancing the cursor', async () => {
    await expect(new RemoteFile(async () => ({ code: 0, stdout: 'invalid' })).readContextWindow(ref, 42, 1024)).rejects.toThrow()
  })
  // The poller logs `reason`, so it must say what was observed and nothing the host sent back.
  it.each([
    [async () => ({ code: 255, stdout: 'SECRET' }), 'exit 255'],
    [async () => ({ code: 1, stdout: 'SECRET' }), 'exit 1'],
    [async () => { throw new Error('SECRET') }, 'runner error'],
    [async () => ({ code: 'ENOENT' as unknown as number, stdout: '' }), 'ENOENT'],
    [async () => ({ code: 'SECRET token' as unknown as number, stdout: '' }), 'runner error'],
    [async () => ({ code: 0, stdout: 'SECRET\n' }), 'malformed reply']
  ])('fails with a payload-free reason (%#)', async (run, reason) => {
    const err = await new RemoteFile(run).readContextWindow(ref, 42, 1024).catch((e: unknown) => e)
    expect(err).toBeInstanceOf(ContextReadError)
    expect((err as ContextReadError).reason).toBe(reason)
    expect(String((err as Error).message)).not.toContain('SECRET')
  })
  it('answers a missing transcript as absent instead of failing', async () => {
    const window = await new RemoteFile(async () => ({ code: 0, stdout: 'NODETERM_ABSENT\n' })).readContextWindow(ref, null, 1024)
    expect(window).toMatchObject({ absent: true, data: Buffer.alloc(0) })
  })
})

describe('RemoteFile.readTranscriptPage', () => {
  const framed = (payload: string): string =>
    Buffer.from(payload + '\nNODETERM_READ_STATUS:0\n').toString('base64')
  it('runs the ranged page command over the master and returns the exact bytes', async () => {
    let seen: string[] = []
    const rf = new RemoteFile(async (args) => {
      seen = args
      return { code: 0, stdout: '0 3 3\n' + framed('abc') }
    })
    const page = await rf.readTranscriptPage(ref, null, 65536)
    expect(page.data.toString()).toBe('abc')
    expect(page).toMatchObject({ start: 0, end: 3, size: 3 })
    expect(seen.join(' ')).toContain('NODETERM_READ_STATUS')
  })
  it('throws on transport failure or a malformed reply — never an empty page', async () => {
    for (const run of [
      async () => ({ code: 1, stdout: '' }),
      async () => ({ code: 0, stdout: 'junk' }),
      async () => { throw new Error('offline') }
    ]) {
      await expect(new RemoteFile(run).readTranscriptPage(ref, 10, 65536)).rejects.toThrow()
    }
  })
})

// Which line of the per-master exec queue a read stands in (ssh-child-gate.ts). The context tail
// polls every live session once a second; a person waits for none of those reads.
describe('remoteFileOver: polls are background, reads a person asked for are not', () => {
  const host = (stdout: string) => ({
    sshRun: vi.fn(async (_args: string[], _stdin?: string, _opts?: { timeoutMs?: number; background?: boolean }) =>
      ({ code: 0, stdout }))
  })

  it('the context poller\'s two reads reach the runner as background', async () => {
    const window = host('NODETERM_ABSENT\n')
    await remoteFileOver(() => window).readContextWindow(ref, null, 1024)
    expect(window.sshRun).toHaveBeenCalledExactlyOnceWith(expect.any(Array), undefined, { background: true })

    const sizes = host('12\n-\nNODETERM_SIZES_END\n')
    expect(await remoteFileOver(() => sizes).readSizes(conn, '/s.sock', ['/a.jsonl', '/b.jsonl'])).toEqual([12, 'absent'])
    expect(sizes.sshRun).toHaveBeenCalledExactlyOnceWith(expect.any(Array), undefined, { background: true })
    // Over the connection it was given, as one command for both paths.
    const args = sizes.sshRun.mock.calls[0][0]
    expect(args).toContain('ControlPath=/s.sock')
    expect(args.at(-1)).toContain("'/a.jsonl' '/b.jsonl'")
  })

  it('every other read reaches the runner exactly as it always did', async () => {
    const h = host('')
    const rf = remoteFileOver(() => h)
    await rf.readTail(ref, 10)
    await rf.readFrom(ref, 0)
    await rf.readFromCapped(ref, 0, 10)
    await rf.readTranscriptPage(ref, null, 1024).catch(() => undefined) // an empty reply does not parse
    expect(h.sshRun).toHaveBeenCalledTimes(4)
    for (const call of h.sshRun.mock.calls) expect(call).toEqual([expect.any(Array)])
  })

  it('fails open before the manager exists, and picks it up once it does', async () => {
    let manager: ReturnType<typeof host> | null = null
    const rf = remoteFileOver(() => manager)
    expect(await rf.readTail(ref, 10)).toBe('')
    await expect(rf.readContextWindow(ref, null, 1024)).rejects.toMatchObject({ reason: 'exit 1' })
    manager = host('later')
    expect(await rf.readTail(ref, 10)).toBe('later')
  })
})

describe('RemoteFile.readSizes', () => {
  it.each([
    ['a failed command', { code: 255, stdout: '' }, 'exit 255'],
    ['a reply cut short', { code: 0, stdout: '12\n' }, 'malformed reply'],
    ['a reply with the wrong number of answers', { code: 0, stdout: '12\nNODETERM_SIZES_END\n' }, 'malformed reply']
  ])('throws on %s, so the poller never takes it for "nothing changed"', async (_name, reply, reason) => {
    const rf = new RemoteFile(async () => reply)
    await expect(rf.readSizes(conn, '/s.sock', ['/a.jsonl', '/b.jsonl'])).rejects.toMatchObject({ reason })
    await expect(rf.readSizes(conn, '/s.sock', ['/a.jsonl', '/b.jsonl'])).rejects.toBeInstanceOf(ContextReadError)
  })
  it('names a runner that threw without repeating what it said', async () => {
    const rf = new RemoteFile(async () => { throw new Error('SECRET') })
    await expect(rf.readSizes(conn, '/s.sock', ['/a.jsonl'])).rejects.toMatchObject({ reason: 'runner error' })
  })
})
