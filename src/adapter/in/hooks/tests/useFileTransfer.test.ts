import { act, cleanup, renderHook } from "@testing-library/react"
import { StrictMode, useState } from "react"
import { afterEach, expect, it, vi } from "vitest"
import {
  createTransferStore,
  type TransferApi,
  type TransferDesktop,
} from "@/adapter/in/hooks/transfer-store"
import {
  useBackgroundTransfers,
  useFileTransfer,
  useRunningTransfers,
} from "@/adapter/in/hooks/useFileTransfer"
import type {
  TransferEvent,
  TransferTarget,
  UploadCheck,
  UploadOwner,
} from "@/port/cluster-api"

afterEach(cleanup)

const TARGET: TransferTarget = {
  namespace: "shop",
  pod: "web",
  container: "app",
}

// Fake port that keeps, for each transfer started, the channel for sending notices and the number
// of cancellations. It does not finish starting until resolve is called.
function fakeApi() {
  const transfers: {
    args: unknown[]
    emit: (event: TransferEvent) => void
    cancelled: number
    resolve: () => void
  }[] = []
  const start = (args: unknown[], onEvent: (event: TransferEvent) => void) =>
    new Promise<() => void>((resolve) => {
      const transfer = {
        args,
        emit: onEvent,
        cancelled: 0,
        resolve: () =>
          resolve(() => {
            transfer.cancelled += 1
          }),
      }
      transfers.push(transfer)
    })
  const api = {
    // By default, the destination has no entry with the same name.
    checkUpload: vi.fn(
      async (
        _connectionId: string,
        _target: TransferTarget,
        _sources: string[],
        _destination: string,
      ): Promise<UploadCheck> => ({ checked: true, existing: [] }),
    ),
    uploadToPod: vi.fn(
      (
        _connectionId: string,
        target: TransferTarget,
        sources: string[],
        destination: string,
        owner: UploadOwner,
        onEvent: (event: TransferEvent) => void,
      ) => start([target, sources, destination, owner], onEvent),
    ),
    downloadFromPod: vi.fn(
      (
        _connectionId: string,
        target: TransferTarget,
        source: string,
        destination: string,
        onEvent: (event: TransferEvent) => void,
      ) => start([target, source, destination], onEvent),
    ),
  }
  // OS dialogs and file manager.
  const desktop = {
    pickUploadFiles: vi.fn(async (): Promise<string[] | null> => ["/a.txt"]),
    pickUploadFolder: vi.fn(async (): Promise<string | null> => "/site"),
    pickDownloadFolder: vi.fn(async (): Promise<string | null> => "/dl"),
    revealPath: vi.fn(async () => {}),
  }
  return { api, desktop, transfers }
}

const CONNECTION = { id: "c1", name: "dev" }

// Sending and receiving when there is only one detail pane.
function useOwnTransfer(api: TransferApi, desktop: TransferDesktop) {
  const [store] = useState(() => createTransferStore(api, desktop))
  return useFileTransfer(store, CONNECTION)
}

it("sends the chosen file and keeps the progress and where it was sent", async () => {
  const { api, desktop, transfers } = fakeApi()
  const { result } = renderHook(() => useOwnTransfer(api, desktop))

  await act(
    async () => void result.current.upload(TARGET, "/tmp", false, "container"),
  )
  expect(api.checkUpload).toHaveBeenCalledWith("c1", TARGET, ["/a.txt"], "/tmp")
  expect(transfers[0].args).toEqual([TARGET, ["/a.txt"], "/tmp", "container"])
  expect(result.current.status).toBe("running")
  // No first notice arrives while the archive is being built, so the size is unknown.
  expect([result.current.bytes, result.current.total]).toEqual([0, null])
  await act(async () => transfers[0].resolve())

  act(() => transfers[0].emit({ kind: "progress", bytes: 10, total: 20 }))
  expect([result.current.bytes, result.current.total]).toEqual([10, 20])
  act(() =>
    transfers[0].emit({
      kind: "end",
      error: null,
      path: "/tmp",
      warning: null,
    }),
  )
  expect(result.current.status).toBe("done")
  expect(result.current.path).toBe("/tmp")

  // When choosing a folder, sends a single folder.
  await act(
    async () => void result.current.upload(TARGET, "/srv", true, "archive"),
  )
  expect(transfers[1].args).toEqual([TARGET, ["/site"], "/srv", "archive"])
})

