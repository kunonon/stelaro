import { getVersion } from "@tauri-apps/api/app"
import { Channel, invoke } from "@tauri-apps/api/core"
import { listen } from "@tauri-apps/api/event"
import { getCurrentWebview } from "@tauri-apps/api/webview"
import { getCurrentWindow } from "@tauri-apps/api/window"
import { readText, writeText } from "@tauri-apps/plugin-clipboard-manager"
import { open } from "@tauri-apps/plugin-dialog"
import {
  openUrl as openInBrowser,
  revealItemInDir,
} from "@tauri-apps/plugin-opener"
import { releaseOrder } from "@/adapter/out/version"
import type { AppReport } from "@/domain/app-report"
import type { DataFile } from "@/domain/data-file"
import type { LaunchRequest } from "@/domain/launch"
import type { ColorScheme, SavedWindow } from "@/domain/settings"
import type { TerminalApp } from "@/domain/terminal-app"
import type { LatestRelease, StartupCheck } from "@/domain/update"
import type { DesktopApi, DesktopOs, MenuCommand } from "@/port/desktop-api"

// The implementation of DesktopApi that calls OS dialogs, browser, file manager, window and menu.
// Created in the composition root (main.tsx) and passed to App.
export class TauriDesktopApi implements DesktopApi {
  async pickKubeconfigFile(): Promise<string | null> {
    return open({
      title: "Choose a kubeconfig file",
      multiple: false,
      directory: false,
    })
  }

  async pickKubeconfigFolder(): Promise<string | null> {
    return open({
      title: "Choose a folder of kubeconfig files",
      multiple: false,
      directory: true,
    })
  }

  pickUploadFiles(): Promise<string[] | null> {
    return open({ multiple: true, directory: false })
  }

  readDataFiles(paths: readonly string[]): Promise<DataFile[]> {
    return invoke<DataFile[]>("read_data_files", { paths })
  }

  pickUploadFolder(): Promise<string | null> {
    return open({
      title: "Choose a folder to upload",
      multiple: false,
      directory: true,
    })
  }

  pickDownloadFolder(): Promise<string | null> {
    return open({
      title: "Choose a folder to save to",
      multiple: false,
      directory: true,
    })
  }

  openUrl(url: string): Promise<void> {
    return openInBrowser(url)
  }

  revealPath(path: string): Promise<void> {
    return revealItemInDir(path)
  }

  setWindowTheme(colorScheme: ColorScheme | null): Promise<void> {
    return getCurrentWindow().setTheme(colorScheme)
  }

  setZoom(percent: number): Promise<void> {
    return getCurrentWebview().setZoom(percent / 100)
  }

  // Showing is done in one place on the Rust side (show_main_window in lib.rs), and the screen is
  // not granted permission to show the window.
  showWindow(): Promise<void> {
    return invoke<void>("show_window")
  }

  // The Rust side (restore_window in lib.rs) applies the window position and size fitted to the
  // monitor work area.
  // The screen is not granted permission to move the window.
  restoreWindow(placement: SavedWindow | null): Promise<void> {
    return invoke<void>("restore_window", { placement })
  }

  async watchWindowPlacement(
    onChange: (placement: SavedWindow) => void,
  ): Promise<() => void> {
    const channel = new Channel<SavedWindow>()
    channel.onmessage = onChange
    const watchId = await invoke<number>("watch_window_placement", {
      onChange: channel,
    })
    return () => {
      void invoke<void>("unwatch_window_placement", { watchId })
    }
  }

  // The Rust side (on_menu_event in lib.rs) sends the menu item ID as is.
  watchMenuCommands(
    onCommand: (command: MenuCommand) => void,
  ): Promise<() => void> {
    return listen<MenuCommand>("menu-command", (event) =>
      onCommand(event.payload),
    )
  }

  os(): Promise<DesktopOs> {
    return invoke<DesktopOs>("desktop_os")
  }

  canHideConsoleWindows(): Promise<boolean> {
    return invoke<boolean>("can_hide_console_windows")
  }

  // The Rust side (set_hide_console_windows in lib.rs) rewrites the environment variable kube
  // reads.
  setHideConsoleWindows(hide: boolean): Promise<void> {
    return invoke<void>("set_hide_console_windows", { hide })
  }

  terminalApps(): Promise<TerminalApp[]> {
    return invoke<TerminalApp[]>("terminal_apps")
  }

  openInTerminal(
    connectionId: string,
    { app, namespace }: { app: string | null; namespace: string },
  ): Promise<void> {
    return invoke<void>("open_in_terminal", { connectionId, app, namespace })
  }

  canReadWsl(): Promise<boolean> {
    return invoke<boolean>("can_read_wsl")
  }

  listWslDistributions(): Promise<string[]> {
    return invoke<string[]>("list_wsl_distributions")
  }

  // The Rust side (launch.rs) only reports that something arrived and holds the contents until
  // collected. Collect once after subscribing too,
  // so that what arrived before the screen was ready is not lost.
  async watchLaunches(
    onLaunches: (launches: LaunchRequest[]) => void,
  ): Promise<() => void> {
    const take = async () => {
      const launches = await invoke<LaunchRequest[]>("take_launches")
      if (launches.length > 0) onLaunches(launches)
    }
    const unlisten = await listen("launch-requested", () => {
      void take().catch(() => {})
    })
    await take()
    return unlisten
  }

  appReport(): Promise<AppReport> {
    return invoke<AppReport>("app_report")
  }

  // CSP blocks external communication, so the Rust side (updates.rs) does the query.
  async latestRelease(): Promise<LatestRelease> {
    const current = await getVersion()
    const release = await invoke<Omit<LatestRelease, "order">>("latest_release")
    return { ...release, order: releaseOrder(release.tag, current) }
  }

  // A previous result may be received, so compare with the current version again every time to see
  // whether it is newer.
  async startupRelease(): Promise<StartupCheck> {
    const current = await getVersion()
    const check = await invoke<
      Omit<StartupCheck, "release"> & {
        release: Omit<LatestRelease, "order"> | null
      }
    >("startup_release")
    return {
      ...check,
      release: check.release && {
        ...check.release,
        order: releaseOrder(check.release.tag, current),
      },
    }
  }

  readClipboardText(): Promise<string> {
    return readText()
  }

  writeClipboardText(text: string): Promise<void> {
    return writeText(text)
  }

  notify(title: string, body: string): Promise<void> {
    return invoke("notify", { title, body })
  }

  // Receives requests stopped by the Rust side (QuitGate in lib.rs) via a Channel.
  // Acknowledges receipt first, so that the Rust side can use a request with no reply as a sign
  // that the screen is frozen.
  async watchQuitRequests(onRequest: () => void): Promise<() => void> {
    const channel = new Channel<null>()
    channel.onmessage = () => {
      void invoke<void>("acknowledge_quit_request").catch(() => {})
      onRequest()
    }
    const watchId = await invoke<number>("watch_quit_requests", {
      onEvent: channel,
    })
    return () => {
      void invoke<void>("unwatch_quit_requests", { watchId })
    }
  }

  finishQuit(): Promise<void> {
    return invoke<void>("finish_quit")
  }
}
