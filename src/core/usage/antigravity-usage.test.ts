import { describe, expect, it } from 'vitest'
import os from 'os'
import {
  AGY_USAGE_ARGS,
  agyLogSink,
  agyUsageEnv,
  fetchAntigravityUsage,
  groupLabel,
  isThirdPartyBucket,
  parseAgyUsage,
  type AgyRunResult
} from './antigravity-usage'

// MEASURED: `agy -p /usage --output-format json` on agy 1.5.20, personal account, 2026-11-29.
// Verbatim apart from the free-text `description`/`response` strings, shortened.
const MEASURED = {
  conversation_id: '',
  status: 'SUCCESS',
  response: 'Gemini Models\tWeekly Limit Remaining\t64%\t2026-12-04T18:03:41Z\n…',
  duration_seconds: 0,
  num_turns: 0,
  usage: { input_tokens: 0, output_tokens: 0, thinking_tokens: 0, cache_read_tokens: 0, total_tokens: 0 },
  command: {
    name: 'usage',
    data: {
      description: 'Within each group, models share a weekly limit and a 5-hour limit. …',
      groups: [
        {
          name: 'Gemini Models',
          description: 'Models within this group: Gemini 4 Neon, …',
          buckets: [
            {
              id: 'gemini-weekly',
              name: 'Weekly Limit Remaining',
              window: 'weekly',
              remaining_fraction: 0.6419254541397095,
              reset_time: '2026-12-04T18:03:41Z'
            },
            {
              id: 'gemini-5h',
              name: 'Five Hour Limit Remaining',
              window: '5h',
              remaining_fraction: 0.32614725828170776,
              reset_time: '2026-11-29T21:07:41Z'
            }
          ]
        },
        {
          name: 'Claude and GPT models',
          description: 'Models within this group: Claude Opus 5.5, …',
          buckets: [
            { id: '3p-weekly', name: 'Weekly Limit Remaining', window: 'weekly', remaining_fraction: 1, reset_time: '1970-01-01T00:00:00Z' },
            { id: '3p-5h', name: 'Five Hour Limit Remaining', window: '5h', remaining_fraction: 1, reset_time: '1970-01-01T00:00:00Z' }
          ]
        }
      ]
    }
  }
}

const ok = (stdout: string): AgyRunResult => ({ code: 0, stdout, stderr: '', timedOut: false })

describe('parseAgyUsage', () => {
  it('maps the Gemini buckets of the measured answer, inverting what is left into what is used', () => {
    const limits = parseAgyUsage(MEASURED)!
    expect(limits.map((l) => [l.scopeLabel, l.usedPercent, l.windowMinutes])).toEqual([
      ['Weekly', 36, 10_080],
      ['5h', 67, 300]
    ])
    expect(limits[1]!.resetsAt).toBe(Date.parse('2026-11-29T21:07:41Z'))
    expect(limits[1]!.kind).toBe('session')
    expect(limits[0]!.severity).toBeNull()
  })

  it('leaves out the third-party (Claude and GPT) buckets by their 3p- id', () => {
    const limits = parseAgyUsage(MEASURED)!
    expect(limits.some((l) => /Claude|GPT/.test(l.scopeLabel ?? ''))).toBe(false)
    expect(isThirdPartyBucket('3p-weekly')).toBe(true)
    expect(isThirdPartyBucket('gemini-5h')).toBe(false)
    expect(isThirdPartyBucket(undefined)).toBe(false)
  })

  it('reads the epoch reset of an untouched bucket as no reset scheduled', () => {
    const limits = parseAgyUsage({
      status: 'SUCCESS',
      command: { data: { groups: [{ name: 'Gemini Models', buckets: [{ id: 'gemini-5h', window: '5h', remaining_fraction: 1, reset_time: '1970-01-01T00:00:00Z' }] }] } }
    })!
    expect(limits[0]!.resetsAt).toBeNull()
  })

  it('keeps the group in the label when more than one first-party group is reported', () => {
    const limits = parseAgyUsage({
      status: 'SUCCESS',
      command: {
        data: {
          groups: [
            { name: 'Gemini Models', buckets: [{ id: 'g-5h', window: '5h', remaining_fraction: 0.5 }] },
            { name: 'Image models', buckets: [{ id: 'i-5h', window: '5h', remaining_fraction: 0.9 }] }
          ]
        }
      }
    })!
    expect(limits.map((l) => l.scopeLabel)).toEqual(['Gemini · 5h', 'Image · 5h'])
  })

  it('is not an answer unless agy says SUCCESS and gives groups', () => {
    expect(parseAgyUsage({ ...MEASURED, status: 'ERROR' })).toBeNull()
    expect(parseAgyUsage({ status: 'SUCCESS', command: { data: {} } })).toBeNull()
    expect(parseAgyUsage(null)).toBeNull()
    expect(parseAgyUsage('x')).toBeNull()
  })

  it('skips malformed buckets and gives an unknown window no invented duration', () => {
    const limits = parseAgyUsage({
      status: 'SUCCESS',
      command: {
        data: {
          groups: [
            { name: 'G', buckets: [{ window: '5h', remaining_fraction: 'half' }, null, { window: 'monthly', remaining_fraction: 0.5 }] },
            { name: 'H' }
          ]
        }
      }
    })!
    expect(limits).toHaveLength(1)
    expect(limits[0]).toMatchObject({ scopeLabel: 'monthly', windowMinutes: null, usedPercent: 50, group: null })
  })

  it('clamps out-of-range fractions', () => {
    const limits = parseAgyUsage({
      status: 'SUCCESS',
      command: { data: { groups: [{ name: 'G', buckets: [{ window: '5h', remaining_fraction: -0.5 }, { window: 'weekly', remaining_fraction: 3 }] }] } }
    })!
    expect(limits.map((l) => l.usedPercent)).toEqual([100, 0])
  })
})