it("does not start unless something is chosen in the dialog", async () => {
  const { api, desktop } = fakeApi()
  desktop.pickDownloadFolder.mockResolvedValueOnce(null)
  const { result } = renderHook(() => useOwnTransfer(api, desktop))

  await act(() => result.current.download(TARGET, "/var/log/app.log"))
  expect(api.downloadFromPod).not.toHaveBeenCalled()
  expect(result.current.status).toBe("idle")

  // After a cancellation, a new transfer can start.
  await act(async () => void result.current.download(TARGET, "/etc/hosts"))
  expect(api.downloadFromPod).toHaveBeenCalledTimes(1)
})

it("does not start a new transfer while one is running", async () => {
  const { api, desktop, transfers } = fakeApi()
  const { result } = renderHook(() => useOwnTransfer(api, desktop))

  await act(async () => void result.current.download(TARGET, "/a"))
  await act(
    async () => void result.current.upload(TARGET, "/tmp", false, "container"),
  )
  expect(transfers).toHaveLength(1)
  expect(desktop.pickUploadFiles).not.toHaveBeenCalled()
})

it("keeps the reason when it ends in failure", async () => {
  const { api, desktop, transfers } = fakeApi()
  const { result } = renderHook(() => useOwnTransfer(api, desktop))

  await act(async () => void result.current.download(TARGET, "/a"))
  act(() =>
    transfers[0].emit({
      kind: "end",
      error: "/dl/a already exists",
      path: null,
      warning: null,
    }),
  )
  expect(result.current.status).toBe("failed")
  expect(result.current.error).toBe("/dl/a already exists")
})

it("decides cancellation by the cancelled notice, not by the end reason text, and treats an end whose reason is cancelled as a failure", async () => {
  const { api, desktop, transfers } = fakeApi()
  const { result } = renderHook(() => useOwnTransfer(api, desktop))

  await act(async () => void result.current.download(TARGET, "/a"))
  act(() =>
    transfers[0].emit({
      kind: "end",
      error: "cancelled",
      path: null,
      warning: null,
    }),
  )
  expect(result.current.status).toBe("failed")
  expect(result.current.error).toBe("cancelled")

  await act(async () => void result.current.download(TARGET, "/b"))
  act(() => transfers[1].emit({ kind: "cancelled" }))
  expect(result.current.status).toBe("cancelled")
})

it("cancels once starting finishes when cancelled before that, and discards notices that arrive later", async () => {
  const { api, desktop, transfers } = fakeApi()
  const { result } = renderHook(() => useOwnTransfer(api, desktop))

  await act(
    async () => void result.current.upload(TARGET, "/tmp", false, "container"),
  )
  act(() => result.current.cancel())
  expect(result.current.status).toBe("cancelled")
  await act(async () => transfers[0].resolve())
  expect(transfers[0].cancelled).toBe(1)

  act(() => transfers[0].emit({ kind: "cancelled" }))
  expect(result.current.status).toBe("cancelled")
})

it("requests cancellation when cancelled after starting, and becomes cancelled on the end that arrives", async () => {
  const { api, desktop, transfers } = fakeApi()
  const { result } = renderHook(() => useOwnTransfer(api, desktop))

  await act(async () => void result.current.download(TARGET, "/a"))
  await act(async () => transfers[0].resolve())
  act(() => result.current.cancel())
  expect(transfers[0].cancelled).toBe(1)
  // Does not decide until the end arrives, and does not start a new one.
  expect(result.current.status).toBe("running")
  await act(async () => void result.current.download(TARGET, "/b"))
  expect(transfers).toHaveLength(1)

  act(() => transfers[0].emit({ kind: "cancelled" }))
  expect(result.current.status).toBe("cancelled")
  expect(result.current.error).toBe("")
  await act(async () => void result.current.download(TARGET, "/b"))
  expect(transfers).toHaveLength(2)
})

it("treats it as finished when the cancellation is too late and the placed location arrives", async () => {
  const { api, desktop, transfers } = fakeApi()
  const { result } = renderHook(() => useOwnTransfer(api, desktop))

  await act(async () => void result.current.download(TARGET, "/a"))
  await act(async () => transfers[0].resolve())
  act(() => result.current.cancel())
  // Pressing again while waiting for the end does not discard the end that arrives.
  act(() => result.current.cancel())
  expect(transfers[0].cancelled).toBe(2)

  act(() =>
    transfers[0].emit({
      kind: "end",
      error: null,
      path: "/dl/a",
      warning: null,
    }),
  )
  expect(result.current.status).toBe("done")
  expect(result.current.path).toBe("/dl/a")
})

