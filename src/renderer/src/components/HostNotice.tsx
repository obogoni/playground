import type { JSX } from 'react'
import { FALLBACK_NOTICE, type HostStatus } from '../../../shared/session-host'
import './HostNotice.css'

/**
 * Says that sessions end with the app while herdr-core is unavailable, and why
 * (HCS-27). It cannot be dismissed: it holds until the app starts with
 * herdr-core again.
 */
export function HostNotice({ status }: { status: HostStatus }): JSX.Element | null {
  if (status.kind !== 'fallback') return null
  return (
    <div className="host-notice" role="status">
      <span className="host-notice-text">{FALLBACK_NOTICE}</span>
      <span className="host-notice-reason">{status.reason}</span>
    </div>
  )
}
