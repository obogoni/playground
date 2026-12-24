import { describe, expect, it } from 'vitest'
import { loginSessionClosing } from './login-session'

describe('loginSessionClosing (HCS-20, HCS-34)', () => {
  const env = { XDG_SESSION_ID: '3' }

  it("asks about the app's own login session", async () => {
    const asked: string[][] = []
    const run = async (args: string[]): Promise<string> => {
      asked.push(args)
      return 'closing\n'
    }
    expect(await loginSessionClosing(env, run)).toBe(true)
    expect(asked[0]).toContain('3')
  })

  it.each(['active\n', 'online\n', ''])('takes %j as staying', async (state) => {
    expect(await loginSessionClosing(env, async () => state)).toBe(false)
  })

  it('asks about the account when no login session is named', async () => {
    const asked: string[][] = []
    const run = async (args: string[]): Promise<string> => {
      asked.push(args)
      return 'closing'
    }
    expect(await loginSessionClosing({}, run)).toBe(true)
    expect(asked[0][0]).toBe('show-user')
  })

  it('takes no answer as staying', async () => {
    expect(await loginSessionClosing(env, () => Promise.reject(new Error('ENOENT')))).toBe(false)
  })
})
