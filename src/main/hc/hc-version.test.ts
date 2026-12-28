import { describe, expect, it } from 'vitest'
import { isOlder } from './hc-version'

describe('isOlder (HCS-23)', () => {
  it.each([
    ['0.1.22', '0.1.23', true],
    ['0.1.9', '0.1.10', true],
    ['0.9.9', '1.0.0', true],
    ['0.1.23', '0.1.23', false],
    ['0.2.0', '0.1.23', false],
    ['0.1.23-dev', '0.1.23', false],
    ['main', '0.1.23', false]
  ])('%s before %s: %s', (a, b, older) => {
    expect(isOlder(a, b)).toBe(older)
  })
})
