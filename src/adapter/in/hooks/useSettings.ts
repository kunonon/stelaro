import { useEffect, useRef, useState, useSyncExternalStore } from "react"
import type { RowDensity } from "@/domain/resource"
import {
  colorSchemeOf,
  DEFAULT_SETTINGS,
  type Settings,
  type Theme,
  tidySettings,
} from "@/domain/settings"
import type { DesktopApi } from "@/port/desktop-api"
import {
  SettingsFileError,
  SettingsRejectedError,
  type SettingsStore,
} from "@/port/settings-store"

const messageOf = (cause: unknown) =>
  cause instanceof Error ? cause.message : String(cause)

// Values with the change applied. This is the only path for changing settings (reset is the
// defaults), so both the UI's values and the file's values are tidied here.
const applied = (settings: Settings, patch: Partial<Settings>) =>
  tidySettings({ ...settings, ...patch })

const PREFERS_DARK = "(prefers-color-scheme: dark)"

function subscribeSystemDark(onChange: () => void) {
  const media = window.matchMedia?.(PREFERS_DARK)
  media?.addEventListener("change", onChange)
  return () => media?.removeEventListener("change", onChange)
}

// In environments with no means of knowing the OS color scheme (jsdom in tests), regards it as
// dark.
const systemDarkNow = () => window.matchMedia?.(PREFERS_DARK).matches ?? true

// Whether the OS color scheme is dark. Re-renders when the OS setting changes.
function useSystemDark(): boolean {
  return useSyncExternalStore(subscribeSystemDark, systemDarkNow)
}

