import { describe, expect, it } from 'vitest'
import { hcEnv } from './hc-process'

describe('hcEnv', () => {
  const base = { session: 'playground-1', platform: 'linux' as const, uid: 1000 }

  it("names the profile's session and drops the marks of an outer hc terminal (HCS-08)", () => {
    const env = hcEnv(
      { ...base, env: { PATH: '/bin', HC_SESSION: 'x', HC_TERMINAL_ID: 't' } },
      () => false
    )
    expect(env).toEqual({ PATH: '/bin', HC_SESSION: 'playground-1' })
  })

  it('gives hc a runtime folder of its own on Linux, away from systemd (design D7)', () => {
    expect(hcEnv({ ...base, env: { XDG_RUNTIME_DIR: '/run/user/1000' } }).XDG_RUNTIME_DIR).toBe(
      '/run/user/1000/playground'
    )
    // hc looks for the user's own folder when the variable is not set.
    expect(hcEnv({ ...base, env: {} }, (p) => p === '/run/user/1000').XDG_RUNTIME_DIR).toBe(
      '/run/user/1000/playground'
    )
    expect(hcEnv({ ...base, env: {} }, () => false)).not.toHaveProperty('XDG_RUNTIME_DIR')
  })

  it('touches no runtime folder on Windows', () => {
    const env = hcEnv({ ...base, platform: 'win32', env: { XDG_RUNTIME_DIR: 'C:\\x' } })
    expect(env.XDG_RUNTIME_DIR).toBe('C:\\x')
  })
})
