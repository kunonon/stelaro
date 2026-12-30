import {
  createTransferRun,
  IDLE_TRANSFER,
  type TransferState,
} from "@/adapter/in/hooks/transfer-run"
import type {
  ClusterApi,
  TransferTarget,
  UploadOwner,
} from "@/port/cluster-api"
import type { DesktopApi } from "@/port/desktop-api"

// The connection the transfer started on. name is kept from the start, because it is listed even
// after the tab closes.
export interface TransferConnection {
  id: string
  name: string
}

export interface TransferItem {
  id: number
  connection: TransferConnection
  // Whether it continues after the detail pane closes. If false, it belongs to the detail pane that
  // started it.
  background: boolean
  target: TransferTarget | null
  // The location in the container: the destination folder for uploads, what is taken out for
  // downloads
  path: string
  state: TransferState
}

interface Held {
  item: TransferItem
  run: ReturnType<typeof createTransferRun>
}

export type TransferApi = Pick<
  ClusterApi,
  "checkUpload" | "uploadToPod" | "downloadFromPod"
>
export type TransferDesktop = Pick<
  DesktopApi,
  "pickUploadFiles" | "pickUploadFolder" | "pickDownloadFolder" | "revealPath"
>

// App-wide file transfers with containers. It outlives detail panes and cluster tabs, so there is
// one outside React.
// Progress arrives every 100 ms, so components subscribe to just what they need with
// useSyncExternalStore.
export function createTransferStore(
  api: TransferApi,
  desktop: TransferDesktop,
) {
  const all = new Map<number, Held>()
  const listeners = new Set<() => void>()
  let nextId = 1
  // Transfers continuing or finished in the background. Rebuilt only when changed.
  let background: readonly TransferItem[] = []
  const changed = () => {
    const next = [...all.values()].flatMap(({ item }) =>
      item.background ? [item] : [],
    )
    if (
      next.length !== background.length ||
      next.some((item, at) => item !== background[at])
    )
      background = next
    for (const listener of listeners) listener()
  }
  const change = (id: number, next: Partial<TransferItem>) => {
    const held = all.get(id)
    if (!held) return
    held.item = { ...held.item, ...next }
    changed()
  }

  return {
    subscribe: (listener: () => void) => {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    find: (id: number | null) =>
      id === null ? null : (all.get(id)?.item ?? null),
    background: () => background,
    // The counts in progress for that connection, "uploads downloads". A string so it is compared
    // by value and redrawn only when changed.
    running: (connectionId: string) => {
      const count = (direction: "upload" | "download") =>
        [...all.values()].filter(
          ({ item: { connection, state } }) =>
            connection.id === connectionId &&
            state.status === "running" &&
            state.direction === direction,
        ).length
      return `${count("upload")} ${count("download")}`
    },
    // Creates one transfer slot for a detail pane
    open: (connection: TransferConnection) => {
      const id = nextId++
      all.set(id, {
        item: {
          id,
          connection,
          background: false,
          target: null,
          path: "",
          state: IDLE_TRANSFER,
        },
        run: createTransferRun(desktop, (state) => change(id, { state })),
      })
      return id
    },
    // Sends the chosen files or folder to destination in the container. owner is what to do with
    // the owner of the placed files.
    // Before sending, checks whether destination has the same name, and if so (or if it cannot be
    // checked), asks.
    upload: (
      id: number,
      target: TransferTarget,
      destination: string,
      folder: boolean,
      owner: UploadOwner,
    ) => {
      const held = all.get(id)
      if (!held) return
      const { connection } = held.item
      return held.run.run(
        "upload",
        () => {
          change(id, { target, path: destination })
          return folder
            ? desktop.pickUploadFolder().then((path) => (path ? [path] : null))
            : desktop.pickUploadFiles()
        },
        (paths, onEvent) =>
          api.uploadToPod(
            connection.id,
            target,
            paths,
            destination,
            owner,
            onEvent,
          ),
        (paths) =>
          api
            .checkUpload(connection.id, target, paths, destination)
            .then((result) => ({ ...result, destination })),
      )
    },
    // Copies source in the container out to the chosen folder
    download: (id: number, target: TransferTarget, source: string) => {
      const held = all.get(id)
      if (!held) return
      const { connection } = held.item
      return held.run.run(
        "download",
        () => {
          change(id, { target, path: source })
          return desktop
            .pickDownloadFolder()
            .then((path) => (path ? [path] : null))
        },
        (paths, onEvent) =>
          api.downloadFromPod(connection.id, target, source, paths[0], onEvent),
      )
    },
    confirm: (id: number) => all.get(id)?.run.confirm(),
    cancel: (id: number) => all.get(id)?.run.cancel(),
    reveal: (id: number) => all.get(id)?.run.reveal(),
    // Continues even after the detail pane closes. The result is kept until dismissed.
    toBackground: (id: number) => change(id, { background: true }),
    // The detail pane was removed. Cancel unless continuing in the background.
    leave: (id: number) => {
      const held = all.get(id)
      if (!held || held.item.background) return
      held.run.stop()
      all.delete(id)
      changed()
    },
    // Removes a finished result from the list
    dismiss: (id: number) => {
      if (all.get(id)?.item.state.status === "running") return
      all.delete(id)
      changed()
    },
  }
}

export type TransferStore = ReturnType<typeof createTransferStore>
