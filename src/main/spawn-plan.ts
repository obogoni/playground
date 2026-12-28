/**
 * Turns an agent definition + working directory + shell preference into the
 * concrete PTY launch. The agent is *never* spawned as the PTY's own process:
 * it is auto-run as a command inside a hosting shell so `.cmd`/`.ps1` PATH
 * shims and PATH resolution behave exactly as they do in a real terminal
 * (the `code`-is-a-`.cmd`-shim lesson from ShortcutLauncher — spawning the
 * shim directly is the spawn-ENOENT class of bug, PRD story 15).
 *
 * Pure: no filesystem, no spawn. The one unit-tested seam of the agent spike.
 */

export type Shell = 'pwsh' | 'cmd'

/** The user's own shell on Linux and macOS (HCS-33), by the path it runs from. */
export interface UnixShell {
  kind: 'posix' | 'fish'
  path: string
}

/** What a session's command line is hosted in. */
export type HostShell = Shell | UnixShell

export interface AgentDef {
  name: string
  /** The agent executable as you'd type it in a shell (e.g. `claude`). */
  command: string
  /** Extra arguments appended after the command. */
  args: string[]
  icon?: string
  /** Tile tint token (handoff agent→colour, e.g. `--accent`); default token when unset. */
  color?: string
  /**
   * The byte Ctrl+Z must put on this agent's PTY (TCU-01). TUIs disagree:
   * Claude Code binds undo to Ctrl+_ (US, 0x1F) and treats Ctrl+Z as suspend,
   * while opencode's `input_undo` default is literally ctrl+z. Unset means the
   * terminal default, SUB (0x1A) — the app only deviates where an agent is
   * known to need it.
   */
  undoByte?: string
}

export interface SpawnPlan {
  /** Shell binary node-pty spawns (`pwsh.exe` / `cmd.exe`). */
  file: string
  /** Shell arguments that make it auto-run `autoCommand` and stay live after. */
  args: string[]
  /** PTY working directory, carried through untouched. */
  cwd: string
  /** The agent command line auto-run inside the shell. */
  autoCommand: string
}

