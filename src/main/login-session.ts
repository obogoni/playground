import { execFile } from 'node:child_process'

/** Answers `loginctl`'s output for these arguments, or rejects. */
export type Loginctl = (args: string[]) => Promise<string>

const loginctl: Loginctl = (args) =>
  new Promise((resolve, reject) => {
    execFile('loginctl', args, { timeout: 1000, encoding: 'utf8' }, (err, stdout) =>
      err ? reject(err) : resolve(stdout)
    )
  })

/**
 * Whether the user is logging out, which ends every program with the same
 * signal a stray `kill` sends (HCS-20, HCS-34). Asked of systemd's login
 * manager, about the app's login session or, when a desktop did not name it,
 * about the account; without an answer a signal is only a signal.
 */
export async function loginSessionClosing(
  env: NodeJS.ProcessEnv = process.env,
  run: Loginctl = loginctl
): Promise<boolean> {
  const id = env.XDG_SESSION_ID
  const whose = id ? ['show-session', id] : ['show-user', String(process.getuid?.() ?? '')]
  try {
    const state = await run([...whose, '--property=State', '--value'])
    return state.trim() === 'closing'
  } catch {
    return false
  }
}
