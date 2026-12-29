import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useReducer,
  useRef,
  useState,
} from "react"
import { isAppCommand } from "@/adapter/in/hooks/useAppKeys"
import { keyPlaceOf } from "@/adapter/in/ui/shortcut"
import type { ClientCertificate } from "@/domain/certificate"
import type { ClusterConnection, CredentialProblem } from "@/domain/cluster"
import {
  appendOutput,
  type CommandOutput,
  type ConnectFailure,
  connectFailureOf,
  NO_OUTPUT,
} from "@/domain/connect-failure"
import { errorMessage } from "@/domain/error-text"
import { KEYS, type KeyId, type KeyStroke, matchesKey } from "@/domain/keys"
import type { LaunchRequest } from "@/domain/launch"
import type { SavedCluster } from "@/domain/saved-cluster"
import {
  type ConnectionTarget,
  initialTabs,
  type SavedTab,
  type TabView,
  tabsReducer,
} from "@/domain/tabs"
import type { ClusterApi } from "@/port/cluster-api"
import type {
  AppCommand,
  DesktopApi,
  DesktopOs,
  TabCommand,
} from "@/port/desktop-api"

// Connection whose disconnect could not be requested. The connection and port forwards may remain
// on the Rust side.
export interface DisconnectError {
  context: string
  reason: string
}

// UI-side inquiry point for asking before closing a tab.
interface CloseGuard {
  // Whether closing that tab would lose something (unsaved edits, terminals, transfers).
  hasLoss: (id: string) => boolean
  // Asks whether that tab may be closed.
  ask: (id: string) => void
}

// Reconnect state per connection.
export interface ReconnectState {
  // Waiting for a reconnect.
  pending: boolean
  // Reason of the last failed reconnect. Cleared by the next request or Dismiss.
  error: ConnectFailure | null
  // Text the auth command wrote to standard error while reconnecting.
  output: CommandOutput
  // Number of successful reconnects. Used in the tab as the signal to re-read things in a failed
  // state.
  count: number
  // Expiry of the client certificate read by the last successful reconnect. Absent if not
  // reconnected yet.
  certificate?: ClientCertificate | null
}

const NO_RECONNECT: ReconnectState = {
  pending: false,
  error: null,
  output: NO_OUTPUT,
  count: 0,
}

