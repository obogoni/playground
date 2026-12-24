import { useEffect, useState } from 'react'
import type { HostStatus } from '../../../shared/session-host'
import { api } from './api'

/** Where sessions run (HCS-27): asked once, then kept by main's pushes. */
export function useHostStatus(): HostStatus {
  const [status, setStatus] = useState<HostStatus>({ kind: 'starting' })

  useEffect(() => {
    let pushed = false
    const off = api.on('host:status', (next) => {
      pushed = true
      setStatus(next)
    })
    api
      .invoke('host:get-status')
      .then((next) => {
        // A push that came meanwhile is newer than the answer.
        if (!pushed) setStatus(next)
      })
      .catch(console.error)
    return off
  }, [])

  return status
}
