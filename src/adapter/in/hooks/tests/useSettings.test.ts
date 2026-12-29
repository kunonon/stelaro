import { act, cleanup, renderHook, waitFor } from "@testing-library/react"
import { afterEach, expect, it } from "vitest"
import { useSettings } from "@/adapter/in/hooks/useSettings"
import { withCluster } from "@/domain/saved-cluster"
import { DEFAULT_SETTINGS, type Settings } from "@/domain/settings"
import {
  SettingsFileError,
  SettingsRejectedError,
  type SettingsStore,
} from "@/port/settings-store"

afterEach(cleanup)

const BACKUP = "/config/settings.json.unreadable-20261212T010203Z"

// Fake port that records save and rewrite contents in order. The caller decides the result of load.
function fakeStore(load: () => Promise<Settings>) {
  const saved: Settings[] = []
  const resets: Settings[] = []
  const store: SettingsStore = {
    load,
    save: async (settings) => {
      saved.push(settings)
    },
    reset: async (settings) => {
      resets.push(settings)
      return BACKUP
    },
    filePath: async () => "/config/settings.json",
  }
  return { store, saved, resets }
}

// Fake port that records the paths of opened folders.
function fakeDesktop() {
  const revealed: string[] = []
  const desktop = {
    revealPath: async (path: string) => {
      revealed.push(path)
    },
  }
  return { desktop, revealed }
}
const { desktop } = fakeDesktop()

const isDark = () => document.documentElement.classList.contains("dark")

it("uses the loaded settings and reflects the color scheme on html", async () => {
  const { store, saved } = fakeStore(async () => ({
    ...DEFAULT_SETTINGS,
    theme: "light",
    rowDensity: "compact",
    hideConsoleWindows: false,
    columns: {},
  }))
  const { result } = renderHook(() => useSettings(store, desktop))

  // The default System until loaded. In jsdom, which has no means of knowing the OS color scheme,
  // it is regarded as dark.
  expect(result.current.settings).toEqual(DEFAULT_SETTINGS)
  expect(isDark()).toBe(true)

  await waitFor(() => expect(result.current.settings.theme).toBe("light"))
  expect(result.current.settings.rowDensity).toBe("compact")
  expect(isDark()).toBe(false)
  // Loading alone does not write.
  expect(saved).toEqual([])
})

it("saves changed settings in the order changed, with a later save never overtaking a slow earlier one", async () => {
  const saved: Settings[] = []
  let release: () => void = () => {}
  const firstSave = new Promise<void>((resolve) => (release = resolve))
  let calls = 0
  const store: SettingsStore = {
    ...fakeStore(async () => DEFAULT_SETTINGS).store,
    save: async (settings) => {
      // Only the first save does not finish until release is called.
      if (calls++ === 0) await firstSave
      saved.push(settings)
    },
  }
  const { result } = renderHook(() => useSettings(store, desktop))
  await act(async () => {})

  act(() => result.current.setTheme("light"))
  act(() => result.current.setRowDensity("compact"))
  await act(async () => {})
  // The second save is waiting for the first to finish.
  expect(saved).toEqual([])

  await act(async () => release())
  await waitFor(() =>
    expect(saved).toEqual([
      {
        ...DEFAULT_SETTINGS,
        theme: "light",
        rowDensity: "standard",
        hideConsoleWindows: false,
        columns: {},
      },
      {
        ...DEFAULT_SETTINGS,
        theme: "light",
        rowDensity: "compact",
        hideConsoleWindows: false,
        columns: {},
      },
    ]),
  )
  expect(isDark()).toBe(false)
})