// Holds the tab order and the selected tab. Closing a connected tab also disconnects it. Also
// subscribes to whether the connection's credentials are unusable (401, auth command failure) and
// holds reconnect state.
export function useTabs(
  api: Pick<ClusterApi, "disconnect" | "reconnect" | "watchUnauthorized">,
  guard: CloseGuard,
) {
  const [state, dispatch] = useReducer(tabsReducer, undefined, initialTabs)
  const [disconnectErrors, setDisconnectErrors] = useState<DisconnectError[]>(
    [],
  )
  // IDs of connections with unusable credentials, and their reasons. The owner of the values is the
  // port implementation side (Rust); here the list received by subscription is only made into
  // values for rendering.
  const [credentialProblems, setCredentialProblems] = useState<
    ReadonlyMap<string, CredentialProblem>
  >(new Map())
  // Reason the subscription to unusable credentials could not start. While it cannot start, no
  // marker appears on tabs even when refused.
  const [unauthorizedWatchError, setUnauthorizedWatchError] = useState("")
  // Reconnect state per connection ID.
  const [reconnects, setReconnects] = useState<Record<string, ReconnectState>>(
    {},
  )
  // Cancels the running reconnect per connection ID. Also used to discard results of canceled
  // attempts and of attempts of closed tabs.
  const attempts = useRef(new Map<string, AbortController>())

  useEffect(() => {
    // Lists arriving after stopping (such as StrictMode re-creation) are discarded.
    let stopped = false
    const stop = api.watchUnauthorized((problems) => {
      if (!stopped)
        setCredentialProblems(
          new Map(problems.map((problem) => [problem.connectionId, problem])),
        )
    })
    // Even without the subscription, the Reconnect button is on the connection row, so reconnecting
    // is possible. But if the user does not know the marker will not appear, they would mistake no
    // marker for passing authentication, so returns the reason and shows it on screen.
    stop.catch((cause) => {
      if (!stopped) setUnauthorizedWatchError(errorMessage(cause))
    })
    return () => {
      stopped = true
      // The reason belongs to this subscription. Cleared when resubscribing, and shown again by the
      // next subscription's result.
      setUnauthorizedWatchError("")
      stop.then((unwatch) => unwatch()).catch(() => {})
    }
  }, [api])

  const connectionOf = (id: string) =>
    state.tabs.find((tab) => tab.id === id)?.connection ?? null

  // Reconnects that tab's connection. On success advances the count, on failure keeps the reason.
  // If canceled or the tab is closed before the result arrives, discards the result.
  const reconnectTab = async (id: string) => {
    const connection = connectionOf(id)
    if (!connection) return
    const connectionId = connection.id
    const attempt = new AbortController()
    attempts.current.get(connectionId)?.abort()
    attempts.current.set(connectionId, attempt)
    const live = () => attempts.current.get(connectionId) === attempt
    const update = (change: (current: ReconnectState) => ReconnectState) =>
      setReconnects((current) => ({
        ...current,
        [connectionId]: change(current[connectionId] ?? NO_RECONNECT),
      }))
    update((current) => ({
      ...current,
      pending: true,
      error: null,
      output: NO_OUTPUT,
    }))
    try {
      const { certificate, version } = await api.reconnect(connectionId, {
        signal: attempt.signal,
        onOutput: (text) => {
          if (live())
            update((current) => ({
              ...current,
              output: appendOutput(current.output, text),
            }))
        },
      })
      if (!live()) return
      dispatch({ type: "reconnected", connectionId, version })
      update((current) => ({
        pending: false,
        error: null,
        output: NO_OUTPUT,
        count: current.count + 1,
        certificate,
      }))
    } catch (cause) {
      if (!live()) return
      update((current) => ({
        ...current,
        pending: false,
        error: connectFailureOf(cause),
        output: NO_OUTPUT,
      }))
    }
  }

  // Cancels the reconnect. Also ends the running auth command and continues with the previous
  // credentials.
  const cancelReconnect = (id: string) => {
    const connection = connectionOf(id)
    if (!connection) return
    const connectionId = connection.id
    attempts.current.get(connectionId)?.abort()
    attempts.current.delete(connectionId)
    setReconnects((current) => ({
      ...current,
      [connectionId]: {
        ...(current[connectionId] ?? NO_RECONNECT),
        pending: false,
        output: NO_OUTPUT,
      },
    }))
  }

  // Clears the failure reason, so that the bar does not remain for failures that cannot be retried
  // (the command or context changed).
  const dismissReconnectError = (id: string) => {
    const connection = connectionOf(id)
    if (!connection) return
    const connectionId = connection.id
    setReconnects((current) => ({
      ...current,
      [connectionId]: {
        ...(current[connectionId] ?? NO_RECONNECT),
        error: null,
      },
    }))
  }
  // Keeps the disconnect failure outside the closed tab (and the cluster picker). Not cleared
  // automatically.
  const reportDisconnectError = useCallback(
    (context: string, cause: unknown) =>
      setDisconnectErrors((current) => [
        ...current,
        { context, reason: errorMessage(cause) },
      ]),
    [],
  )

  // Closes without asking. Called only after the user has confirmed, or when nothing would be lost.
  const closeTab = (id: string) => {
    const connection = state.tabs.find((tab) => tab.id === id)?.connection
    if (connection) {
      // The tab is removed first, so takes context before closing, and reports failure with a bar.
      const { context } = connection
      api
        .disconnect(connection.id)
        .catch((cause) => reportDisconnectError(context, cause))
      // Discards the reconnect state and cancels the running attempt.
      attempts.current.get(connection.id)?.abort()
      attempts.current.delete(connection.id)
      setReconnects(({ [connection.id]: _, ...rest }) => rest)
    }
    dispatch({ type: "close", id })
  }

  // The tab's ×, middle click, Delete, Close Tab in the context menu and app menu, and Ctrl+Shift+W
  // on Linux and Windows go through this. Asks if something would be lost.
  const requestCloseTab = (id: string) =>
    guard.hasLoss(id) ? guard.ask(id) : closeTab(id)

  return {
    tabs: state.tabs,
    activeId: state.activeId,
    openTab: () => dispatch({ type: "open" }),
    openLaunch: (launch: LaunchRequest, atStart: boolean) =>
      dispatch({ type: "openLaunch", launch, atStart }),
    openSettings: () => dispatch({ type: "openSettings" }),
    selectTab: (id: string) => dispatch({ type: "select", id }),
    selectAdjacentTab: (step: 1 | -1) =>
      dispatch({ type: "selectAdjacent", step }),
    // Moves a tab to position to in the order (drag, context menu). Does not change the selection.
    moveTab: (id: string, to: number) => dispatch({ type: "move", id, to }),
    // Moves the selected tab to the neighbor (menu and keys). Does not move past the ends.
    moveActiveTab: (step: 1 | -1) => dispatch({ type: "moveAdjacent", step }),
    closeTab,
    requestCloseTab,
    connectTab: (
      id: string,
      connection: ClusterConnection,
      target: ConnectionTarget,
    ) => dispatch({ type: "connect", id, connection, target }),
    // Restores the tabs open at the previous launch. Applies only while still in the just-launched
    // state.
    restoreTabs: (tabs: SavedTab[], activeTab: number) =>
      dispatch({ type: "restore", tabs, activeTab }),
    // Removes the matching value from that tab's connection target to restore, so that a tab whose
    // auto-connect was canceled is not connected automatically from the next launch.
    forgetFingerprint: (id: string) =>
      dispatch({ type: "forgetFingerprint", id }),
    // Remembers the search and view seen in a tab. If search is null, the search text stays as
    // before.
    remember: (id: string, search: string | null, view: TabView) =>
      dispatch({ type: "remember", id, search, view }),
    // Changes values of the connection target of a pasted kubeconfig tab (called by
    // useSavedClusters).
    changePasted: (
      id: string,
      change: (current: SavedCluster) => SavedCluster,
    ) => dispatch({ type: "changePasted", id, change }),
    // Current state, for building the form to save.
    state,
    disconnectErrors,
    reportDisconnectError,
    dismissDisconnectErrors: () => setDisconnectErrors([]),
    // IDs of connections with unusable credentials, and their reasons.
    credentialProblems,
    unauthorizedWatchError,
    // Reconnect state of that connection.
    reconnectOf: (connectionId: string) =>
      reconnects[connectionId] ?? NO_RECONNECT,
    reconnectTab,
    cancelReconnect,
    dismissReconnectError,
  }
}