describe('groupLabel', () => {
  it('drops the trailing "models" and keeps one plain short line', () => {
    expect(groupLabel('Gemini Models')).toBe('Gemini')
    expect(groupLabel('Claude and GPT models')).toBe('Claude and GPT')
    expect(groupLabel('Evil‮\u0007\nname')).toBe('Evil name')
    expect(groupLabel('x'.repeat(100))!.length).toBe(40)
    expect(groupLabel('   ')).toBeNull()
    expect(groupLabel(42)).toBeNull()
  })
})

describe('fetchAntigravityUsage', () => {
  it('asks agy for /usage as JSON with its log sent away from the user\'s log folder', async () => {
    let seen: string[] = []
    const usage = await fetchAntigravityUsage({
      findAgy: () => '/usr/local/bin/agy',
      platform: 'darwin',
      logFile: '/dev/null',
      run: async (exe, args) => {
        seen = [exe, ...args]
        return ok(JSON.stringify(MEASURED))
      }
    })
    expect(seen).toEqual(['/usr/local/bin/agy', ...AGY_USAGE_ARGS('/dev/null')])
    expect(seen).toContain('--log-file')
    expect(usage).toMatchObject({ provider: 'antigravity', status: 'ok', account: null })
    expect(usage.limits).toHaveLength(2)
  })

  it('sends the log to NUL on Windows, never to os.devNull (\\\\.\\nul)', async () => {
    // Measured (Windows 11, agy 1.5.30): with `\\.\nul` agy fails to mkdir a log directory and
    // prints its whole start-up log on stderr; `NUL` gives the same JSON with an empty stderr.
    let seen: string[] = []
    await fetchAntigravityUsage({
      findAgy: () => 'C:\\Users\\me\\AppData\\Local\\agy\\bin\\agy.exe',
      platform: 'win32',
      run: async (exe, args) => {
        seen = [exe, ...args]
        return ok(JSON.stringify(MEASURED))
      }
    })
    const at = seen.indexOf('--log-file')
    expect(at).toBeGreaterThan(-1)
    expect(seen[at + 1]).toBe('NUL')
    expect(agyLogSink('win32')).toBe('NUL')
    expect(agyLogSink('darwin')).toBe(os.devNull)
    expect(agyLogSink('linux')).toBe(os.devNull)
  })

  it('hides the row when agy is not installed, without running anything', async () => {
    let ran = false
    const usage = await fetchAntigravityUsage({
      findAgy: () => null,
      run: async () => {
        ran = true
        return ok('')
      }
    })
    expect(usage.status).toBe('unavailable')
    expect(ran).toBe(false)
  })

  it('hides the row for an API-key session (agy exits 2) and a signed-out one', async () => {
    const apiKey = await fetchAntigravityUsage({
      findAgy: () => '/x/agy',
      run: async () => ({ code: 2, stdout: '', stderr: 'no account quota with GEMINI_API_KEY', timedOut: false })
    })
    expect(apiKey.status).toBe('unavailable')
    const signedOut = await fetchAntigravityUsage({
      findAgy: () => '/x/agy',
      run: async () => ({ code: 1, stdout: '', stderr: 'You are not logged into Antigravity.', timedOut: false })
    })
    expect(signedOut.status).toBe('unavailable')
  })

  it('treats a binary that will not start like a missing one', async () => {
    const usage = await fetchAntigravityUsage({
      findAgy: () => '/x/agy',
      run: async () => ({ code: null, stdout: '', stderr: '', timedOut: false, spawnFailed: true })
    })
    expect(usage.status).toBe('unavailable')
  })

  it('reports an error (so the last good numbers are kept) on a timeout or an answer it does not recognise', async () => {
    const timedOut = await fetchAntigravityUsage({
      findAgy: () => '/x/agy',
      run: async () => ({ code: null, stdout: '', stderr: '', timedOut: true })
    })
    expect(timedOut.status).toBe('error')
    const garbled = await fetchAntigravityUsage({ findAgy: () => '/x/agy', run: async () => ok('not json') })
    expect(garbled.status).toBe('error')
    const failed = await fetchAntigravityUsage({
      findAgy: () => '/x/agy',
      run: async () => ok(JSON.stringify({ status: 'ERROR', response: 'quota service unavailable' }))
    })
    expect(failed.status).toBe('error')
  })

  it('never rejects, even when the runner throws', async () => {
    const usage = await fetchAntigravityUsage({
      findAgy: () => '/x/agy',
      run: async () => {
        throw new Error('boom')
      }
    })
    expect(usage.status).toBe('error')
  })
})

describe('agyUsageEnv', () => {
  it('drops every NODETERM_ variable so the run is tied to no pane', () => {
    const env = agyUsageEnv({ PATH: '/bin', NODETERM_NODE_ID: 'n1', NODETERM_HOOK_TOKEN: 't', HOME: '/h' })
    expect(env).toEqual({ PATH: '/bin', HOME: '/h' })
  })
})
