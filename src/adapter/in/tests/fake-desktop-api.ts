// The fake port of OS features shared by App tests. Not named .test, so vitest does not read this
// itself as a test.
import type { AppReport } from "@/domain/app-report"
import type { LaunchRequest } from "@/domain/launch"
import type { ColorScheme, SavedWindow } from "@/domain/settings"
import type { LatestRelease, StartupCheck } from "@/domain/update"
import type { DesktopApi, DesktopOs, MenuCommand } from "@/port/desktop-api"

// A fake port that records calls; what dialogs choose is decided by the test.
// canHideConsoleWindows is whether console windows can be hidden (true by default only on Windows).
export function fakeDesktopApi({
  os = "macos",
  canHideConsoleWindows = os === "windows",
}: {
  os?: DesktopOs
  canHideConsoleWindows?: boolean
} = {}) {
  // Pretends an item was chosen in the app menu (Cmd+W on macOS and so on)
  const menu = { emit: (_command: MenuCommand) => {} }
  // Pretends a close request arrived from the window close button or Cmd+Q. finished is the number
  // of finishQuit calls.
  const quit = { request: () => {}, finished: 0 }
  const windowThemeCalls: (ColorScheme | null)[] = []
  // Number of showWindow calls
  const windowShown = { count: 0 }
  // What dialogs choose. folder is returned for both the upload folder and the download
  // destination.
  const picked = {
    files: null as string[] | null,
    folder: null as string | null,
  }
  // URLs opened in the browser and paths revealed in the file manager
  const opened: string[] = []
  const revealed: string[] = []
  // Clipboard content. Writes rewrite this.
  const clipboard = { text: "" }
  // [title, body] sent to OS notifications
  const notified: [string, string][] = []
  // Values sent to setHideConsoleWindows
  const consoleWindowCalls: boolean[] = []
  // Values passed to restoreWindow
  const restoredWindows: (SavedWindow | null)[] = []
  // Pretends the window was moved
  const windowPlacement = { emit: (_placement: SavedWindow) => {} }
  // What openInTerminal was asked for. Replacing wait lets the opening be delayed or fail.
  const terminals: {
    connectionId: string
    app: string | null
    namespace: string
  }[] = []
  const terminalOpening = { wait: async () => {} }
  // Launch from a terminal. waiting is what arrived before the UI subscribed.
  const launches = {
    waiting: [] as LaunchRequest[],
    emit: (_launches: LaunchRequest[]) => {},
  }
  // Zooms applied to the screen
  const zooms: number[] = []
  // Responses for reading the version and checking for updates. Replace to delay or fail.
  const about = {
    report: async (): Promise<AppReport> => ({
      version: "0.6.0",
      os: "Test OS 1.0 (x86_64)",
      webview: "TestKit 2.0",
      crash: { state: "none" },
    }),
    release: async (): Promise<LatestRelease> => {
      throw new Error("A test must not check for updates by itself")
    },
    startup: async (): Promise<StartupCheck> => {
      throw new Error("A test must not check for updates by itself")
    },
  }
  const desktop: DesktopApi = {
    restoreWindow: async (placement) => {
      restoredWindows.push(placement)
    },
    watchWindowPlacement: async (onChange) => {
      windowPlacement.emit = onChange
      return () => {}
    },
    pickKubeconfigFile: async () => null,
    pickKubeconfigFolder: async () => null,
    pickUploadFiles: async () => picked.files,
    readDataFiles: async () => [],
    pickUploadFolder: async () => picked.folder,
    pickDownloadFolder: async () => picked.folder,
    openUrl: async (url) => {
      opened.push(url)
    },
    revealPath: async (path) => {
      revealed.push(path)
    },
    setWindowTheme: async (colorScheme) => {
      windowThemeCalls.push(colorScheme)
    },
    showWindow: async () => {
      windowShown.count += 1
    },
    watchMenuCommands: async (onCommand) => {
      menu.emit = onCommand
      return () => {}
    },
    os: async () => os,
    canHideConsoleWindows: async () => canHideConsoleWindows,
    setHideConsoleWindows: async (hide) => {
      consoleWindowCalls.push(hide)
    },
    terminalApps: async () => [
      { id: "Terminal", name: "Terminal", installed: true },
      { id: "iTerm", name: "iTerm2", installed: false },
    ],
    openInTerminal: async (connectionId, options) => {
      terminals.push({ connectionId, ...options })
      await terminalOpening.wait()
    },
    canReadWsl: async () => os === "windows",
    listWslDistributions: async () => ["Ubuntu", "Debian"],
    watchLaunches: async (onLaunches) => {
      launches.emit = onLaunches
      if (launches.waiting.length > 0) onLaunches(launches.waiting.splice(0))
      return () => {}
    },
    setZoom: async (percent) => {
      zooms.push(percent)
    },
    appReport: () => about.report(),
    latestRelease: () => about.release(),
    startupRelease: () => about.startup(),
    readClipboardText: async () => clipboard.text,
    writeClipboardText: async (text) => {
      clipboard.text = text
    },
    notify: async (title, body) => {
      notified.push([title, body])
    },
    watchQuitRequests: async (onRequest) => {
      quit.request = onRequest
      return () => {}
    },
    finishQuit: async () => {
      quit.finished += 1
    },
  }
  return {
    desktop,
    menu,
    quit,
    windowThemeCalls,
    windowShown,
    picked,
    opened,
    revealed,
    clipboard,
    notified,
    consoleWindowCalls,
    restoredWindows,
    windowPlacement,
    terminals,
    terminalOpening,
    launches,
    zooms,
    about,
  }
}