it("does not save changes made before loading finishes (the unread file is not overwritten with defaults)", async () => {
  let finish: (settings: Settings) => void = () => {}
  const { store, saved } = fakeStore(
    () => new Promise<Settings>((resolve) => (finish = resolve)),
  )
  const { result } = renderHook(() => useSettings(store, desktop))

  act(() => result.current.setRowDensity("compact"))
  await act(async () =>
    finish({
      ...DEFAULT_SETTINGS,
      theme: "light",
      rowDensity: "comfortable",
      hideConsoleWindows: false,
      columns: {},
    }),
  )

  expect(saved).toEqual([])
  // The file's contents win.
  expect(result.current.settings).toEqual({
    ...DEFAULT_SETTINGS,
    theme: "light",
    rowDensity: "comfortable",
    hideConsoleWindows: false,
    columns: {},
  })
})

it("does not overwrite an unreadable file, backing it up and rewriting with defaults only when reset is chosen", async () => {
  const { store, saved, resets } = fakeStore(async () => {
    throw new SettingsFileError({ reason: "invalid-json" })
  })
  const { result } = renderHook(() => useSettings(store, desktop))
  await waitFor(() =>
    expect(result.current.loadError).toBe(
      "The settings file is not valid JSON",
    ),
  )

  // Reflected on screen, but not saved.
  act(() => result.current.setTheme("light"))
  expect(result.current.settings.theme).toBe("light")
  await act(async () => {})
  expect(saved).toEqual([])

  expect(result.current.settled).toBe(true)
  await act(() => result.current.reset())
  expect(resets).toEqual([DEFAULT_SETTINGS])
  expect(saved).toEqual([])
  expect(result.current.loadError).toBe("")
  expect(result.current.settings).toEqual(DEFAULT_SETTINGS)
  expect(result.current.backupPath).toBe(BACKUP)

  // After rewriting, saves as usual.
  act(() => result.current.setTheme("light"))
  await waitFor(() => expect(saved).toHaveLength(1))
  // The backup notice remains until closed.
  expect(result.current.backupPath).toBe(BACKUP)
  act(() => result.current.dismissBackup())
  expect(result.current.backupPath).toBeUndefined()
})

it("finishes rewriting with a null backup location when the file vanished before reset and nothing was backed up", async () => {
  const { store, saved } = fakeStore(async () => {
    throw new SettingsFileError({ reason: "invalid-json" })
  })
  store.reset = async () => null
  const { result } = renderHook(() => useSettings(store, desktop))
  await waitFor(() => expect(result.current.loadError).not.toBe(""))
  expect(result.current.backupPath).toBeUndefined()

  await act(() => result.current.reset())

  // Does not dead-end; moves to the readable state. Reports that there was no backup.
  expect(result.current.loadError).toBe("")
  expect(result.current.saveError).toBe("")
  expect(result.current.loaded).toBe(true)
  expect(result.current.backupPath).toBeNull()
  act(() => result.current.setTheme("light"))
  await waitFor(() => expect(saved).toHaveLength(1))
  act(() => result.current.dismissBackup())
  expect(result.current.backupPath).toBeUndefined()
})

it("does not overwrite a file written by a newer version than this app either", async () => {
  const { store, saved } = fakeStore(async () => {
    throw new SettingsFileError({ reason: "newer-version", version: "9.0.0" })
  })
  const { result } = renderHook(() => useSettings(store, desktop))
  await waitFor(() =>
    expect(result.current.loadError).toBe(
      "Settings file version 9.0.0 is newer than this app",
    ),
  )

  act(() => result.current.setRowDensity("compact"))
  await act(async () => {})

  expect(saved).toEqual([])
})

it("shows the reason when a save fails, and continues with the next save", async () => {
  const saved: Settings[] = []
  let fail = true
  const store: SettingsStore = {
    ...fakeStore(async () => DEFAULT_SETTINGS).store,
    save: async (settings) => {
      if (fail) throw "disk full"
      saved.push(settings)
    },
  }
  const { result } = renderHook(() => useSettings(store, desktop))
  await act(async () => {})

  act(() => result.current.setTheme("light"))
  await waitFor(() => expect(result.current.saveError).toBe("disk full"))

  fail = false
  act(() => result.current.setRowDensity("compact"))
  await waitFor(() => expect(result.current.saveError).toBe(""))
  expect(saved).toEqual([
    {
      ...DEFAULT_SETTINGS,
      theme: "light",
      rowDensity: "compact",
      hideConsoleWindows: false,
      columns: {},
    },
  ])
})

