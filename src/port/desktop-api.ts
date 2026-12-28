import type { AppReport } from "@/domain/app-report"
import type { DataFile } from "@/domain/data-file"
import type { LaunchRequest } from "@/domain/launch"
import type { ColorScheme, SavedWindow } from "@/domain/settings"
import type { TerminalApp } from "@/domain/terminal-app"
import type { LatestRelease, StartupCheck } from "@/domain/update"

// Tab and navigation operations arriving from the app menu (Cmd+W on macOS and so on).
export type TabCommand =
  | "newTab"
  | "closeTab"
  | "nextTab"
  | "previousTab"
  | "moveTabLeft"
  | "moveTabRight"
  | "back"
  | "forward"
  | "goTo"

// Operations whose keys the UI receives on every OS. On macOS they also arrive from the menu.
export type AppCommand = "zoomIn" | "zoomOut" | "zoomReset" | "shortcuts"

export type MenuCommand = TabCommand | AppCommand

// The OS the app runs on. Used to decide key bindings.
export type DesktopOs = "macos" | "linux" | "windows"

// The boundary for OS features (dialogs, browser, file manager, window, menu). Cluster queries and
// app state held by the backend (readonly, operation records and so on) live in ClusterApi. Add new
// OS integrations (clipboard and so on) here.
export interface DesktopApi {
  // Opens the OS file picker and returns the chosen file's path. null if nothing chosen.
  pickKubeconfigFile(): Promise<string | null>
  // Dialog to choose a folder containing kubeconfigs. null if canceled.
  pickKubeconfigFolder(): Promise<string | null>
  // Chooses files to send (multiple), a folder to send, or a download destination folder with OS
  // dialogs. null if nothing chosen.
  pickUploadFiles(): Promise<string[] | null>
  // Reads the chosen files and returns their contents. Up to 1 MiB each and in total; the excess is
  // not read. If one cannot be read, the others are returned. Only paths are kept in records
  // (Operation Log).
  readDataFiles(paths: readonly string[]): Promise<DataFile[]>
  pickUploadFolder(): Promise<string | null>
  pickDownloadFolder(): Promise<string | null>
  // Opens a URL in the default browser.
  openUrl(url: string): Promise<void>
  // Shows a file or folder selected in the OS file manager.
  revealPath(path: string): Promise<void>
  // Sets the color scheme of the window frame (title bar and so on). Passing null leaves it to the
  // OS.
  setWindowTheme(colorScheme: ColorScheme | null): Promise<void>
  // Changes the overall zoom (percent).
  setZoom(percent: number): Promise<void>
  // Shows the window created hidden and brings it to front. Calling after showing changes nothing.
  showWindow(): Promise<void>
  // Applies the saved position and size to the window. An off-screen position is discarded and
  // centered; larger than the work area is shrunk. null applies nothing. Does not show the window
  // (showWindow does).
  restoreWindow(placement: SavedWindow | null): Promise<void>
  // Passes the current value when the window is moved, resized or maximization toggled. Calling the
  // returned function stops it.
  watchWindowPlacement(
    onChange: (placement: SavedWindow) => void,
  ): Promise<() => void>
  // Subscribes to operations chosen in the app menu. Calling the returned function stops it. Only
  // macOS has a menu, so nothing arrives on other OSes.
  watchMenuCommands(
    onCommand: (command: MenuCommand) => void,
  ): Promise<() => void>
  // This OS. Used to decide key bindings (terminal copy and paste, tab keys).
  os(): Promise<DesktopOs>
  // Whether the console window when launching exec auth plugins can be hidden. true only on
  // Windows.
  canHideConsoleWindows(): Promise<boolean>
  // Changes whether the console window is hidden from the next plugin launch. Does nothing on OSes
  // that cannot hide it.
  setHideConsoleWindows(hide: boolean): Promise<void>
  // External terminal apps selectable on this OS, including ones not installed.
  terminalApps(): Promise<TerminalApp[]>
  // Opens an external terminal pointed at the same target as the connection. If app is null, the OS
  // default. If kubeconfig changed to point elsewhere since connecting, or its auth command, proxy
  // or TLS settings changed, fails without opening.
  openInTerminal(
    connectionId: string,
    options: { app: string | null; namespace: string },
  ): Promise<void>
  // Whether kubeconfig inside WSL can be read. true only on Windows.
  canReadWsl(): Promise<boolean>
  // Names of WSL distributions. Does not start stopped ones.
  listWslDistributions(): Promise<string[]>
  // Receives connections passed by launches from a terminal (stelaro --context …). Also passes
  // those that arrived before subscribing. Calling the returned function stops it.
  watchLaunches(
    onLaunches: (launches: LaunchRequest[]) => void,
  ): Promise<() => void>
  // App, OS and WebView versions, and the date of the last recorded crash.
  appReport(): Promise<AppReport>
  // Asks the outside (GitHub) once for the latest published version. Called only when the user
  // presses.
  latestRelease(): Promise<LatestRelease>
  // Performs the same query at startup. Called only at startup for those who turned it on in
  // settings. If less than 24 hours since the last check, returns the previous result without
  // sending.
  startupRelease(): Promise<StartupCheck>
  // Reads and writes text on the OS clipboard. Does not rely on the webview's navigator.clipboard.
  readClipboardText(): Promise<string>
  writeClipboardText(text: string): Promise<void>
  // Requests one OS notification. Whether the OS showed it is unknown (not permitted, focus mode).
  // Notifications remain outside the screen, so pass only resource names and fixed words, not API
  // server reason text, logs or terminal output.
  notify(title: string, body: string): Promise<void>
  // Subscribes to requests to close the window and to quit the app (Cmd+Q on macOS). The backend
  // holds back arriving requests. The port implementation immediately acknowledges each one to the
  // backend (if 5 seconds pass without an acknowledgment and another request comes, the backend
  // quits without asking). If closing is fine, call finishQuit. Otherwise do nothing. Calling the
  // returned function stops it.
  watchQuitRequests(onRequest: () => void): Promise<() => void>
  // Quits the app without asking. The backend does the cleanup (closing terminals, stopping
  // transfers).
  finishQuit(): Promise<void>
}
