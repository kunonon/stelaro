import { useEffect, useRef, useState } from "react"
import { errorMessage } from "@/domain/error-text"
import type { DiscoveredKind, KindFailure } from "@/domain/resource"
import type { ClusterApi } from "@/port/cluster-api"

// Interval and count of re-reads after a failure. Recovers from temporary failures right after
// connecting.
// The count is limited so that persistent failures such as missing permission do not keep piling
// into the Operation Log.
export const API_RESOURCES_RETRY_MS = 15_000
export const API_RESOURCES_MAX_RETRIES = 4

interface Discovery {
  // Listable kinds in the cluster. null if not read yet.
  kinds: DiscoveredKind[] | null
  // Groups whose kind list could not be read, and why
  failed: KindFailure[]
  // The last reason when it could not be read even after re-reading up to the limit. null while
  // re-reading.
  error: string | null
}

const UNREAD: Discovery = { kinds: null, failed: [], error: null }

// Whether the read result equals the previous one. If so, keep passing the previous value and do
// not rebuild the lists and searches made from kinds.
const sameResult = (a: Discovery, b: Discovery) =>
  JSON.stringify([a.kinds, a.failed]) === JSON.stringify([b.kinds, b.failed])

// Reads the kinds in the cluster (including Argo CD and CRDs) per connection.
// On failure, re-reads at intervals up to the limit, reporting nothing meanwhile (so as not to show
// temporary failures right after connecting).
// Once the limit is used up, puts the last reason in error and stops. retry reads once, clearing
// error on success and putting the new reason in error on failure (automatic re-reading does not
// restart).
// When reloads advances (on reconnect), re-reads with the limit count reset. While re-reading and
// on failure, the previous result is shown as is (so kinds do not vanish during a re-read).
export function useApiResources(
  api: Pick<ClusterApi, "listKinds">,
  connectionId: string,
  reloads = 0,
) {
  const [discovery, setDiscovery] = useState<Discovery>(UNREAD)
  // The connection the previous result was read from. The previous result is cleared only when it
  // changes.
  const shown = useRef(connectionId)
  // Number of times retry was requested. Each advance reads once.
  const [retries, setRetries] = useState(0)
  const once = useRef(false)
  // Whether it is reading (including while waiting for an interval re-read)
  const [loading, setLoading] = useState(true)

  // biome-ignore lint/correctness/useExhaustiveDependencies: reloads and retries are signals to re-read
  useEffect(() => {
    let stale = false
    let timer: ReturnType<typeof setTimeout> | undefined
    if (shown.current !== connectionId) {
      shown.current = connectionId
      setDiscovery(UNREAD)
    }
    const manual = once.current
    once.current = false
    setLoading(true)
    const load = (attempt: number) => {
      api.listKinds(connectionId).then(
        (found) => {
          if (stale) return
          setLoading(false)
          const next = { kinds: found.kinds, failed: found.failed, error: null }
          setDiscovery((current) =>
            !sameResult(current, next)
              ? next
              : current.error === null
                ? current
                : { ...current, error: null },
          )
        },
        (cause) => {
          if (stale) return
          if (manual || attempt >= API_RESOURCES_MAX_RETRIES) {
            setLoading(false)
            setDiscovery((current) => ({
              ...current,
              error: errorMessage(cause),
            }))
            return
          }
          timer = setTimeout(() => load(attempt + 1), API_RESOURCES_RETRY_MS)
        },
      )
    }
    load(0)
    return () => {
      stale = true
      clearTimeout(timer)
    }
  }, [api, connectionId, reloads, retries])

  return {
    ...discovery,
    loading,
    retry: () => {
      once.current = true
      setRetries((current) => current + 1)
    },
  }
}