it("saves toggling whether to hide the console window as a setting", async () => {
  const { store, saved } = fakeStore(async () => DEFAULT_SETTINGS)
  const { result } = renderHook(() => useSettings(store, desktop))
  await waitFor(() => expect(result.current.settled).toBe(true))
  expect(result.current.settings.hideConsoleWindows).toBe(false)

  act(() => result.current.setHideConsoleWindows(true))

  expect(result.current.settings.hideConsoleWindows).toBe(true)
  await waitFor(() =>
    expect(saved).toEqual([{ ...DEFAULT_SETTINGS, hideConsoleWindows: true }]),
  )
})

it("shows the reason and stays unreadable if the reset backup or write fails", async () => {
  const resets: Settings[] = []
  const store: SettingsStore = {
    ...fakeStore(async () => {
      throw new SettingsFileError({ reason: "invalid-json" })
    }).store,
    reset: async (settings) => {
      resets.push(settings)
      throw "failed to back up /config/settings.json: disk full"
    },
  }
  const { result } = renderHook(() => useSettings(store, desktop))
  await waitFor(() => expect(result.current.loadError).not.toBe(""))

  await act(() => result.current.reset())

  // It tried to write, but failed, so nothing remains.
  expect(resets).toEqual([DEFAULT_SETTINGS])
  expect(result.current.saveError).toBe(
    "failed to back up /config/settings.json: disk full",
  )
  expect(result.current.loadError).toBe("The settings file is not valid JSON")
  expect(result.current.backupPath).toBeUndefined()
})

it("calling reset again while rewriting does not write twice and reports the first backup location", async () => {
  let finish: (path: string) => void = () => {}
  const resets: Settings[] = []
  const store: SettingsStore = {
    ...fakeStore(async () => {
      throw new SettingsFileError({ reason: "invalid-json" })
    }).store,
    reset: (settings) => {
      resets.push(settings)
      return new Promise<string>((resolve) => (finish = resolve))
    },
  }
  const { result } = renderHook(() => useSettings(store, desktop))
  await waitFor(() => expect(result.current.loadError).not.toBe(""))

  let first: Promise<void> = Promise.resolve()
  let second: Promise<void> = Promise.resolve()
  act(() => {
    first = result.current.reset()
    second = result.current.reset()
  })
  await act(async () => {})
  await act(async () => {
    finish(BACKUP)
    await Promise.all([first, second])
  })

  expect(resets).toEqual([DEFAULT_SETTINGS])
  expect(result.current.backupPath).toBe(BACKUP)
})

it("reset writes nothing except when the file could not be read", async () => {
  let finish: (settings: Settings) => void = () => {}
  const { store, saved, resets } = fakeStore(
    () => new Promise<Settings>((resolve) => (finish = resolve)),
  )
  const { result } = renderHook(() => useSettings(store, desktop))

  // Loading.
  await act(() => result.current.reset())
  expect(resets).toEqual([])

  // After being read.
  await act(async () => finish({ ...DEFAULT_SETTINGS, theme: "light" }))
  await act(() => result.current.reset())
  expect(resets).toEqual([])
  expect(saved).toEqual([])
  expect(result.current.settings.theme).toBe("light")
})

it("calling reset writes nothing when reading itself failed", async () => {
  const { store, saved, resets } = fakeStore(async () => {
    throw "failed to read /config/settings.json: busy"
  })
  const { result } = renderHook(() => useSettings(store, desktop))
  await waitFor(() => expect(result.current.unreadable).toBe(true))

  await act(() => result.current.reset())

  expect(resets).toEqual([])
  expect(saved).toEqual([])
  expect(result.current.loadError).not.toBe("")
})