it("cancels the transfer when removed from the UI", async () => {
  const { api, desktop, transfers } = fakeApi()
  const { result, unmount } = renderHook(() => useOwnTransfer(api, desktop))

  await act(
    async () => void result.current.upload(TARGET, "/tmp", false, "container"),
  )
  await act(async () => transfers[0].resolve())
  unmount()
  expect(transfers[0].cancelled).toBe(1)
})

it("does nothing when cancelled after it has finished", async () => {
  const { api, desktop, transfers } = fakeApi()
  const { result } = renderHook(() => useOwnTransfer(api, desktop))

  await act(async () => void result.current.download(TARGET, "/a"))
  await act(async () => transfers[0].resolve())
  act(() =>
    transfers[0].emit({
      kind: "end",
      error: null,
      path: "/dl/a",
      warning: null,
    }),
  )
  act(() => result.current.cancel())
  expect(transfers[0].cancelled).toBe(0)
  expect(result.current.status).toBe("done")

  act(() => result.current.reveal())
  expect(desktop.revealPath).toHaveBeenCalledWith("/dl/a")
})

it("becomes a failure with a reason when starting fails, and allows the next one to start", async () => {
  const { api, desktop, transfers } = fakeApi()
  api.downloadFromPod.mockRejectedValueOnce(new Error("/dl/a already exists"))
  const { result } = renderHook(() => useOwnTransfer(api, desktop))

  await act(async () => void result.current.download(TARGET, "/a"))
  expect(result.current.status).toBe("failed")
  expect(result.current.error).toBe("Error: /dl/a already exists")

  await act(async () => void result.current.download(TARGET, "/b"))
  expect(transfers).toHaveLength(1)
  expect(result.current.status).toBe("running")
  expect(result.current.error).toBe("")
})

it("becomes a failure with a reason when opening the dialog fails, and allows the next one to start", async () => {
  const { api, desktop, transfers } = fakeApi()
  desktop.pickUploadFiles.mockRejectedValueOnce(new Error("no dialog"))
  const { result } = renderHook(() => useOwnTransfer(api, desktop))

  await act(
    async () => void result.current.upload(TARGET, "/tmp", false, "container"),
  )
  expect(api.uploadToPod).not.toHaveBeenCalled()
  expect(result.current.status).toBe("failed")
  expect(result.current.error).toBe("Error: no dialog")

  await act(
    async () => void result.current.upload(TARGET, "/tmp", false, "container"),
  )
  expect(transfers).toHaveLength(1)
})

it("holds no cancel function even once starting finishes, if the end arrives before that", async () => {
  const { api, desktop, transfers } = fakeApi()
  const { result } = renderHook(() => useOwnTransfer(api, desktop))

  await act(async () => void result.current.download(TARGET, "/a"))
  act(() =>
    transfers[0].emit({
      kind: "end",
      error: null,
      path: "/dl/a",
      warning: null,
    }),
  )
  await act(async () => transfers[0].resolve())
  expect(result.current.status).toBe("done")

  // Canceling while the next dialog is open does not reach the finished transfer.
  let release: (paths: string | null) => void = () => {}
  desktop.pickDownloadFolder.mockImplementationOnce(
    () => new Promise((resolve) => (release = resolve)),
  )
  await act(async () => void result.current.download(TARGET, "/b"))
  act(() => result.current.cancel())
  expect(transfers[0].cancelled).toBe(0)
  await act(async () => release("/dl"))
})

it("does not start even if a selection is made after cancelling while the dialog is open, and allows the next one to start", async () => {
  const { api, desktop, transfers } = fakeApi()
  let release: (paths: string | null) => void = () => {}
  desktop.pickDownloadFolder.mockImplementationOnce(
    () => new Promise((resolve) => (release = resolve)),
  )
  const { result } = renderHook(() => useOwnTransfer(api, desktop))

  await act(async () => void result.current.download(TARGET, "/a"))
  act(() => result.current.cancel())
  // It has not started yet, so it is not shown as canceled.
  expect(result.current.status).toBe("idle")
  await act(async () => release("/dl"))
  expect(api.downloadFromPod).not.toHaveBeenCalled()

  await act(async () => void result.current.download(TARGET, "/b"))
  expect(transfers).toHaveLength(1)
})

