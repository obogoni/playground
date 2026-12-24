import { describe, expect, it } from 'vitest'
import { quitDialog, quitMessage, QUIT_RESPONSE, ResidencyController } from './residency-controller'

interface Harness {
  ctrl: ResidencyController
  calls: string[]
  confirms: number[]
  /** Settle the pending confirm dialog. */
  answer(quit: boolean): Promise<void>
}

function harness(
  running: number,
  opts: { outlive?: boolean; counting?: Promise<unknown> } = {}
): Harness {
  let counting = opts.counting ?? null
  void counting?.then(() => (counting = null))
  const calls: string[] = []
  const confirms: number[] = []
  let settle: ((v: boolean) => void) | null = null
  const ctrl = new ResidencyController({
    hideWindow: () => calls.push('hide'),
    revealWindow: () => calls.push('reveal'),
    runningCount: () => running,
    counting: () => counting,
    sessionsOutlive: () => opts.outlive ?? true,
    confirmQuit: (n) => {
      confirms.push(n)
      return new Promise<boolean>((resolve) => {
        settle = resolve
      })
    },
    quit: () => calls.push('quit'),
    restart: () => calls.push('restart')
  })
  return {
    ctrl,
    calls,
    confirms,
    answer: async (quit) => {
      settle?.(quit)
      await new Promise((r) => setTimeout(r, 0))
    }
  }
}

function closeEvent(): { prevented: boolean; preventDefault(): void } {
  const e = {
    prevented: false,
    preventDefault() {
      e.prevented = true
    }
  }
  return e
}