it("when the contents are rejected, holds the file location and offers a rewrite rather than a re-read", async () => {
  const { store } = fakeStore(async () => {
    throw new SettingsFileError({ reason: "invalid-json" })
  })
  const { result } = renderHook(() => useSettings(store, desktop))
  await waitFor(() =>
    expect(result.current.filePath).toBe("/config/settings.json"),
  )

  expect(result.current.unreadable).toBe(false)
})

it("failing to ask for the settings file location only leaves it empty and does not change load failure handling", async () => {
  const store: SettingsStore = {
    ...fakeStore(async () => {
      throw new SettingsFileError({ reason: "invalid-json" })
    }).store,
    filePath: async () => {
      throw "no config directory"
    },
  }
  const { result } = renderHook(() => useSettings(store, desktop))
  await waitFor(() => expect(result.current.loadError).not.toBe(""))
  await act(async () => {})

  expect(result.current.filePath).toBe("")
  expect(result.current.loadError).toBe("The settings file is not valid JSON")
  expect(result.current.unreadable).toBe(false)
})

it("Show in folder opens the passed location, and holds a reason if it cannot", async () => {
  const { store } = fakeStore(async () => {
    throw new SettingsFileError({ reason: "invalid-json" })
  })
  const opened = fakeDesktop()
  const { result } = renderHook(() => useSettings(store, opened.desktop))
  await waitFor(() =>
    expect(result.current.filePath).toBe("/config/settings.json"),
  )

  act(() => result.current.showInFolder(result.current.filePath))
  await act(async () => {})
  expect(opened.revealed).toEqual(["/config/settings.json"])
  expect(result.current.revealError).toBe("")

  opened.desktop.revealPath = async () => {
    throw "no file manager"
  }
  act(() => result.current.showInFolder(result.current.filePath))
  await waitFor(() =>
    expect(result.current.revealError).toBe("no file manager"),
  )
})

it("returns in settled whether loading is decided, true on both success and failure", async () => {
  let finish: (settings: Settings) => void = () => {}
  const loading = fakeStore(
    () => new Promise<Settings>((resolve) => (finish = resolve)),
  )
  const ok = renderHook(() => useSettings(loading.store, desktop))
  expect(ok.result.current.settled).toBe(false)
  await act(async () => finish(DEFAULT_SETTINGS))
  expect(ok.result.current.settled).toBe(true)

  const failing = fakeStore(async () => {
    throw "failed to read /config/settings.json: busy"
  })
  const failed = renderHook(() => useSettings(failing.store, desktop))
  await waitFor(() => expect(failed.result.current.settled).toBe(true))
})

it("can re-read without rewriting when reading itself failed, and uses the settings once read", async () => {
  let calls = 0
  const { store, saved } = fakeStore(async () => {
    if (calls++ === 0) throw "failed to read /config/settings.json: busy"
    return { ...DEFAULT_SETTINGS, theme: "light", hideConsoleWindows: true }
  })
  const { result } = renderHook(() => useSettings(store, desktop))
  await waitFor(() => expect(result.current.unreadable).toBe(true))
  expect(result.current.loadError).toBe(
    "failed to read /config/settings.json: busy",
  )
  // Even when reading itself fails, asks for and holds the location (the bar's sentence includes
  // the location in Rust's message).
  await waitFor(() =>
    expect(result.current.filePath).toBe("/config/settings.json"),
  )

  await act(async () => result.current.retry())

  await waitFor(() => expect(result.current.settings.theme).toBe("light"))
  expect(result.current.loadError).toBe("")
  expect(result.current.unreadable).toBe(false)
  expect(result.current.settings.hideConsoleWindows).toBe(true)
  expect(saved).toEqual([])
})

