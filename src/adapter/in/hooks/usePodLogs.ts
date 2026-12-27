import { useCallback, useEffect, useRef, useState } from "react"
import {
  createLogFollow,
  type LogFollow,
  type LogRequest,
  type LogState,
  NO_LOGS,
} from "@/adapter/in/hooks/log-follow"
import type { ClusterApi } from "@/port/cluster-api"

// Follows logs. Does nothing while `request` is null. Stops following when selection changes or it
// leaves the UI. If only the candidates change, starts or stops only the difference. While
// `visible` is false (the cluster tab is hidden), keeps following and accumulating lines but does
// not put them on screen. Once visible, emits the accumulated lines and status at once.
export function usePodLogs(
  api: Pick<ClusterApi, "streamLogs">,
  connectionId: string,
  request: LogRequest | null,
  visible: boolean,
) {
  const [state, setState] = useState<LogState>(NO_LOGS)
  const active = request !== null
  const selection = request?.selection ?? ""
  const previous = request?.previous ?? false
  const follow = useRef<LogFollow | null>(null)
  // Key of the next line to arrive.
  const [keys] = useState({ next: 0 })

  // Does not restart when visibility changes (the lines and scrolled-back position would be lost).
  useEffect(() => follow.current?.setVisible(visible), [visible])

  // biome-ignore lint/correctness/useExhaustiveDependencies: restarts when selection changes
  useEffect(() => {
    if (!request) {
      setState(NO_LOGS)
      return
    }
    const started = createLogFollow(api, connectionId, request, keys, visible)
    follow.current = started
    const unsubscribe = started.subscribe(() => setState(started.current()))
    // Clears the previous target's lines before starting.
    setState(started.current())
    return () => {
      unsubscribe()
      // A handed-over follow is stopped by the receiver.
      if (follow.current === started) started.stop()
      follow.current = null
    }
  }, [api, connectionId, active, selection, previous])

  // If candidates change, starts or stops only the difference. Placed after the effect above (right
  // after starting there is no difference, so it does nothing).
  useEffect(() => {
    if (request) follow.current?.update(request)
  })

  return {
    ...state,
    retry: useCallback(() => follow.current?.retry(), []),
    // The current follow. null if not following.
    follow: useCallback(() => follow.current, []),
    // Hands over the follow without stopping it. The handed-over follow holds the lines and state.
    // null if not following. Set request to null next (otherwise nothing shows until the same
    // target is restarted).
    detach: useCallback(() => {
      const given = follow.current
      follow.current = null
      return given
    }, []),
  }
}
