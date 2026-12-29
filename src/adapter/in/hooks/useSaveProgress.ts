import { useCallback, useEffect, useRef } from "react"
import { AUTO_REFRESH_MS } from "@/adapter/in/hooks/useAutoRefresh"
import { useProgress } from "@/adapter/in/hooks/useProgress"
import type { ReadNow } from "@/adapter/in/hooks/useResourceDetail"
import { isOngoing, type ResultLine } from "@/domain/change"
import { isMissing } from "@/domain/refused"
import {
  isWatchedSave,
  type SavedChange,
  savedChange,
  saveProgress,
} from "@/domain/save-progress"

// Watching through after a save.
export interface SaveWatch extends SavedChange {
  // Whether it keeps reading until applied or known not to progress.
  watching: boolean
  // Row when the watch ended. null if not ended yet or for saves not watched through.
  line: ResultLine | null
}

// Does not hold a copy of the object, so as not to keep a Secret's previous values in memory while
// the result row remains.
export const saveWatch = (
  at: number,
  before: unknown,
  after: unknown,
): SaveWatch => ({
  ...savedChange(at, after),
  watching: isWatchedSave(before, after),
  line: null,
})

// Keeps reading the object until the saved change is rolled out and makes it one row. refresh is
// the only read of the object, and while watching through, the detail pane's background re-reads
// are stopped (watched in useResourceDetail). The Pod list is used only to decide reasons, so it is
// read along at the usual interval (10 seconds). Does not read in a hidden tab, and re-reads on
// return.
export function useSaveProgress({
  save,
  onChange,
  active,
  refresh,
}: {
  save: SaveWatch | null
  onChange: (update: (save: SaveWatch | null) => SaveWatch | null) => void
  active: boolean
  refresh: ReadNow
}): { line: ResultLine | null; retry: () => void } {
  const podsReadAt = useRef(0)
  const watching = save?.watching === true && active
  const { line, stopped } = useProgress(
    watching
      ? async () => {
          const pods = Date.now() - podsReadAt.current >= AUTO_REFRESH_MS
          if (pods) podsReadAt.current = Date.now()
          try {
            return { object: await refresh({ pods }) }
          } catch (cause) {
            // If it has disappeared, continued reading changes nothing.
            if (isMissing(cause)) return { object: null }
            throw cause
          }
        }
      : null,
    ({ object }) =>
      save ? saveProgress(save, object) : { tone: "done", text: "" },
    save ? `${save.uid}/${save.at}` : null,
  )
  const settled = watching && line && (!isOngoing(line) || stopped)
  useEffect(() => {
    if (settled)
      onChange((current) => current && { ...current, watching: false, line })
  }, [settled, line, onChange])
  return {
    line: save && (save.line ?? line),
    // When Refresh is pressed, restarts watches that have no conclusion yet.
    retry: useCallback(
      () =>
        onChange((current) =>
          current?.line && current.line.tone !== "done"
            ? { ...current, watching: true, line: null }
            : current,
        ),
      [onChange],
    ),
  }
}
