import { useState } from "react"
import type { DetailAction } from "@/adapter/in/hooks/useDetailActions"
import type { DetailContext } from "@/adapter/in/hooks/useDetailSections"
import { useWaitPlace } from "@/adapter/in/hooks/wait-store"
import { errorMessage } from "@/domain/error-text"
import { uidOf } from "@/domain/overview"
import { waitResult } from "@/domain/waiting"

const NOTIFY = "Notify when done"

// Kinds that have an end. The value is "group/plural" (kept in line with judge in waiting.rs in
// Rust).
const KINDS = new Set([
  "apps/deployments",
  "apps/statefulsets",
  "apps/daemonsets",
  "batch/jobs",
  "/pods",
])

// "Notify when done" in the detail header. The implementation keeps reading until it finishes,
// failure is decided or it disappears. Continues even when the pane is closed; the list and
// cancellation are shown in the status bar.
export function useNotifyAction({
  api,
  connectionId,
  target,
  object,
}: DetailContext): DetailAction[] {
  const { waits, connection, items } = useWaitPlace()
  // Wait started in this pane. The result is also shown inside the pane.
  const [own, setOwn] = useState<number | null>(null)
  if (!KINDS.has(`${target.kind.group}/${target.kind.plural}`)) return []
  const subject = `${target.kind.kind} ${target.name}`
  const label = `${subject} in ${target.namespace}`
  const waiting = items.some(
    (item) =>
      item.what === NOTIFY &&
      item.subject === label &&
      item.connection.id === connectionId &&
      item.state.status === "waiting",
  )
  const uid = uidOf(object)
  const item = items.find(({ id }) => id === own)
  const start = () => {
    let stop: (() => void) | null = null
    let over = false
    const id = waits.begin({
      connection: { id: connectionId, name: connection.name },
      subject: label,
      what: NOTIFY,
      text: null,
      stop: () => {
        over = true
        stop?.()
      },
    })
    setOwn(id)
    api
      .waitForDone(connectionId, target, uid, (event) => {
        if (event.kind === "waiting") return waits.progress(id, event.text)
        over = true
        waits.end(
          id,
          waitResult(
            subject,
            [target.namespace, connection.name].filter(Boolean).join(" · "),
            event,
          ),
        )
      })
      .then(
        (started) => {
          // Canceled before starting. If it has ended, there is nothing to stop.
          if (over) started()
          else stop = started
        },
        (cause) =>
          waits.end(id, {
            tone: "failed",
            text: `Could not start waiting for ${subject}: ${errorMessage(cause)}`,
            notice: null,
          }),
      )
  }
  return [
    {
      id: "notify-done",
      label: NOTIFY,
      group: "inspect",
      primary: false,
      changes: false,
      disabled: waiting
        ? "Already waiting. You can cancel it from Notifications in the status bar."
        : uid === ""
          ? "The resource has not been read yet"
          : null,
      select: start,
      result: item && {
        ...(item.state.status === "ended"
          ? {
              tone: item.state.tone === "muted" ? "note" : item.state.tone,
              text: item.state.text,
            }
          : item.state.text === null
            ? { tone: "progress", text: `Reading this ${target.kind.kind}…` }
            : {
                tone: "progress",
                background: true,
                text: `Waiting for this ${target.kind.kind} to finish`,
                detail: `${item.state.text ? `${item.state.text}. ` : ""}You can close this pane. The result appears in the status bar and as a notification.`,
              }),
        onDismiss: () => setOwn(null),
      },
    },
  ]
}
