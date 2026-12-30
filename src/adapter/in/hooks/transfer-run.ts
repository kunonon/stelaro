import type { TransferEvent, UploadCheck } from "@/port/cluster-api"
import type { DesktopApi } from "@/port/desktop-api"

// idle: nothing done yet. running: transferring (including while checking the destination before
// sending).
// confirming: asking whether it is OK to send because the destination has the same name or could
// not be checked.
// done: finished. failed: failed. canceled: canceled.
export type TransferStatus =
  | "idle"
  | "running"
  | "confirming"
  | "done"
  | "failed"
  | "cancelled"

// The result of checking the destination before sending, and the destination at that time, so that
// the asked destination is shown even if the input is rewritten while asking
export type UploadQuestion = UploadCheck & { destination: string }

export interface TransferState {
  status: TransferStatus
  // Whether the transfer started. false even in running while checking the destination before
  // sending.
  started?: boolean
  direction: "upload" | "download" | null
  bytes: number
  // When the transfer started (milliseconds). Absent before starting.
  startedAt?: number
  // Number of files done in a log export (including unreadable ones). Absent until it arrives.
  files?: number
  // Total size. null if unknown (downloading).
  total: number | null
  // Where it was put on completion: inside the container for uploads, a path on this computer for
  // downloads
  path: string | null
  error: string
  // Something to report on completion (skipped on download, and so on). null if none.
  warning: string | null
  // What is being asked, only while asking whether it is OK to send (confirming). Otherwise null.
  check: UploadQuestion | null
}

export const IDLE_TRANSFER: TransferState = {
  status: "idle",
  direction: null,
  bytes: 0,
  total: null,
  path: null,
  error: "",
  warning: null,
  check: null,
}

type Start = (
  paths: string[],
  onEvent: (event: TransferEvent) => void,
) => Promise<() => void>

// Progress and cancellation of one transfer. Lives outside React so that it can outlive UI
// components.
// The user passes to run what to transfer. Only one at a time; no new one starts while
// transferring.
export function createTransferRun(
  desktop: Pick<DesktopApi, "revealPath">,
  onChange: (state: TransferState) => void,
) {
  let state = IDLE_TRANSFER
  const setState = (
    next: TransferState | ((current: TransferState) => TransferState),
  ) => {
    state = typeof next === "function" ? next(state) : next
    onChange(state)
  }
  let cancel: (() => void) | null = null
  // Increased on every start, to discard notices arriving after cancellation and transfers that
  // finished starting after cancellation
  let generation = 0
  // true while a dialog is open, while asking whether it is OK to send, and while transferring. No
  // new one starts.
  let busy = false
  // Holds the logic that receives the answer and starts sending, only while asking. Cleared once
  // called (pressing twice does not send twice).
  let pending: (() => Promise<void>) | null = null
  // true only while checking the destination before sending. Canceling during this has not sent
  // anything yet.
  let checking = false

  // Cancels without telling the UI anything
  const stop = () => {
    generation += 1
    busy = false
    pending = null
    checking = false
    cancel?.()
    cancel = null
  }

  // Transfers what was chosen. With check, the destination is checked before starting, and if it
  // has the same name or cannot be checked, asks and waits for the answer.
  const run = async (
    direction: "upload" | "download",
    pick: () => Promise<string[] | null>,
    start: Start,
    check?: (paths: string[]) => Promise<UploadQuestion>,
  ) => {
    if (busy) return
    busy = true
    generation += 1
    const mine = generation
    let picked: string[] | null
    try {
      picked = await pick()
    } catch (cause) {
      picked = null
      if (generation === mine)
        setState({
          ...IDLE_TRANSFER,
          status: "failed",
          direction,
          error: String(cause),
        })
    }
    if (generation !== mine) return
    if (!picked || picked.length === 0) {
      busy = false
      return
    }
    setState({
      ...IDLE_TRANSFER,
      status: "running",
      direction,
      startedAt: Date.now(),
    })
    if (check) {
      let question: UploadQuestion
      checking = true
      try {
        question = await check(picked)
      } catch (cause) {
        if (generation !== mine) return
        checking = false
        busy = false
        setState((current) => ({
          ...current,
          status: "failed",
          error: String(cause),
        }))
        return
      }
      // Canceled during the check, or removed from the screen
      if (generation !== mine) return
      checking = false
      if (!question.checked || question.existing.length > 0) {
        const paths = picked
        pending = () => begin(mine, paths, start)
        setState((current) => ({
          ...current,
          status: "confirming",
          check: question,
        }))
        return
      }
    }
    await begin(mine, picked, start)
  }

  // Starts the transfer and changes state with arriving notices
  const begin = async (mine: number, picked: string[], start: Start) => {
    let ended = false
    setState((current) => ({
      ...current,
      status: "running",
      started: true,
      // Time spent waiting for the answer is not counted
      startedAt:
        current.status === "confirming" ? Date.now() : current.startedAt,
    }))
    const onEvent = (event: TransferEvent) => {
      if (generation !== mine) return
      if (event.kind === "progress") {
        setState((current) => ({
          ...current,
          bytes: event.bytes,
          total: event.total,
        }))
        return
      }
      if (event.kind === "files") {
        setState((current) => ({ ...current, files: event.done }))
        return
      }
      ended = true
      busy = false
      cancel = null
      // Cancellation is not shown as a failure
      if (event.kind === "cancelled") {
        setState((current) => ({ ...current, status: "cancelled" }))
        return
      }
      setState((current) => ({
        ...current,
        status: event.error === null ? "done" : "failed",
        path: event.path,
        error: event.error ?? "",
        warning: event.warning,
      }))
    }
    try {
      const cancelling = await start(picked, onEvent)
      // Canceled before starting finished, or removed from the screen
      if (generation !== mine) cancelling()
      else if (!ended) cancel = cancelling
    } catch (cause) {
      if (generation !== mine) return
      busy = false
      setState((current) => ({
        ...current,
        status: "failed",
        error: String(cause),
      }))
    }
  }

  return {
    run,
    stop,
    // Answered, after being asked, that it is OK to send
    confirm: () => {
      const go = pending
      if (!go) return
      pending = null
      setState((current) => ({ ...current, check: null }))
      void go()
    },
    // The user canceled
    cancel: () => {
      if (!busy) return
      // After starting, only request cancellation and decide by the arriving end.
      // If what was received has already been placed, cancellation is too late and the location
      // arrives.
      if (cancel) {
        cancel()
        return
      }
      const nothingSent = checking
      stop()
      // Canceling while checking the destination or asking has sent nothing, so return to the idle
      // state
      setState((current) =>
        current.status === "confirming" || nothingSent
          ? IDLE_TRANSFER
          : current.status === "running"
            ? { ...current, status: "cancelled" }
            : current,
      )
    },
    // Shows what was copied out in the OS file manager
    reveal: () => {
      if (state.path)
        desktop
          .revealPath(state.path)
          .catch((cause) =>
            setState((current) => ({ ...current, error: String(cause) })),
          )
    },
  }
}