it("stays failed when a re-read fails again", async () => {
  let calls = 0
  const { store } = fakeStore(async () => {
    calls++
    throw "failed to read /config/settings.json: busy"
  })
  const { result } = renderHook(() => useSettings(store, desktop))
  await waitFor(() => expect(result.current.unreadable).toBe(true))

  await act(async () => result.current.retry())

  // Re-read and failed again.
  await waitFor(() => expect(calls).toBe(2))
  await waitFor(() => expect(result.current.loadError).not.toBe(""))
  expect(result.current.unreadable).toBe(true)
})

it("calling an old render's setSession later does not revert color scheme or columns changed meanwhile", async () => {
  const { store, saved } = fakeStore(async () => DEFAULT_SETTINGS)
  const { result } = renderHook(() => useSettings(store, desktop))
  await act(async () => {})
  // The window and tab save timer holds the functions of the render at the time the timer was set.
  const stale = result.current

  act(() => result.current.setTheme("light"))
  act(() => result.current.setColumns("/v1/pods", ["Name"]))
  await act(() =>
    stale.setSession({
      window: { x: 0, y: 0, width: 1280, height: 800, maximized: false },
      tabs: [],
      activeTab: 0,
    }),
  )

  expect(saved[saved.length - 1]).toEqual({
    ...DEFAULT_SETTINGS,
    theme: "light",
    columns: { "/v1/pods": ["Name"] },
    window: { x: 0, y: 0, width: 1280, height: 800, maximized: false },
  })
  expect(result.current.settings.theme).toBe("light")
})

const seen = (namespace: string) => (latest: Settings) => ({
  clusters: withCluster(
    latest.clusters,
    { context: "dev", server: "https://dev" },
    (current) => ({
      ...current,
      namespaces: [
        namespace,
        ...current.namespaces.filter((name) => name !== namespace),
      ],
    }),
  ),
})

it("change saves on top of the latest values, keeping earlier changes even when called again before a render", async () => {
  const { store, saved } = fakeStore(async () => DEFAULT_SETTINGS)
  const { result } = renderHook(() => useSettings(store, desktop))
  await act(async () => {})

  await act(async () => {
    const { change } = result.current
    void change(seen("a"))
    void change(seen("b"))
    await change(() => ({ zoom: 120 }))
  })
  const last = saved[saved.length - 1]
  expect(last.clusters[0].namespaces).toEqual(["b", "a"])
  expect(last.zoom).toBe(120)
  expect(result.current.settings).toEqual(last)
})

it("change does not save an unchanged value, nor a rebuilt list with the same contents", async () => {
  const { store, saved } = fakeStore(async () => DEFAULT_SETTINGS)
  const { result } = renderHook(() => useSettings(store, desktop))
  await act(async () => {})

  await act(() => result.current.change(seen("a")))
  await act(() => result.current.change(seen("a")))
  await act(() => result.current.change(({ zoom }) => ({ zoom })))
  // The same for values that return to the original when tidied.
  await act(() =>
    result.current.change(({ clusters }) => ({
      clusters: [...clusters, ...clusters],
    })),
  )
  expect(saved).toHaveLength(1)
})

it("change does not save while loading or while unreadable", async () => {
  let finish: (settings: Settings) => void = () => {}
  const loading = fakeStore(
    () => new Promise<Settings>((resolve) => (finish = resolve)),
  )
  const first = renderHook(() => useSettings(loading.store, desktop))
  await act(() => first.result.current.change(() => ({ zoom: 120 })))
  await act(async () => finish(DEFAULT_SETTINGS))
  expect(loading.saved).toEqual([])
  expect(first.result.current.settings.zoom).toBe(100)

  const failed = fakeStore(async () => {
    throw new SettingsFileError({ reason: "invalid-json" })
  })
  const second = renderHook(() => useSettings(failed.store, desktop))
  await waitFor(() => expect(second.result.current.loadError).not.toBe(""))
  await act(() => second.result.current.change(() => ({ zoom: 120 })))
  expect(failed.saved).toEqual([])
  expect(second.result.current.settings.zoom).toBe(120)
})