it("keeps the reason in the finished state when revealing fails", async () => {
  const { api, desktop, transfers } = fakeApi()
  desktop.revealPath.mockRejectedValueOnce(new Error("no file manager"))
  const { result } = renderHook(() => useOwnTransfer(api, desktop))

  await act(async () => void result.current.download(TARGET, "/a"))
  act(() =>
    transfers[0].emit({
      kind: "end",
      error: null,
      path: "/dl/a",
      warning: null,
    }),
  )
  await act(async () => result.current.reveal())

  expect(result.current.status).toBe("done")
  expect(result.current.error).toBe("Error: no file manager")
})

it("keeps the notice of what a download skipped, and clears it on the next start", async () => {
  const { api, desktop, transfers } = fakeApi()
  const { result } = renderHook(() => useOwnTransfer(api, desktop))

  await act(async () => void result.current.download(TARGET, "/etc"))
  await act(async () => transfers[0].resolve())
  act(() =>
    transfers[0].emit({
      kind: "end",
      error: null,
      path: "/dl/etc",
      warning:
        "Skipped 1 symbolic link that points outside the folder: etc/localtime",
    }),
  )
  expect(result.current.status).toBe("done")
  expect(result.current.warning).toBe(
    "Skipped 1 symbolic link that points outside the folder: etc/localtime",
  )

  await act(async () => void result.current.download(TARGET, "/var/log"))
  expect(result.current.status).toBe("running")
  expect(result.current.warning).toBeNull()
})

it("asks without sending when the destination has the same name, starts nothing else until answered, and sends only once on confirmUpload", async () => {
  const { api, desktop, transfers } = fakeApi()
  api.checkUpload.mockResolvedValueOnce({ checked: true, existing: ["a.txt"] })
  const { result } = renderHook(() => useOwnTransfer(api, desktop))

  await act(
    async () => void result.current.upload(TARGET, "/tmp", false, "archive"),
  )
  expect(result.current.status).toBe("confirming")
  expect(result.current.check).toEqual({
    checked: true,
    existing: ["a.txt"],
    destination: "/tmp",
  })
  expect(transfers).toHaveLength(0)
  // Does not start another transfer while asking.
  await act(async () => void result.current.download(TARGET, "/a"))
  expect(desktop.pickDownloadFolder).not.toHaveBeenCalled()

  act(() => {
    result.current.confirmUpload()
    result.current.confirmUpload()
  })
  await act(async () => {})
  expect(transfers).toHaveLength(1)
  expect(transfers[0].args).toEqual([TARGET, ["/a.txt"], "/tmp", "archive"])
  expect(result.current.status).toBe("running")
  expect(result.current.check).toBeNull()
})

it("asks without sending also when the check could not be made", async () => {
  const { api, desktop, transfers } = fakeApi()
  api.checkUpload.mockResolvedValueOnce({ checked: false })
  const { result } = renderHook(() => useOwnTransfer(api, desktop))

  await act(
    async () => void result.current.upload(TARGET, "/tmp", false, "container"),
  )
  expect(result.current.status).toBe("confirming")
  expect(result.current.check).toEqual({ checked: false, destination: "/tmp" })
  expect(transfers).toHaveLength(0)
})

it("returns to idle without sending anything when cancelled while asking, and allows the next one to start", async () => {
  const { api, desktop, transfers } = fakeApi()
  api.checkUpload.mockResolvedValueOnce({ checked: true, existing: ["a.txt"] })
  const { result } = renderHook(() => useOwnTransfer(api, desktop))

  await act(
    async () => void result.current.upload(TARGET, "/tmp", false, "container"),
  )
  act(() => result.current.cancel())
  expect(result.current.status).toBe("idle")
  expect(result.current.check).toBeNull()
  // Answering after canceling does not send.
  act(() => result.current.confirmUpload())
  await act(async () => {})
  expect(transfers).toHaveLength(0)

  await act(
    async () => void result.current.upload(TARGET, "/tmp", false, "container"),
  )
  expect(transfers).toHaveLength(1)
})

