import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'fs'
import os from 'os'
import path from 'path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { readCodexLoginOnDisk } from './codex-login-on-disk'

let home = ''
const file = (name: string): string => path.join(home, name)
const auth = (email: string): string =>
  JSON.stringify({
    tokens: { id_token: ['h', Buffer.from(JSON.stringify({ email })).toString('base64url'), 's'].join('.') }
  })

beforeEach(() => {
  home = mkdtempSync(path.join(os.tmpdir(), 'nodeterm-codex-disk-'))
})
afterEach(() => rmSync(home, { recursive: true, force: true }))

describe('readCodexLoginOnDisk', () => {
  it('names the login the file holds now', async () => {
    writeFileSync(file('auth.json'), auth('a@example.com'))
    expect(await readCodexLoginOnDisk(home)).toEqual({ email: 'a@example.com' })
    writeFileSync(file('auth.json'), auth('b@example.com'))
    expect(await readCodexLoginOnDisk(home)).toEqual({ email: 'b@example.com' })
  })

  it('an API-key login has no email', async () => {
    writeFileSync(file('auth.json'), JSON.stringify({ OPENAI_API_KEY: 'fake', tokens: null }))
    expect(await readCodexLoginOnDisk(home)).toEqual({ email: null })
  })

  it('no credential file is a logout', async () => {
    expect(await readCodexLoginOnDisk(home)).toEqual({ email: null })
    writeFileSync(file('config.toml'), 'model = "x"\ncli_auth_credentials_store = "file"\n')
    expect(await readCodexLoginOnDisk(home)).toEqual({ email: null })
  })

  it.each(['keyring', 'auto', 'ephemeral'])('no file proves nothing when the store is %s', async (mode) => {
    writeFileSync(file('config.toml'), `model = "x"\ncli_auth_credentials_store = "${mode}"\n`)
    expect(await readCodexLoginOnDisk(home)).toBeNull()
  })

  it('is unknown for a credential it cannot name', async () => {
    writeFileSync(file('auth.json'), '{"tokens":{}}')
    expect(await readCodexLoginOnDisk(home)).toBeNull()
    writeFileSync(file('auth.json'), '{"tok')
    expect(await readCodexLoginOnDisk(home)).toBeNull()
  })

  it.skipIf(process.platform === 'win32')('is unknown for a link or a folder, never a logout', async () => {
    writeFileSync(file('elsewhere.json'), auth('a@example.com'))
    symlinkSync(file('elsewhere.json'), file('auth.json'))
    expect(await readCodexLoginOnDisk(home)).toBeNull()
    rmSync(file('auth.json'))
    mkdirSync(file('auth.json'))
    expect(await readCodexLoginOnDisk(home)).toBeNull()
  })
})