describe('ResidencyController', () => {
  describe('closing the window (TRAY-02)', () => {
    it('hides the window instead of closing it', () => {
      const h = harness(1)
      const e = closeEvent()
      h.ctrl.onWindowClose(e)
      expect(e.prevented).toBe(true)
      expect(h.calls).toEqual(['hide'])
    })

    it('lets the window close once a quit is under way', async () => {
      const h = harness(1)
      void h.ctrl.requestQuit()
      await h.answer(true)
      h.calls.length = 0
      const e = closeEvent()
      h.ctrl.onWindowClose(e)
      expect(e.prevented).toBe(false)
      expect(h.calls).toEqual([])
    })
  })

  describe('quitting (TRAY-10..13)', () => {
    it('quits without a dialog when no session runs (TRAY-10)', async () => {
      const h = harness(0)
      await h.ctrl.requestQuit()
      expect(h.confirms).toEqual([])
      expect(h.calls).toEqual(['quit'])
    })

    it('asks with the running count before quitting (TRAY-11)', () => {
      const h = harness(2)
      void h.ctrl.requestQuit()
      expect(h.confirms).toEqual([2])
      expect(h.calls).toEqual([])
    })

    it('asks even when exactly one session runs (TRAY-11)', () => {
      const h = harness(1)
      void h.ctrl.requestQuit()
      expect(h.confirms).toEqual([1])
      expect(h.calls).toEqual([])
    })

    it('words the dialog with the count (TRAY-11)', () => {
      expect(quitMessage(2)).toBe('2 running session(s) will be stopped. Quit anyway?')
      expect(quitMessage(1)).toBe('1 running session(s) will be stopped. Quit anyway?')
    })

    it('offers Quit and Cancel, Cancel the default (TRAY-11)', () => {
      const options = quitDialog(3)
      expect(options).toEqual({
        type: 'warning',
        message: '3 running session(s) will be stopped. Quit anyway?',
        buttons: ['Quit', 'Cancel'],
        defaultId: 1,
        cancelId: 1,
        noLink: true
      })
      expect(options.buttons[QUIT_RESPONSE]).toBe('Quit')
    })

    it('quits when the user confirms (TRAY-12)', async () => {
      const h = harness(2)
      const pending = h.ctrl.requestQuit()
      await h.answer(true)
      await pending
      expect(h.calls).toEqual(['quit'])
    })

    it('keeps running when the user cancels (TRAY-13)', async () => {
      const h = harness(2)
      const pending = h.ctrl.requestQuit()
      await h.answer(false)
      await pending
      expect(h.calls).toEqual([])
      const e = closeEvent()
      h.ctrl.onWindowClose(e)
      expect(e.prevented).toBe(true)
    })

    it('opens one dialog when quit is asked twice', async () => {
      const h = harness(2)
      const first = h.ctrl.requestQuit()
      const second = h.ctrl.requestQuit()
      expect(h.confirms).toEqual([2])
      await h.answer(true)
      await Promise.all([first, second])
      expect(h.calls).toEqual(['quit'])
    })

    it('asks again after a cancelled dialog', async () => {
      const h = harness(3)
      const first = h.ctrl.requestQuit()
      await h.answer(false)
      await first
      void h.ctrl.requestQuit()
      expect(h.confirms).toEqual([3, 3])
    })
  })

  describe('a quit nothing here started (HCS-16)', () => {
    it("asks as the tray's Quit does, holding the quit back", async () => {
      const h = harness(2)
      const e = closeEvent()
      h.ctrl.onBeforeQuit(e)
      expect(e.prevented).toBe(true)
      expect(h.confirms).toEqual([2])
      await h.answer(true)
      expect(h.calls).toEqual(['quit'])
      const second = closeEvent()
      h.ctrl.onBeforeQuit(second)
      expect(second.prevented).toBe(false)
    })

    it('goes on once the running sessions are known', async () => {
      let known = (): void => {}
      const h = harness(2, { counting: new Promise<void>((resolve) => (known = resolve)) })
      void h.ctrl.requestQuit()
      expect(h.confirms).toEqual([])
      known()
      await new Promise((r) => setTimeout(r, 0))
      expect(h.confirms).toEqual([2])
    })
  })

  describe('what becomes of the sessions (design D5)', () => {
    it('is undecided while the app stays', async () => {
      const h = harness(1)
      const pending = h.ctrl.requestQuit()
      expect(h.ctrl.ending).toBeNull()
      await h.answer(false)
      await pending
      expect(h.ctrl.ending).toBeNull()
    })

    it('a confirmed Quit stops them (HCS-17)', async () => {
      const h = harness(1)
      void h.ctrl.requestQuit()
      await h.answer(true)
      expect(h.ctrl.ending).toBe('stop')
    })

    it('a signal leaves them, unless the login session is closing (HCS-34, HCS-20)', () => {
      const stray = harness(1)
      stray.ctrl.onSignal(false)
      expect(stray.ctrl.ending).toBe('leave')
      expect(stray.confirms).toEqual([])
      expect(stray.calls).toEqual(['quit'])
      const logout = harness(1)
      logout.ctrl.onSignal(true)
      expect(logout.ctrl.ending).toBe('stop')
    })

    it('the first decision stands', () => {
      const h = harness(1)
      h.ctrl.onSessionEnd()
      h.ctrl.onSignal(false)
      expect(h.ctrl.ending).toBe('stop')
    })
  })

  describe('Restart to update (HCS-21, HCS-22, HCS-28)', () => {
    it('restarts without asking, leaving the sessions running', async () => {
      const h = harness(3)
      await h.ctrl.requestRestart()
      expect(h.confirms).toEqual([])
      expect(h.calls).toEqual(['restart'])
      expect(h.ctrl.ending).toBe('leave')
    })

    it('asks first when sessions end with the app', async () => {
      const h = harness(3, { outlive: false })
      const cancelled = h.ctrl.requestRestart()
      expect(h.confirms).toEqual([3])
      await h.answer(false)
      await cancelled
      expect(h.calls).toEqual([])
      void h.ctrl.requestRestart()
      await h.answer(true)
      expect(h.calls).toEqual(['restart'])
    })

    it('is in the menu, between the other two, only once an update is downloaded', () => {
      const h = harness(1)
      h.ctrl.onUpdateReady()
      const menu = h.ctrl.menuTemplate()
      expect(menu.map((i) => i.label)).toEqual(['Open Playground', 'Restart to update', 'Quit'])
      menu[1].click()
      expect(h.calls).toEqual(['restart'])
    })
  })

  describe('Windows ending the session (TRAY-15)', () => {
    it('quits without a dialog, even with sessions running', () => {
      const h = harness(4)
      h.ctrl.onSessionEnd()
      expect(h.confirms).toEqual([])
      expect(h.calls).toEqual(['quit'])
    })

    it('lets the window close afterwards', () => {
      const h = harness(4)
      h.ctrl.onSessionEnd()
      const e = closeEvent()
      h.ctrl.onWindowClose(e)
      expect(e.prevented).toBe(false)
    })
  })

  it('reveals the window (TRAY-04, TRAY-31)', () => {
    const h = harness(0)
    h.ctrl.reveal()
    expect(h.calls).toEqual(['reveal'])
  })

  describe('tray menu (TRAY-05)', () => {
    it('offers Open Playground and Quit, in that order', () => {
      const h = harness(0)
      expect(h.ctrl.menuTemplate().map((i) => i.label)).toEqual(['Open Playground', 'Quit'])
    })

    it('Open Playground reveals the window', () => {
      const h = harness(0)
      h.ctrl.menuTemplate()[0].click()
      expect(h.calls).toEqual(['reveal'])
    })

    it('Quit goes through the confirmed quit', () => {
      const h = harness(2)
      h.ctrl.menuTemplate()[1].click()
      expect(h.confirms).toEqual([2])
      expect(h.calls).toEqual([])
    })
  })
})