it("removes duplicates and over-limit entries from both the UI's and the file's values before saving", async () => {
  const { store, saved } = fakeStore(async () => DEFAULT_SETTINGS)
  const { result } = renderHook(() => useSettings(store, desktop))
  await act(async () => {})

  await act(() =>
    result.current.change(() => ({ pinnedKinds: ["/pods", "/pods"] })),
  )
  expect(saved.map((settings) => settings.pinnedKinds)).toEqual([["/pods"]])
  expect(result.current.settings.pinnedKinds).toEqual(["/pods"])
})

// Fake port that rejects an empty image name in validation. If not rejected, it writes, or fails at
// writing itself.
function checkingStore() {
  const saved: Settings[] = []
  const disk = { full: false }
  const store: SettingsStore = {
    ...fakeStore(async () => DEFAULT_SETTINGS).store,
    save: async (settings) => {
      if (settings.debugImages.includes("")) {
        throw new SettingsRejectedError("expected an image name")
      }
      if (disk.full) throw new Error("disk full")
      saved.push(settings)
    },
  }
  return { store, saved, disk }
}
const addImage = (image: string) => (latest: Settings) => ({
  debugImages: [...latest.debugImages, image],
})
const SESSION = { window: null, tabs: [], activeTab: 0 }

it("reverts a change rejected by validation with a reason, and a later save of another item succeeds", async () => {
  const { store, saved } = checkingStore()
  const { result } = renderHook(() => useSettings(store, desktop))
  await act(async () => {})
  await act(() => result.current.change(addImage("busybox")))

  await act(() => result.current.change(addImage("")))
  expect(result.current.settings.debugImages).toEqual(["busybox"])
  expect(result.current.saveError).toBe("expected an image name")

  // Window and tab saves continue without the user asking, so they do not clear the reason.
  await act(() => result.current.setSession(SESSION))
  expect(saved).toHaveLength(2)
  expect(result.current.saveError).toBe("expected an image name")

  await act(async () => result.current.setTheme("light"))
  expect(result.current.saveError).toBe("")
  expect(saved[2]).toEqual({
    ...DEFAULT_SETTINGS,
    theme: "light",
    debugImages: ["busybox"],
  })
  expect(result.current.settings).toEqual(saved[2])
})

it("a change requested while a rejected one awaits saving is saved without it, and the reason remains", async () => {
  const { store, saved } = checkingStore()
  const { result } = renderHook(() => useSettings(store, desktop))
  await act(async () => {})

  await act(async () => {
    void result.current.change(addImage(""))
    // A change stacked on a rejected value is rejected together. It is not reverted to the rejected
    // value.
    void result.current.change(addImage("alpine"))
    result.current.setTheme("light")
  })
  const expected = { ...DEFAULT_SETTINGS, theme: "light" }
  expect(saved).toEqual([expected])
  expect(result.current.settings).toEqual(expected)
  expect(result.current.saveError).toBe("expected an image name")
})

it("a change whose write failed is not reverted by a later rejection and is written with the next save", async () => {
  const { store, saved, disk } = checkingStore()
  const { result } = renderHook(() => useSettings(store, desktop))
  await act(async () => {})

  disk.full = true
  await act(async () => result.current.setTheme("light"))
  expect(result.current.saveError).toBe("disk full")
  await act(() => result.current.change(addImage("")))
  expect(result.current.settings.theme).toBe("light")

  disk.full = false
  await act(async () => result.current.setRowDensity("compact"))
  expect(result.current.saveError).toBe("")
  expect(saved).toEqual([
    { ...DEFAULT_SETTINGS, theme: "light", rowDensity: "compact" },
  ])
})
