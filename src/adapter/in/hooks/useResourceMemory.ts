import { useCallback, useState } from "react"
import {
  type ChangeRecording,
  recordRead,
  startRecording,
} from "@/domain/change-record"
import type { SavedVersion } from "@/domain/saved-versions"

// Number of saves kept per resource. Holds the object before and after, so it does not keep
// growing.
const VERSION_LIMIT = 20

interface Memory {
  // Newest first.
  versions: SavedVersion[]
  // Whether old ones were discarded for exceeding the limit.
  dropped: boolean
}
const EMPTY: Memory = { versions: [], dropped: false }

// What is kept per resource even after the detail pane is closed. A cluster tab holds one, and it
// is lost on closing the tab or disconnecting. The key is uid, so an object recreated under the
// same name does not show what belonged to the previous one. Written neither to the settings file
// nor to the Operation Log.
export function useResourceMemory() {
  const [memory, setMemory] = useState<ReadonlyMap<string, Memory>>(new Map())
  const addVersion = useCallback(
    (uid: string, version: SavedVersion) =>
      setMemory((current) => {
        const { versions, dropped } = current.get(uid) ?? EMPTY
        return new Map(current).set(uid, {
          versions: [version, ...versions].slice(0, VERSION_LIMIT),
          dropped: dropped || versions.length === VERSION_LIMIT,
        })
      }),
    [],
  )
  // Records of changes. Resources not being recorded are not included. Not started for Secrets
  // (useChangeRecord).
  const [recordings, setRecordings] = useState<
    ReadonlyMap<string, ChangeRecording>
  >(new Map())
  const startRecord = useCallback(
    (uid: string, object: unknown, at: number) =>
      setRecordings((current) =>
        new Map(current).set(uid, startRecording(object, at)),
      ),
    [],
  )
  // Adds a read object to the record. Does nothing if not recording.
  const addRead = useCallback(
    (uid: string, object: unknown, readAt: number) =>
      setRecordings((current) => {
        const recording = current.get(uid)
        const next = recording && recordRead(recording, object, readAt)
        return !next || next === recording
          ? current
          : new Map(current).set(uid, next)
      }),
    [],
  )
  const clearRecord = useCallback(
    (uid: string) =>
      setRecordings(
        (current) => new Map([...current].filter(([key]) => key !== uid)),
      ),
    [],
  )
  return {
    recordingOf: (uid: string) => recordings.get(uid) ?? null,
    startRecord,
    addRead,
    clearRecord,
    versionsOf: (uid: string): Memory => memory.get(uid) ?? EMPTY,
    addVersion,
  }
}

export type ResourceMemory = ReturnType<typeof useResourceMemory>