type TabOperations = Pick<
  ReturnType<typeof useTabs>,
  | "activeId"
  | "openTab"
  | "requestCloseTab"
  | "selectAdjacentTab"
  | "moveActiveTab"
> & {
  // In the selected tab, goes back (-1) or forward (1) through the places viewed.
  move: (by: 1 | -1) => void
  // Opens the box for typing where to go.
  goTo: () => void
  // Overall zoom and the list of keys.
  runApp: (command: AppCommand) => void
}

function runTabCommand(command: TabCommand, tabs: TabOperations) {
  switch (command) {
    case "newTab":
      return tabs.openTab()
    case "closeTab":
      return tabs.requestCloseTab(tabs.activeId)
    case "nextTab":
      return tabs.selectAdjacentTab(1)
    case "previousTab":
      return tabs.selectAdjacentTab(-1)
    case "moveTabLeft":
      return tabs.moveActiveTab(-1)
    case "moveTabRight":
      return tabs.moveActiveTab(1)
    case "back":
      return tabs.move(-1)
    case "forward":
      return tabs.move(1)
    case "goTo":
      return tabs.goTo()
  }
}

// Correspondence between menu actions and the key assignment table (domain/keys.ts).
const TAB_KEYS: Record<TabCommand, KeyId> = {
  newTab: "app.newTab",
  closeTab: "app.closeTab",
  nextTab: "app.nextTab",
  previousTab: "app.previousTab",
  moveTabLeft: "app.moveTabLeft",
  moveTabRight: "app.moveTabRight",
  back: "app.back",
  forward: "app.forward",
  goTo: "app.goTo",
}
const TAB_COMMANDS = Object.keys(TAB_KEYS) as TabCommand[]

// Keys taken anywhere in the window on Linux and Windows (both have the same assignment).
export function tabKeyCommand(stroke: KeyStroke): TabCommand | null {
  return (
    TAB_COMMANDS.find((command) =>
      matchesKey(TAB_KEYS[command], stroke, "linux"),
    ) ?? null
  )
}

