import { useState } from "react"
import { listedKind } from "@/adapter/in/hooks/listed-kind"
import { readConnectionTrace } from "@/adapter/in/hooks/read-connection-trace"
import {
  type ConnectionTest,
  useConnectionTest,
} from "@/adapter/in/hooks/useConnectionTest"
import type {
  DetailWorkContext,
  DetailWorkFrame,
} from "@/adapter/in/hooks/useDetailWorks"
import { useRead } from "@/adapter/in/hooks/useRead"
import {
  type Destination,
  destinationText,
  parseDestination,
  portOfDestination,
} from "@/domain/destination"
import { uidOf } from "@/domain/overview"
import { isSameKind, POD_KIND } from "@/domain/resource"
import { ENDPOINT_SLICE } from "@/domain/service-endpoints"
import type { Stages } from "@/domain/stages"

const NO_PORT =
  "Add the port, such as api:8080. It can be left out only for http, https, ws, and wss."

export interface TraceWork extends DetailWorkFrame {
  text: string
  onTextChange: (text: string) => void
  onTrace: () => void
  // The reason the written destination cannot be read. Empty if none.
  problem: string
  loading: boolean
  error: string
  // The result read. destination is the destination after credentials and query are discarded.
  trace:
    | ({ destination: string; readAt: number; outdated: boolean } & Stages)
    | null
  openRelated: DetailWorkContext["openRelated"]
  // The section that actually connects to check.
  test: ConnectionTest
}

// The work screen "Trace connection". Reads only once when pressed. Does no communication.
export function useTraceWork(context: DetailWorkContext): TraceWork | null {
  const { api, connectionId, target, object, active, kinds, kindList, brief } =
    context
  const [text, setText] = useState("")
  const [problem, setProblem] = useState("")
  const [asked, setAsked] = useState<Destination | null>(null)
  const askedText = asked && destinationText(asked, false)
  const slice = listedKind(kinds, kindList, ENDPOINT_SLICE)
  const read = useRead(
    asked
      ? async () => ({
          kind: "read" as const,
          readAt: Date.now(),
          trace: await readConnectionTrace(
            api,
            connectionId,
            { kind: slice.kind, error: slice.error },
            object,
            asked,
          ),
        })
      : null,
    {
      key: JSON.stringify([connectionId, uidOf(object), asked]),
      every: "press",
      // Do not read while waiting for the kind list, so that EndpointSlice is not shown as
      // "unreadable" without a reason.
      active: active && !slice.waiting,
    },
  )
  const test = useConnectionTest(context, asked?.host ?? "")
  if (!isSameKind(target.kind, POD_KIND)) return null
  return {
    title: "Trace connection",
    // A pasted destination can be pasted again at any time, so do not ask.
    dirty: false,
    stops: test.progress
      ? "The connection test is running in the container. Leaving stops it."
      : null,
    discard: () => {
      test.discard()
      // Also do not keep the text from before pressing, which may include credentials.
      setText("")
      setProblem("")
      // When reopened, do not show the previous result below an empty input.
      setAsked(null)
    },
    text,
    onTextChange: (next) => {
      setText(next)
      setProblem("")
    },
    onTrace: () => {
      const parsed = parseDestination(text)
      if ("problem" in parsed) return setProblem(parsed.problem)
      const { destination } = parsed
      setText(destinationText(destination, false))
      if (portOfDestination(destination) === null) return setProblem(NO_PORT)
      setProblem("")
      setAsked({ ...destination, path: "" })
      read.refresh()
    },
    problem,
    loading: read.loading || (asked !== null && active && slice.waiting),
    error: brief(read.error),
    trace:
      read.value && askedText !== null
        ? {
            ...read.value.trace,
            destination: askedText,
            readAt: read.value.readAt,
            outdated: text.trim() !== askedText,
          }
        : null,
    openRelated: context.openRelated,
    test,
  }
}
