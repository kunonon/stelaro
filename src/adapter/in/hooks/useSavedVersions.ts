import { useMemo, useState } from "react"
import type { ReadNow } from "@/adapter/in/hooks/useResourceDetail"
import type { ResourceMemory } from "@/adapter/in/hooks/useResourceMemory"
import { errorMessage, errorText } from "@/domain/error-text"
import { parseManifest, toYaml } from "@/domain/manifest"
import { uidOf } from "@/domain/overview"
import {
  restoreSave,
  type SavedVersion,
  saveDiffText,
  savedVersion,
} from "@/domain/saved-versions"
import { withoutServerFields } from "@/domain/server-fields"

// Values passed to the Previous versions screen.
export interface VersionsView {
  // Save times. Newest first.
  options: { at: number; label: string }[]
  selected: number
  onSelect: (at: number) => void
  // The current contents shown in the diff, and the contents with the fields that save changed
  // reverted to their previous values.
  before: string
  after: string
  restored: string[]
  // Fields not reverted because they were changed elsewhere after the save.
  skipped: string[]
  // Reason the reverted body could not be built.
  error: string
  // Reason the current contents could not be re-read. The comparison is then with the last read
  // contents.
  readError: string
  // Whether the current contents are being re-read. Until it finishes, compares with the last read
  // contents.
  reading: boolean
  // Whether old saves were discarded for exceeding the limit.
  dropped: boolean
  notice: string
  onCopy: () => void
  onEdit: () => void
  onClose: () => void
}

const NOTHING_SAVED = "Nothing was saved from this tab"
const UNSAVED = "Save or revert your changes first"
const LOST = "This resource no longer exists or was recreated"

// Versions saved in this tab and copying the save diff. memory holds the versions.
export function useSavedVersions({
  memory,
  object,
  readAt,
  secret,
  lost,
  resource,
  cluster,
  editor,
  refresh,
  copy,
  localTime,
}: {
  memory: ResourceMemory
  // Latest object.
  object: unknown
  // Time object was last read.
  readAt: number | null
  // For a Secret, no version is kept; only the changed key names.
  secret: boolean
  // Whether object no longer exists or was recreated as a different object of the same name. Not
  // the current contents, so not used for comparison.
  lost: boolean
  // Target and connection target written at the head of the diff text.
  resource: string
  cluster: string
  editor: { dirty: boolean; text: string; setText: (text: string) => void }
  refresh: ReadNow
  copy: (text: string) => Promise<void>
  // Turns a time into text in the local time zone. The short one is for the menu, the long one for
  // the diff text.
  localTime: { short: (at: number) => string; long: (at: number) => string }
}) {
  // The selected save. null if the screen is closed.
  const [selected, setSelected] = useState<number | null>(null)
  // Result of copying. Not shown once the body changes.
  const [copied, setCopied] = useState<{ note: string; text: string } | null>(
    null,
  )
  // Failure of the re-read on open. Not shown if read successfully afterwards (once readAt
  // advances).
  const [unread, setUnread] = useState<{
    readAt: number | null
    reason: string
  } | null>(null)
  const [reading, setReading] = useState(false)
  // Closes if it disappears while open. The reason appears in the pane's result row.
  if (lost && selected !== null) setSelected(null)
  const { versions, dropped } = memory.versionsOf(uidOf(object))
  const latest = versions[0] as SavedVersion | undefined
  const chosen = versions.find(({ at }) => at === selected)
  const restoration = useMemo(() => {
    if (!chosen || "keys" in chosen) return null
    const result = restoreSave(chosen, object)
    if ("error" in result) return { ...EMPTY, error: result.error }
    const plain = (value: unknown) =>
      toYaml(withoutServerFields(value), { sortKeys: true })
    return {
      ...EMPTY,
      ...result,
      before: plain(object),
      after: plain(parseManifest(result.text).value),
    }
  }, [chosen, object])

  const copyVersion = (version: SavedVersion) => {
    const note = (note: string) => setCopied({ note, text: editor.text })
    copy(
      saveDiffText(version, {
        resource,
        cluster,
        savedAt: localTime.long(version.at),
      }),
    ).then(
      () =>
        note(`Copied the diff of the save at ${localTime.short(version.at)}`),
      (cause) => note(`Could not copy the diff: ${errorMessage(cause)}`),
    )
  }
  // On open, brings the current contents up to date. Even if unreadable, compares with the last
  // read contents.
  const open = () => {
    if (!latest || blocked) return
    setSelected(latest.at)
    setCopied(null)
    setUnread(null)
    setReading(true)
    refresh()
      .catch((cause) =>
        setUnread({
          readAt,
          reason: `Could not read the latest version: ${errorText(cause)}`,
        }),
      )
      .finally(() => setReading(false))
  }
  const close = () => {
    setSelected(null)
    setCopied(null)
  }
  const blocked = secret
    ? "Versions of a Secret are not kept"
    : !latest
      ? NOTHING_SAVED
      : lost
        ? LOST
        : editor.dirty
          ? UNSAVED
          : null
  const notice = copied?.text === editor.text ? copied.note : ""
  // Items of the editor's ⋯ menu.
  const menu = [
    {
      id: "copy-diff",
      label: latest
        ? `Copy as diff (saved at ${localTime.short(latest.at)})`
        : "Copy as diff",
      disabled: latest ? null : NOTHING_SAVED,
      select: () => latest && copyVersion(latest),
    },
    {
      id: "previous-versions",
      label: "Previous versions…",
      disabled: blocked,
      select: open,
    },
  ]
  const view: VersionsView | null =
    chosen && restoration && !editor.dirty
      ? {
          ...restoration,
          options: versions.map(({ at }) => ({
            at,
            label: `Saved at ${localTime.short(at)}`,
          })),
          selected: chosen.at,
          onSelect: setSelected,
          readError: unread?.readAt === readAt ? unread.reason : "",
          reading,
          dropped,
          notice,
          onCopy: () => copyVersion(chosen),
          onEdit: () => {
            if (restoration.text === "") return
            editor.setText(restoration.text)
            close()
          },
          onClose: close,
        }
      : null
  return {
    menu,
    view,
    close,
    notice,
    // Edit previous version of the result row. Opens with the latest version. Holds a reason when
    // it cannot be pressed, and is not shown for Secrets.
    openPrevious: secret ? null : { disabled: blocked, select: open },
    record: (at: number, before: unknown, after: unknown) =>
      memory.addVersion(uidOf(after), savedVersion(at, before, after, secret)),
  }
}

const EMPTY = {
  text: "",
  before: "",
  after: "",
  restored: [] as string[],
  skipped: [] as string[],
  error: "",
}
