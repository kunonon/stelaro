import {
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react"
import {
  createTransferRun,
  IDLE_TRANSFER,
  type TransferState,
} from "@/adapter/in/hooks/transfer-run"
import type {
  TransferConnection,
  TransferStore,
} from "@/adapter/in/hooks/transfer-store"
import type { TransferTarget, UploadOwner } from "@/port/cluster-api"
import type { DesktopApi } from "@/port/desktop-api"

// Progress and cancellation of one transfer. Cancels when it leaves the UI (when the pane is
// closed). Starts only on a user action (starting from an effect would send twice under StrictMode
// during development).
export function useTransferRun(desktop: Pick<DesktopApi, "revealPath">) {
  const [state, setState] = useState<TransferState>(IDLE_TRANSFER)
  const [run] = useState(() => createTransferRun(desktop, setState))
  useEffect(() => run.stop, [run])
  return { state, ...run }
}

// File transfer with the container in the detail pane. Cancels when it leaves the UI, except for
// transfers that were chosen to continue in the background. Once sent to the background, this
// detail pane returns to the idle state.
export function useFileTransfer(
  store: TransferStore,
  connection: TransferConnection,
) {
  // Created on first use. Creating it in an effect would make two under StrictMode during
  // development.
  const [id, setId] = useState<number | null>(null)
  const latest = useRef<number | null>(null)
  const own = () => {
    if (latest.current === null) {
      latest.current = store.open(connection)
      setId(latest.current)
    }
    return latest.current
  }
  useEffect(
    () => () => {
      if (latest.current !== null) store.leave(latest.current)
      latest.current = null
    },
    [store],
  )
  const item = useSyncExternalStore(store.subscribe, () => store.find(id))
  const state = item?.state ?? IDLE_TRANSFER
  const act = (action: (id: number) => void) => () => {
    if (latest.current !== null) action(latest.current)
  }
  return {
    ...state,
    upload: (
      target: TransferTarget,
      destination: string,
      folder: boolean,
      owner: UploadOwner,
    ) => store.upload(own(), target, destination, folder, owner),
    download: (target: TransferTarget, source: string) =>
      store.download(own(), target, source),
    confirmUpload: act(store.confirm),
    cancel: act(store.cancel),
    reveal: act(store.reveal),
    // Can continue in the background only after the transfer has started. null while waiting for an
    // answer and while checking the destination, because it cannot continue then.
    toBackground:
      state.status === "running" && state.started
        ? act((id) => {
            store.toBackground(id)
            latest.current = null
            setId(null)
          })
        : null,
  }
}

// Number of transfers in progress on that connection.
export function useRunningTransfers(
  store: TransferStore,
  connectionId: string,
): { upload: number; download: number } {
  const counts = useSyncExternalStore(store.subscribe, () =>
    store.running(connectionId),
  )
  return useMemo(() => {
    const [upload, download] = counts.split(" ").map(Number)
    return { upload, download }
  }, [counts])
}

// List of background transfers.
export const useBackgroundTransfers = (store: TransferStore) =>
  useSyncExternalStore(store.subscribe, store.background)
