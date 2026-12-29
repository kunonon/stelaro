import { useEffect, useRef, useState } from "react"
import { useProgress } from "@/adapter/in/hooks/useProgress"
import {
  type ChangeOutcome,
  notSentLine,
  outcomeLine,
  type ResultLine,
} from "@/domain/change"

export interface ChangeRequest {
  // The confirmation text. Includes kind, name, namespace and connection target.
  question: string
  // Name of the confirm button (Restart and so on)
  confirm: string
  // The text while sending and on completion
  doing: string
  done: string
  // Sends the change. Calls the port's changeObject and so on.
  send: () => Promise<ChangeOutcome>
  // To follow progress after completion, read the current state into a row (useProgress). Ends when
  // it returns a row that is not isOngoing.
  progress?: () => Promise<ResultLine>
  // Rephrases the rejection reason after reading the current state. Returns null if it cannot. Does
  // not reject (throw).
  explain?: (
    outcome: Extract<ChangeOutcome, { kind: "rejected" }>,
  ) => Promise<ResultLine | null>
  // Called on completion. Not called if the target changed or the pane closed while sending.
  onDone?: (object: unknown) => void
}

// What is sent, without the question
export type SentChange = Omit<ChangeRequest, "question" | "confirm">

interface ChangeState {
  target: string
  asking: ChangeRequest | null
  sending: boolean
  line: ResultLine | null
  // Warnings the API server returned on completion. Kept in the row's detail even when replaced by
  // progress rows.
  warnings?: string
  // The change being followed
  waiting: SentChange | null
}

const idle = (target: string): ChangeState => ({
  target,
  asking: null,
  sending: false,
  line: null,
  waiting: null,
})

const asIs = (line: ResultLine) => line

const withWarnings = (line: ResultLine, warnings?: string): ResultLine =>
  warnings
    ? {
        ...line,
        detail: line.detail ? `${line.detail}\n${warnings}` : warnings,
      }
    : line

// Holds the question, sending, progress and result row of a change to one target.
// target is a string identifying the target (connection, uid and so on). When it changes, the
// question and result are discarded, as are late results.
// While asking, the previous change's row is not returned. On cancel, it returns to the continuing
// progress or result row.
// Once sending starts, the previous change's row is discarded.
// While sending, ask and confirm are ignored (repeated presses send only once).
// Withdrawing the question on switching to Read-only is done with cancel by the caller, who knows
// the readonly value (Rust rejects a send during readonly anyway).
export function useChange(target: string) {
  const [stored, setState] = useState(() => idle(target))
  if (stored.target !== target) setState(idle(target))
  const state = stored.target === target ? stored : idle(target)

  // The change being sent. Kept apart from state so that two presses within one render are
  // detected.
  const running = useRef<SentChange | null>(null)
  // biome-ignore lint/correctness/useExhaustiveDependencies: when the target changes, do not wait for results of changes sent to the previous target
  useEffect(
    () => () => {
      running.current = null
    },
    [target],
  )

  const { line, stopped, refresh } = useProgress(
    state.waiting?.progress ?? null,
    asIs,
    state.waiting,
  )

  const ask = (request: ChangeRequest) => {
    if (running.current) return
    setState((current) => ({
      ...(current.target === target ? current : idle(target)),
      asking: request,
    }))
  }

  const cancel = () => setState((current) => ({ ...current, asking: null }))

  // Sends. A caller holding its own question state (a question that changes with each keystroke)
  // uses this instead of ask and confirm.
  const run = async (request: SentChange) => {
    if (running.current) return
    running.current = request
    const doing: ResultLine = { tone: "progress", text: request.doing }
    setState({ ...idle(target), sending: true, line: doing })
    let next = idle(target)
    let finish = () => {}
    try {
      const outcome = await request.send()
      const explained =
        outcome.kind === "rejected" ? await request.explain?.(outcome) : null
      const line = explained ?? outcomeLine(outcome, request.done)
      next = { ...next, line }
      if (outcome.kind === "done") {
        if (request.progress)
          next = {
            ...next,
            line: doing,
            warnings: line.detail,
            waiting: request,
          }
        finish = () => request.onDone?.(outcome.object)
      }
    } catch (cause) {
      next = { ...next, line: notSentLine(cause) }
    }
    if (running.current !== request) return
    running.current = null
    setState(next)
    finish()
  }

  const confirm = async () => {
    if (state.asking) await run(state.asking)
  }

  // Clears the result row and stops following progress. Does nothing while sending.
  const dismiss = () => {
    if (!running.current) setState(idle(target))
  }

  const shown = line ?? state.line
  return {
    asking: state.asking,
    sending: state.sending,
    line: shown && !state.asking ? withWarnings(shown, state.warnings) : null,
    ask,
    cancel,
    confirm,
    run,
    dismiss,
    // When following stopped because nothing changed, follows once more. null if not stopped.
    checkAgain: stopped ? refresh : null,
  }
}
