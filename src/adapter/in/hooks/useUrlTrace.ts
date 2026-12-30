import { useEffect, useState } from "react"
import { listedKind } from "@/adapter/in/hooks/listed-kind"
import { readUrlTrace } from "@/adapter/in/hooks/read-url-trace"
import type { KindListState } from "@/adapter/in/hooks/useManagedBy"
import { useRead } from "@/adapter/in/hooks/useRead"
import { destinationText, parseDestination } from "@/domain/destination"
import {
  GATEWAY_KIND,
  HTTP_ROUTE_KIND,
  LISTENER_SET_KIND,
} from "@/domain/gateway-api"
import type { ResourceKind } from "@/domain/resource"
import { ENDPOINT_SLICE } from "@/domain/service-endpoints"
import type { TraceUrl } from "@/domain/url-trace"
import type { ClusterApi } from "@/port/cluster-api"

const NOT_HTTP = "Only http and https URLs can be traced."

// The URL with credentials, query and fragment discarded. If it cannot be traced, returns the
// reason in problem.
// text is the characters after discarding. It is also returned when rejecting a scheme that could
// be read as a destination.
function urlOf(
  written: string,
): { url: TraceUrl; text: string } | { problem: string; text?: string } {
  const parsed = parseDestination(written)
  if ("problem" in parsed) return parsed
  const { scheme, host, port, path } = parsed.destination
  const text = destinationText(parsed.destination, true)
  if (scheme !== "" && scheme !== "http" && scheme !== "https")
    return { problem: NOT_HTTP, text }
  return {
    url: {
      scheme,
      host: host.replace(/\.$/, ""),
      port,
      // An @ after the port is written as %40 by request, so restore it before comparing with the
      // rule's path.
      path: path.replace(/%40/g, "@") || "/",
    },
    text,
  }
}

// The "Trace URL" tool. url is the initial URL passed from a route row (if present, read on open).
// Reads only once when pressed. Does no communication.
export function useUrlTrace(
  api: Pick<ClusterApi, "readObject" | "readObjects" | "readCertificate">,
  connectionId: string,
  {
    url: initial,
    kinds,
    kindList,
    namespaces,
    active,
    brief,
  }: {
    url: string
    kinds: readonly ResourceKind[]
    kindList: KindListState
    // The range read instead when all namespaces cannot be read.
    namespaces: readonly string[]
    active: boolean
    brief: (reason: string) => string
  },
) {
  const [text, setText] = useState(initial)
  const [problem, setProblem] = useState("")
  const [asked, setAsked] = useState<{ url: TraceUrl; text: string } | null>(
    null,
  )
  const wanted = {
    slice: listedKind(kinds, kindList, ENDPOINT_SLICE),
    route: listedKind(kinds, kindList, HTTP_ROUTE_KIND),
    gateway: listedKind(kinds, kindList, GATEWAY_KIND),
    listenerSet: listedKind(kinds, kindList, LISTENER_SET_KIND),
  }
  // Do not read while waiting for the kind list, so that the range read is not mistaken for "none".
  const waiting = Object.values(wanted).some((kind) => kind.waiting)
  const read = useRead(
    asked
      ? async () => ({
          kind: "read" as const,
          readAt: Date.now(),
          trace: await readUrlTrace(
            api,
            connectionId,
            wanted,
            asked.url,
            namespaces,
          ),
        })
      : null,
    {
      key: JSON.stringify([connectionId, asked?.url]),
      every: "press",
      active: active && !waiting,
    },
  )
  const trace = (written: string) => {
    const parsed = urlOf(written)
    if (parsed.text !== undefined) setText(parsed.text)
    if ("problem" in parsed) return setProblem(parsed.problem)
    setProblem("")
    setAsked(parsed)
    read.refresh()
  }
  // When opened by pressing Trace on a row, do not make the user press it again.
  // biome-ignore lint/correctness/useExhaustiveDependencies: only once on open
  useEffect(() => {
    if (initial) trace(initial)
  }, [])
  return {
    text,
    onTextChange: (next: string) => {
      setText(next)
      setProblem("")
    },
    onTrace: () => trace(text),
    problem,
    loading: read.loading || (asked !== null && active && waiting),
    error: brief(read.error),
    result:
      read.value && asked
        ? {
            ...read.value.trace,
            url: asked.text,
            readAt: read.value.readAt,
            outdated: text.trim() !== asked.text,
          }
        : null,
  }
}

export type UrlTraceValue = ReturnType<typeof useUrlTrace>
