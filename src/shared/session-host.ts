/**
 * Where the app's sessions run (AD-072): `herdr` outlives the app, `fallback`
 * is the PTY host, which ends with it (HCS-26); `starting` until that is known.
 */
export type HostStatus =
  | { kind: 'starting' }
  | { kind: 'herdr' }
  | { kind: 'fallback'; reason: string }

/** The notice shown while sessions run in the fallback (HCS-27). */
export const FALLBACK_NOTICE =
  'herdr-core is unavailable: sessions will stop if Playground closes, crashes or restarts to update.'