it("returns to idle when cancelled during the check, discards the result that arrives, and does not send", async () => {
  const { api, desktop, transfers } = fakeApi()
  let release: (check: UploadCheck) => void = () => {}
  api.checkUpload.mockImplementationOnce(
    () => new Promise((resolve) => (release = resolve)),
  )
  const { result } = renderHook(() => useOwnTransfer(api, desktop))

  await act(
    async () => void result.current.upload(TARGET, "/tmp", false, "container"),
  )
  expect(result.current.status).toBe("running")
  // Nothing has been sent yet, so it does not show the canceled message (that something may remain
  // in the container).
  act(() => result.current.cancel())
  expect(result.current.status).toBe("idle")
  await act(async () => release({ checked: true, existing: [] }))
  expect(transfers).toHaveLength(0)
  expect(result.current.status).toBe("idle")
})

it("fails with a reason without sending when the check fails (read-only and so on)", async () => {
  const { api, desktop, transfers } = fakeApi()
  api.checkUpload.mockRejectedValueOnce("read-only mode is on")
  const { result } = renderHook(() => useOwnTransfer(api, desktop))

  await act(
    async () => void result.current.upload(TARGET, "/tmp", false, "container"),
  )
  expect(result.current.status).toBe("failed")
  expect(result.current.error).toBe("read-only mode is on")
  expect(transfers).toHaveLength(0)
  await act(async () => void result.current.download(TARGET, "/a"))
  expect(transfers).toHaveLength(1)
})

it("keeps running after the detail pane unmounts when sent to the background, and keeps the result until removed", async () => {
  const { api, desktop, transfers } = fakeApi()
  const store = createTransferStore(api, desktop)
  const pane = renderHook(() => useFileTransfer(store, CONNECTION), {
    // StrictMode during development cleans up the effect and then runs it again.
    wrapper: StrictMode,
  })
  const list = renderHook(() => useBackgroundTransfers(store))
  const running = renderHook(() => useRunningTransfers(store, "c1"))

  await act(async () => void pane.result.current.download(TARGET, "/var/log"))
  await act(async () => transfers[0].resolve())
  expect(list.result.current).toEqual([])
  expect(running.result.current).toEqual({ upload: 0, download: 1 })

  act(() => pane.result.current.toBackground?.())
  // The detail pane returns to a state where it can start the next transfer.
  expect(pane.result.current.status).toBe("idle")
  await act(async () => void pane.result.current.download(TARGET, "/etc"))
  await act(async () => transfers[1].resolve())
  expect(running.result.current).toEqual({ upload: 0, download: 2 })

  pane.unmount()
  expect(transfers.map(({ cancelled }) => cancelled)).toEqual([0, 1])
  expect(running.result.current).toEqual({ upload: 0, download: 1 })
  act(() => transfers[0].emit({ kind: "progress", bytes: 10, total: null }))
  expect(list.result.current).toMatchObject([
    {
      connection: CONNECTION,
      target: TARGET,
      path: "/var/log",
      state: { status: "running", bytes: 10 },
    },
  ])
  // An entry still in progress cannot be removed from the list.
  const [{ id }] = list.result.current
  act(() => store.dismiss(id))
  expect(list.result.current).toHaveLength(1)

  act(() =>
    transfers[0].emit({
      kind: "end",
      error: null,
      path: "/dl/log",
      warning: null,
    }),
  )
  expect(list.result.current[0].state).toMatchObject({
    status: "done",
    path: "/dl/log",
  })
  expect(running.result.current).toEqual({ upload: 0, download: 0 })
  act(() => store.reveal(id))
  expect(desktop.revealPath).toHaveBeenCalledWith("/dl/log")
  act(() => store.dismiss(id))
  expect(list.result.current).toEqual([])
})

it("cannot be sent to the background while the destination is being checked or overwriting is being asked", async () => {
  const { api, desktop, transfers } = fakeApi()
  let answer: (check: UploadCheck) => void = () => {}
  api.checkUpload.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        answer = resolve
      }),
  )
  const { result } = renderHook(() => useOwnTransfer(api, desktop))
  await act(
    async () => void result.current.upload(TARGET, "/tmp", false, "container"),
  )
  expect(result.current.status).toBe("running")
  expect(result.current.toBackground).toBeNull()
  await act(async () => answer({ checked: true, existing: ["a.txt"] }))
  expect(result.current.status).toBe("confirming")
  expect(result.current.toBackground).toBeNull()
  await act(async () => result.current.confirmUpload())
  expect(transfers).toHaveLength(1)
  expect(result.current.toBackground).not.toBeNull()
})