// Holds settings state and saves through the injected SettingsStore. The color scheme is reflected
// in the class of <html> (for system, switched to match the OS color scheme).
//
// The settings file can be edited by hand by the user, so it is not overwritten with defaults
// unintentionally. Saving happens only after loading succeeds (status is ready).
// - Saving before loading finishes would overwrite the unread file with defaults.
// - An unreadable file (broken JSON, one written by a newer version than this app) is left as is
//   until the user chooses reset.
// - When reading itself fails (wrong permissions, a sharing violation while another process has it
//   open, and so on), the contents may be intact, so reset is not offered and the user re-reads
//   with retry.
export function useSettings(
  store: SettingsStore,
  desktop: Pick<DesktopApi, "revealPath">,
) {
  const [settings, setShownSettings] = useState<Settings>(DEFAULT_SETTINGS)
  // Latest values. Changes are applied on top of these. Applying on top of rendered values would
  // let changes arriving after a render, such as window and tab saves, revert color schemes or
  // columns changed meanwhile.
  const latest = useRef<Settings>(DEFAULT_SETTINGS)
  const setSettings = (next: Settings) => {
    latest.current = next
    setShownSettings(next)
  }
  // The last value that passed validation (loaded, saved, or failed at writing itself) and the
  // changes not yet saved. The value to save is built by applying changes one by one to the
  // validated value, so that rejected changes do not mix into subsequent saves.
  const accepted = useRef<Settings>(DEFAULT_SETTINGS)
  const pending = useRef<Partial<Settings>[]>([])
  const startFrom = (settings: Settings) => {
    accepted.current = settings
    setSettings(settings)
  }
  const [status, setStatus] = useState<"loading" | "ready" | "failed">(
    "loading",
  )
  const [loadError, setLoadError] = useState("")
  // Location of the settings file when unreadable. Stays empty if asking fails.
  const [filePath, setFilePath] = useState("")
  // Reading itself failed (not rejected after looking at the contents).
  const [unreadable, setUnreadable] = useState(false)
  // Incremented on every retry to redo the load.
  const [attempt, setAttempt] = useState(0)
  // Reason writing itself failed.
  const [saveError, setSaveError] = useState("")
  // Reason of a change rejected by validation. at is the number of save requests at the time of
  // rejection. session is whether it is a window and tab save.
  const [rejection, setRejection] = useState<{
    reason: string
    at: number
    session: boolean
  } | null>(null)
  const requests = useRef(0)
  // Location of the file backed up by reset. Reported until the user closes it. undefined means
  // nothing to report. null means the file vanished before rewriting and nothing was backed up.
  const [backupPath, setBackupPath] = useState<string | null | undefined>(
    undefined,
  )
  // Reason the folder could not be opened.
  const [revealError, setRevealError] = useState("")
  // Queue for saving one at a time in order, so that a later requested save does not overtake an
  // earlier one.
  const saveTail = useRef<Promise<void>>(Promise.resolve())
  // Whether a reset rewrite was requested. After success it is not reverted, so that even if an old
  // reset from before the re-render is called, it does not rewrite (on success status becomes
  // ready, and does not return to unreadable during this launch).
  const resetting = useRef(false)

  // biome-ignore lint/correctness/useExhaustiveDependencies: attempt is the re-read signal and is not used inside the effect
  useEffect(() => {
    let stale = false
    store.load().then(
      (loaded) => {
        if (stale) return
        startFrom(loaded)
        setStatus("ready")
      },
      (cause) => {
        if (stale) return
        setLoadError(messageOf(cause))
        setUnreadable(!(cause instanceof SettingsFileError))
        setStatus("failed")
        // The location is asked independently, not taken from the failure message. If unknown, the
        // button to open the folder is simply not shown.
        store.filePath().then(
          (path) => {
            if (!stale) setFilePath(path)
          },
          () => {},
        )
      },
    )
    return () => {
      stale = true
    }
  }, [store, attempt])

  const colorScheme = colorSchemeOf(settings.theme, useSystemDark())
  useEffect(() => {
    document.documentElement.classList.toggle("dark", colorScheme === "dark")
  }, [colorScheme])

  const enqueue = <T>(write: () => Promise<T>): Promise<T> => {
    const result = saveTail.current.then(write)
    // One failure does not stop the saves that follow.
    saveTail.current = result.then(
      () => undefined,
      () => undefined,
    )
    return result
  }

  // Saves on top of the latest values. The return value is the completion of the save (resolves
  // even on failure; the reason goes to saveError). If writing itself fails, keeps the UI's values
  // and writes them with the next save. If rejected by validation, reverts only that change.
  // Leaving it would get every later save rejected for the same reason.
  const update = (patch: Partial<Settings>): Promise<void> => {
    // Reflected on screen right away. While it cannot be saved, the change lasts only for this
    // launch.
    setSettings(applied(latest.current, patch))
    if (status !== "ready") return Promise.resolve()
    pending.current.push(patch)
    requests.current += 1
    const at = requests.current
    const session = "tabs" in patch
    return enqueue(async () => {
      const next = applied(accepted.current, patch)
      let failure = ""
      try {
        await store.save(next)
      } catch (cause) {
        failure = messageOf(cause)
        if (cause instanceof SettingsRejectedError) {
          pending.current.shift()
          setSettings(pending.current.reduce(applied, accepted.current))
          setRejection({ reason: failure, at: requests.current, session })
          return
        }
      }
      pending.current.shift()
      accepted.current = next
      setSaveError(failure)
      if (failure) return
      // The rejection reason is cleared when a save requested after the rejection succeeds. Window
      // and tab saves continue without the user asking, so to avoid clearing before it is read,
      // they clear only the window and tab part.
      setRejection((shown) =>
        shown && at > shown.at && (shown.session || !session) ? null : shown,
      )
    })
  }

  // Changes and saves items other than window and tabs. make receives the latest values and returns
  // only the items to change (calling it again before a render does not drop earlier changes). Does
  // not write if the value is unchanged, because every write leaves a row in the Operation Log, so
  // that calls on every list re-read do not add rows.
  const change = (
    make: (
      latest: Settings,
    ) => Partial<Omit<Settings, "window" | "tabs" | "activeTab">>,
  ): Promise<void> => {
    const patch = make(latest.current)
    const next = applied(latest.current, patch)
    return JSON.stringify(next) === JSON.stringify(latest.current)
      ? Promise.resolve()
      : update(patch)
  }

  // Backs up the unreadable settings file and then rewrites it with defaults. Called only when the
  // user chooses. Does nothing except when unreadable (failed), since it would overwrite a not yet
  // read or healthy file. Also does nothing when reading itself failed (unreadable), since the
  // contents may be intact. Values changed on screen while unreadable were not saved, so they
  // return to defaults. readonly is held per tab by the implementation side, so it is not changed
  // here (open tabs and tabs opened later stay Read-only).
  const reset = async () => {
    if (status !== "failed" || unreadable) return
    // A second press while rewriting would back up the rewritten defaults again, and the reported
    // location would no longer be a copy of the original file.
    if (resetting.current) return
    resetting.current = true
    let backup: string | null
    try {
      backup = await enqueue(() => store.reset(DEFAULT_SETTINGS))
    } catch (cause) {
      // Even when only the backup succeeded and writing failed, the original file remains, so it
      // can be pressed again.
      resetting.current = false
      setSaveError(messageOf(cause))
      return
    }
    startFrom(DEFAULT_SETTINGS)
    setLoadError("")
    setFilePath("")
    setUnreadable(false)
    setSaveError("")
    setRevealError("")
    setBackupPath(backup)
    setStatus("ready")
  }

  // Re-reads the unreadable settings file.
  const retry = () => {
    if (status !== "failed") return
    setLoadError("")
    setFilePath("")
    setUnreadable(false)
    setSaveError("")
    setRevealError("")
    setStatus("loading")
    setAttempt((count) => count + 1)
  }

  // Shows the settings file or the backed up file in the OS file manager.
  const showInFolder = (path: string) => {
    setRevealError("")
    desktop.revealPath(path).catch((cause) => setRevealError(messageOf(cause)))
  }

  return {
    settings,
    // Color scheme actually used by the UI (system resolved by the OS color scheme).
    colorScheme,
    // Loading has finished, successfully or not. Used to decide whether the window may be shown.
    settled: status !== "loading",
    // The settings file could be read (false while running on defaults because it could not). Used
    // to restore the window and tabs.
    loaded: status === "ready",
    loadError,
    filePath,
    unreadable,
    saveError: saveError || (rejection?.reason ?? ""),
    backupPath,
    revealError,
    showInFolder,
    dismissBackup: () => {
      setBackupPath(undefined)
      setRevealError("")
    },
    setTheme: (theme: Theme) => void update({ theme }),
    setRowDensity: (rowDensity: RowDensity) => void update({ rowDensity }),
    setHideConsoleWindows: (hideConsoleWindows: boolean) =>
      void update({ hideConsoleWindows }),
    // Decides the columns shown in that kind's list. Passing null returns to the default columns.
    setColumns: (kindKey: string, names: string[] | null) => {
      const { [kindKey]: _, ...rest } = latest.current.columns
      void update({
        columns: names === null ? rest : { ...rest, [kindKey]: names },
      })
    },
    // Saves window position and size and the open tabs. The return value is the completion of the
    // save.
    setSession: (session: Pick<Settings, "window" | "tabs" | "activeTab">) =>
      update(session),
    change,
    reset,
    retry,
  }
}