// Tokens with whitespace or shell metacharacters must be quoted, or the host
// shell re-splits them and the original argv is lost (e.g. `--message`,
// `hello world` would arrive as three tokens). Quoting is per-shell because
// pwsh and cmd disagree on quote/escape rules.
const PWSH_NEEDS_QUOTE = /[\s'"`$;&|<>(){}@#]/
const CMD_NEEDS_QUOTE = /[\s"^&|<>()]/

/** PowerShell single-quote: literal (no expansion); embedded `'` is doubled. */
function quotePwsh(token: string): string {
  if (token === '') return "''"
  if (!PWSH_NEEDS_QUOTE.test(token)) return token
  return `'${token.replace(/'/g, "''")}'`
}

/** cmd.exe double-quote: wraps the token; embedded `"` is doubled. */
function quoteCmd(token: string): string {
  if (token === '') return '""'
  if (!CMD_NEEDS_QUOTE.test(token)) return token
  return `"${token.replace(/"/g, '""')}"`
}

const UNIX_SAFE = /^[\w@%+=:,./-]+$/

/** Single quotes keep a token literal in every Unix shell; fish still reads `\` inside them. */
function quoteUnix(tokens: string[], shell: UnixShell): string {
  const quote = (token: string, i: number): string => {
    // A leading `NAME=value` would be read as an assignment, not as the command.
    if (UNIX_SAFE.test(token) && !(i === 0 && token.includes('='))) return token
    const literal = shell.kind === 'fish' ? token.replaceAll('\\', '\\\\') : token
    return `'${literal.replaceAll("'", "'\\''")}'`
  }
  return tokens.map(quote).join(' ')
}

/**
 * The user's shell runs the line with its interactive files, so aliases and the
 * PATH set in `.bashrc` or `.zshrc` are there, and `sh` puts a fresh prompt of
 * the same shell in its place when it ends, by itself or by Ctrl+C (HCS-33).
 * The line reaches it as an argument, so no quoting layer touches it. The last
 * `:` keeps bash from replacing itself with the command, which would leave the
 * terminal without a foreground process group for the prompt that follows. The
 * trap keeps `sh` itself alive when Ctrl+C reaches it too, as it does under fish.
 */
const UNIX_HOST = 'trap : INT; "$0" -i -c "$1\n:"; exec "$0" -i'

function unixPlan(shell: UnixShell, line: string, cwd: string): SpawnPlan {
  return { file: '/bin/sh', args: ['-c', UNIX_HOST, shell.path, line], cwd, autoCommand: line }
}

const POSIX_SHELLS = ['bash', 'zsh', 'ksh', 'dash', 'sh']

/**
 * The shell sessions are hosted in: the one chosen in Settings on Windows, the
 * user's login shell elsewhere. A login shell this app cannot write a line for
 * is answered with bash.
 */
export function hostShell(
  platform: NodeJS.Platform,
  chosen: Shell,
  env: NodeJS.ProcessEnv
): HostShell {
  if (platform === 'win32') return chosen
  const path = env.SHELL ?? ''
  const name = path.slice(path.lastIndexOf('/') + 1)
  if (name === 'fish') return { kind: 'fish', path }
  return { kind: 'posix', path: POSIX_SHELLS.includes(name) ? path : '/bin/bash' }
}

/**
 * `pwsh -NoExit -Command <cmd>` and `cmd /K <cmd>` both run the agent and then
 * keep the shell live, so when the agent quits the developer drops back to a
 * usable prompt instead of the PTY closing (spec: agent-exit → live prompt).
 */
export function buildSpawnPlan(agent: AgentDef, cwd: string, shell: HostShell): SpawnPlan {
  if (typeof shell === 'object') {
    return unixPlan(shell, quoteUnix([agent.command, ...agent.args], shell), cwd)
  }
  if (shell === 'cmd') {
    const autoCommand = [agent.command, ...agent.args].map(quoteCmd).join(' ').trim()
    return { file: 'cmd.exe', args: ['/K', autoCommand], cwd, autoCommand }
  }
  // In PowerShell a quoted command is a string *expression* (it echoes, it
  // doesn't run), so when the command token needs quoting we invoke it through
  // the call operator (`&`) to preserve execution semantics.
  const command = quotePwsh(agent.command)
  const head = command === agent.command ? command : `& ${command}`
  const autoCommand = [head, ...agent.args.map(quotePwsh)].join(' ').trim()
  return { file: 'pwsh.exe', args: ['-NoExit', '-Command', autoCommand], cwd, autoCommand }
}

/**
 * Ad-hoc sibling of `buildSpawnPlan`: the user typed a whole shell line, so it
 * is hosted **verbatim** (no per-token re-quoting — `buildSpawnPlan`'s argv
 * quoting would corrupt syntax the user wrote on purpose). Same `-NoExit`/`/K`
 * keep-shell-live convention so the prompt survives after the command ends.
 */
export function buildRawSpawnPlan(command: string, cwd: string, shell: HostShell): SpawnPlan {
  if (typeof shell === 'object') return unixPlan(shell, command, cwd)
  if (shell === 'cmd') {
    return { file: 'cmd.exe', args: ['/K', command], cwd, autoCommand: command }
  }
  return { file: 'pwsh.exe', args: ['-NoExit', '-Command', command], cwd, autoCommand: command }
}

/** The env var that carries a session's initial prompt into its pwsh host. */
export const PROMPT_ENV = 'PLAYGROUND_PROMPT'

/**
 * Prompted sibling of `buildSpawnPlan`: always pwsh on Windows, whatever the
 * default shell, because cmd cannot carry a line break or `"` inside one argument.
 * The prompt never enters this command line (no quoting layer can corrupt
 * it): the PTY env carries it in `PROMPT_ENV`, which the line moves into a
 * local and removes before the agent starts, so the agent's own children never
 * see it. `--` ends option parsing, so a prompt starting with `-` (a Markdown
 * list) is still the positional prompt, after any flags in `args`.
 */
export function buildPromptSpawnPlan(
  agent: AgentDef,
  cwd: string,
  shell: HostShell = 'pwsh'
): SpawnPlan {
  if (typeof shell === 'object') {
    const take =
      shell.kind === 'fish'
        ? `set p $${PROMPT_ENV}; set -e ${PROMPT_ENV}`
        : `p=$${PROMPT_ENV}; unset ${PROMPT_ENV}`
    const line = `${take}; ${quoteUnix([agent.command, ...agent.args], shell)} -- "$p"`
    return unixPlan(shell, line, cwd)
  }
  const call = ['&', quotePwsh(agent.command), ...agent.args.map(quotePwsh), '--', '$p'].join(' ')
  const autoCommand = `$p = $env:${PROMPT_ENV}; Remove-Item Env:${PROMPT_ENV}; ${call}`
  return { file: 'pwsh.exe', args: ['-NoExit', '-Command', autoCommand], cwd, autoCommand }
}
