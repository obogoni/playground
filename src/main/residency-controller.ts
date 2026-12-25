/**
 * ResidencyController — what the window's X, the tray's items, a logoff, a
 * signal and a reveal request do while the app stays resident in the tray
 * (TRAY-02..15, AD-067), and whether the sessions end with it (AD-072).
 *
 * The X hides the window. A real quit decides its `ending` first and then goes
 * through `app.quit()`, so the close handler lets the window close and the quit
 * path in index.ts knows what to do with the sessions. Electron is injected as
 * ports so the policy is unit-testable.
 */

/**
 * What becomes of the running sessions (herdr-sessions design, D5): `stop` ends
 * them, `leave` keeps them running in herdr-core for the next start.
 */
export type Ending = 'stop' | 'leave'

export interface ResidencyPorts {
  hideWindow(): void
  revealWindow(): void
  runningCount(): number
  /** Settles once `runningCount` can be trusted; null when it already can. */
  counting(): Promise<unknown> | null
  /** False while sessions run in the PTY host and end with the app (HCS-28). */
  sessionsOutlive(): boolean
  /** Resolve true to quit; shown only when sessions run. */
  confirmQuit(running: number): Promise<boolean>
  quit(): void
  /** Install the downloaded update and start again (HCS-22). */
  restart(): void
}

export interface TrayMenuItem {
  label: 'Open Playground' | 'Restart to update' | 'Quit'
  click(): void
}

/** The quit dialog's message (TRAY-11). */
export const quitMessage = (running: number): string =>
  `${running} running session(s) will be stopped. Quit anyway?`

/** The quit dialog's options: `Quit` and `Cancel`, `Cancel` the default (TRAY-11). */
export const quitDialog = (
  running: number
): {
  type: 'warning'
  message: string
  buttons: string[]
  defaultId: number
  cancelId: number
  noLink: boolean
} => ({
  type: 'warning',
  message: quitMessage(running),
  buttons: ['Quit', 'Cancel'],
  defaultId: 1,
  cancelId: 1,
  noLink: true
})

/** The dialog response that means quit: the `Quit` button's index. */
export const QUIT_RESPONSE = 0

export class ResidencyController {
  #ending: Ending | null = null
  #updateReady = false
  #confirming: Promise<void> | null = null

  constructor(private readonly ports: ResidencyPorts) {}

  /** What the end under way does with the sessions; null while the app stays. */
  get ending(): Ending | null {
    return this.#ending
  }

  onWindowClose(event: { preventDefault(): void }): void {
    if (this.#ending) return
    event.preventDefault()
    this.ports.hideWindow()
  }

  /**
   * A quit nothing here started, like the application menu's Ctrl+Q, is asked
   * about as the tray's Quit is (HCS-16).
   */
  onBeforeQuit(event: { preventDefault(): void }): void {
    if (this.#ending) return
    event.preventDefault()
    void this.requestQuit()
  }

  requestQuit(): Promise<void> {
    return this.#ask(true, () => this.#end('stop'))
  }

  /** "Restart to update": asks only when it would stop sessions (HCS-22, HCS-28). */
  requestRestart(): Promise<void> {
    return this.#ask(!this.ports.sessionsOutlive(), () => {
      this.#ending = 'leave'
      this.ports.restart()
    })
  }

  /** The system is logging off or shutting down: no dialog can hold it back. */
  onSessionEnd(): void {
    this.#end('stop')
  }

  /** The process was told to end, which nobody chose in the app (HCS-34). */
  onSignal(loginSessionClosing: boolean): void {
    this.#end(loginSessionClosing ? 'stop' : 'leave')
  }

  /** From here on the tray offers "Restart to update" (HCS-21). */
  onUpdateReady(): void {
    this.#updateReady = true
  }

  #end(ending: Ending): void {
    // The first decision stands: a quit under way is not turned into another.
    this.#ending ??= ending
    this.ports.quit()
  }

  #ask(stopsSessions: boolean, go: () => void): Promise<void> {
    if (this.#confirming) return this.#confirming
    if (this.#ending) return Promise.resolve()
    const counting = this.ports.counting()
    if (counting) {
      this.#confirming = counting.then(() => {
        this.#confirming = null
        return this.#ask(stopsSessions, go)
      })
      return this.#confirming
    }
    const running = this.ports.runningCount()
    if (!stopsSessions || running === 0) {
      go()
      return Promise.resolve()
    }
    this.#confirming = this.ports.confirmQuit(running).then((quit) => {
      this.#confirming = null
      if (quit) go()
    })
    return this.#confirming
  }

  reveal(): void {
    this.ports.revealWindow()
  }

  menuTemplate(): TrayMenuItem[] {
    return [
      { label: 'Open Playground', click: () => this.reveal() },
      ...(this.#updateReady
        ? [{ label: 'Restart to update' as const, click: () => void this.requestRestart() }]
        : []),
      { label: 'Quit', click: () => void this.requestQuit() }
    ]
  }
}