// Whether the key was pressed in a place that does not take it (editor and terminal). The editor
// uses the same keys for indentation, and the shell for moving by words. On macOS, only keys the
// WebView did not use are said to reach the menu, and the terminal does not use them, so it is
// checked here.
const isExcepted = (command: TabCommand, target: EventTarget | null) => {
  const place = keyPlaceOf({ target })
  return place !== null && KEYS[TAB_KEYS[command]].except.includes(place)
}

// Applies tab and navigation actions to the tab selected at the time they arrive. On macOS they
// arrive from the app menu (such as Cmd+W). Linux and Windows have no menu, so they are taken by
// window keys.
export function useTabMenu(
  desktop: Pick<DesktopApi, "watchMenuCommands">,
  os: DesktopOs | null,
  tabs: TabOperations,
) {
  // Subscribes only once, and uses the latest selection and tab operations when something arrives.
  // Swapped before showing on screen, so that even actions arriving right after rendering are
  // judged by new values (such as what would be lost on closing).
  const latest = useRef(tabs)
  useLayoutEffect(() => {
    latest.current = tabs
  })

  useEffect(() => {
    // Actions arriving after stopping (such as StrictMode re-creation) are discarded.
    let stopped = false
    const stop = desktop.watchMenuCommands((command) => {
      if (stopped) return
      // These items have no keys assigned, so they arrive only when selected.
      if (isAppCommand(command)) return latest.current.runApp(command)
      if (isExcepted(command, document.activeElement)) return
      runTabCommand(command, latest.current)
    })
    stop.catch((cause) => console.error("Failed to watch the menu", cause))
    return () => {
      stopped = true
      stop.then((unwatch) => unwatch()).catch(() => {})
    }
  }, [desktop])

  useEffect(() => {
    if (os !== "linux" && os !== "windows") return
    // Takes it in capture, ahead of the terminal (xterm sends Ctrl+Tab to the shell as Tab), the
    // YAML editor and screen-wide keys taken on document.
    const onKeyDown = (event: KeyboardEvent) => {
      const command = tabKeyCommand(event)
      if (command === null || isExcepted(command, event.target)) return
      event.preventDefault()
      event.stopPropagation()
      runTabCommand(command, latest.current)
    }
    window.addEventListener("keydown", onKeyDown, true)
    return () => window.removeEventListener("keydown", onKeyDown, true)
  }, [os])
}

// Limit on waiting for the save before quitting (window and tabs). If the write never returns (such
// as a stalled disk), closing would never finish however many times pressed, so past this it quits
// without waiting for the save.
export const QUIT_SAVE_TIMEOUT_MS = 1000

// Takes requests to close the window and to quit the app. Finishes right away if no tab has
// anything to lose, and asks if one does. Waits for beforeQuit (saving window and tabs) before
// finishing. Both confirming after asking and finishing without asking go through the same place.
// The return value is the finishing function, called when confirmed after asking.
export function useQuitRequests(
  desktop: Pick<DesktopApi, "watchQuitRequests" | "finishQuit">,
  guard: {
    hasLoss: () => boolean
    ask: () => void
    beforeQuit: () => Promise<void>
  },
) {
  // Like useTabMenu, swaps before showing on screen, so that even requests arriving right after
  // rendering are judged by new values.
  const latest = useRef(guard)
  useLayoutEffect(() => {
    latest.current = guard
  })

  const finishQuit = useCallback(() => {
    // Even if beforeQuit throws right there, proceeds to finishing.
    const saved = Promise.resolve()
      .then(() => latest.current.beforeQuit())
      .catch(() => {})
    const timeout = new Promise<void>((resolve) =>
      setTimeout(resolve, QUIT_SAVE_TIMEOUT_MS),
    )
    void Promise.race([saved, timeout]).then(() =>
      desktop
        .finishQuit()
        .catch((cause) => console.error("Failed to quit", cause)),
    )
  }, [desktop])

  useEffect(() => {
    // Requests arriving after stopping are discarded (the new subscription receives them).
    let stopped = false
    const stop = desktop.watchQuitRequests(() => {
      if (stopped) return
      if (latest.current.hasLoss()) latest.current.ask()
      else finishQuit()
    })
    // If it cannot subscribe, the implementation side has no one to ask, so it finishes without
    // asking.
    stop.catch((cause) => console.error("Failed to watch quit requests", cause))
    return () => {
      stopped = true
      stop.then((unwatch) => unwatch()).catch(() => {})
    }
  }, [desktop, finishQuit])

  return finishQuit
}
