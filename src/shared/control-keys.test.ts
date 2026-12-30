import { describe, expect, it } from 'vitest'
import { CONTROL_KEYS_MAX, describeControlKeys, parseControlKeys } from './control-keys'

describe('parseControlKeys', () => {
  it('reads a comma list of named keys and digits, case-insensitively', () => {
    expect(parseControlKeys('down, Down,ENTER,esc,return,2')).toEqual({
      keys: [
        { name: 'Down' },
        { name: 'Down' },
        { name: 'Enter' },
        { name: 'Escape' },
        { name: 'Enter' },
        { digit: '2' }
      ]
    })
  })

  it.each([[''], ['  '], [undefined], [42], ['Space'], ['0'], ['12'], ['Down,rm -rf ~'], ['constructor'], ['Enter,']])(
    'refuses %j with a sentence',
    (spec) => {
      const r = parseControlKeys(spec)
      expect('error' in r && r.error.length > 0).toBe(true)
    }
  )

  it('caps the list', () => {
    expect('keys' in parseControlKeys(Array(CONTROL_KEYS_MAX).fill('Down').join(','))).toBe(true)
    expect('error' in parseControlKeys(Array(CONTROL_KEYS_MAX + 1).fill('Down').join(','))).toBe(true)
  })

  it('describes keys the way the reply prints them', () => {
    expect(describeControlKeys([{ name: 'Down' }, { digit: '1' }, { name: 'Enter' }])).toBe('Down, 1, Enter')
  })
})

describe('writeWaiverApplies: a standing waiver never covers a key write', () => {
  it('a text write may be waived, a key write may not (even an empty or invalid key list)', async () => {
    const { writeWaiverApplies } = await import('./control-keys')
    expect(writeWaiverApplies({ node: 'n', text: 'hi' })).toBe(true)
    expect(writeWaiverApplies({ node: 'n', key: 'Enter' })).toBe(false)
    expect(writeWaiverApplies({ node: 'n', key: '' })).toBe(false)
  })
})
