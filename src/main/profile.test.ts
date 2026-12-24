import { describe, expect, it } from 'vitest'
import { devUserData, hcSessionName, localDataDir } from './profile'

describe('profiles (HCS-08, #159)', () => {
  it('gives a dev run a folder of its own', () => {
    const run = { isPackaged: false, explicitUserData: false }
    expect(devUserData({ ...run, appData: '/home/u/.config', platform: 'linux' })).toBe(
      '/home/u/.config/Playground-dev'
    )
    expect(devUserData({ ...run, appData: 'C:\\R', platform: 'win32' })).toBe(
      'C:\\R\\Playground-dev'
    )
  })

  it('leaves the installed app and a folder named on the command line alone', () => {
    const appData = '/home/u/.config'
    expect(devUserData({ isPackaged: true, explicitUserData: false, appData })).toBeNull()
    expect(devUserData({ isPackaged: false, explicitUserData: true, appData })).toBeNull()
  })

  it('names one hc session per folder', () => {
    const name = hcSessionName('/home/u/.config/Playground', 'linux')
    expect(name).toMatch(/^playground-[0-9a-f]{8}$/)
    expect(hcSessionName('/home/u/.config/Playground', 'linux')).toBe(name)
    expect(hcSessionName('/home/u/.config/Playground-dev', 'linux')).not.toBe(name)
    expect(hcSessionName('/home/u/.config/playground', 'linux')).not.toBe(name)
  })

  it('takes two spellings of one Windows folder as one', () => {
    expect(hcSessionName('C:\\Users\\U\\Playground', 'win32')).toBe(
      hcSessionName('c:/users/u/playground', 'win32')
    )
  })

  it('keeps the builds of hc in local data (HCS-07)', () => {
    expect(
      localDataDir({ userData: '/c/Playground', home: '/home/u', env: {}, platform: 'linux' })
    ).toBe('/home/u/.local/share/Playground')
    expect(
      localDataDir({
        userData: '/c/Playground',
        home: '/home/u',
        env: { XDG_DATA_HOME: '/data' },
        platform: 'linux'
      })
    ).toBe('/data/Playground')
    expect(
      localDataDir({
        userData: 'C:\\Users\\U\\AppData\\Roaming\\Playground',
        home: 'C:\\Users\\U',
        env: { LOCALAPPDATA: 'C:\\Users\\U\\AppData\\Local' },
        platform: 'win32'
      })
    ).toBe('C:\\Users\\U\\AppData\\Local\\Playground')
  })
})
