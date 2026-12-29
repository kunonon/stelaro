import { useEffect } from "react"
import { AUTO_REFRESH_MS } from "@/adapter/in/hooks/useAutoRefresh"
import { refreshWait, useRefreshMode } from "@/adapter/in/hooks/useRefreshMode"
import type { ResourceMemory } from "@/adapter/in/hooks/useResourceMemory"
import type { ChangeRecording } from "@/domain/change-record"
import { uidOf } from "@/domain/overview"

// The values passed to the change record on the Events tab
export interface ChangeRecordView {
  // null if not recording
  recording: ChangeRecording | null
  // Re-read interval (milliseconds). null in the mode that reads only when asked.
  interval: number | null
  // Whether it is gone or was recreated as something else, so comparison cannot continue
  lost: boolean
  start: () => void
  clear: () => void
}

// The change record of one open resource. It only compares objects the detail pane read and reads
// nothing itself.
// The record is held by memory (the cluster tab), so it continues after reopening the pane.
// For a Secret, returns null and records nothing (values would enter the record, and continually
// reading the object would add to the API server's audit log).
export function useChangeRecord({
  memory,
  object,
  readAt,
  secret,
  lost,
}: {
  memory: ResourceMemory
  object: unknown
  // When object was last read
  readAt: number | null
  secret: boolean
  lost: boolean
}): ChangeRecordView | null {
  const uid = uidOf(object)
  const { addRead } = memory
  const wait = refreshWait(useRefreshMode(), AUTO_REFRESH_MS)
  useEffect(() => {
    if (!secret && uid && readAt !== null) addRead(uid, object, readAt)
  }, [addRead, secret, uid, object, readAt])
  if (secret || !uid || readAt === null) return null
  return {
    recording: memory.recordingOf(uid),
    interval: Number.isFinite(wait) ? wait : null,
    lost,
    start: () => memory.startRecord(uid, object, readAt),
    clear: () => memory.clearRecord(uid),
  }
}
