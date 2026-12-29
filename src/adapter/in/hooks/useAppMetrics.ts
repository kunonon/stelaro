import { useMemo, useState } from "react"
import { sendAlways } from "@/adapter/in/hooks/held-refusals"
import { settleLimited } from "@/adapter/in/hooks/read-scoped"
import type { DetailContext } from "@/adapter/in/hooks/useDetailSections"
import { useMeasure } from "@/adapter/in/hooks/useMeasure"
import {
  annotatedSource,
  type MetricPod,
  type MetricsReading,
  metricPods,
  metricRows,
  podTemplateOf,
  portNumbers,
  type ScrapeSource,
} from "@/domain/app-metrics"
import { isRunning } from "@/domain/disk-usage"
import { record } from "@/domain/json"
import { declaredPorts, logContainers, uidOf } from "@/domain/overview"
import { parsePort } from "@/domain/port-forward"
import { isSameKind, POD_KIND } from "@/domain/resource"

interface PodMetrics extends MetricPod {
  before: MetricsReading | null
  now: MetricsReading | null
  error: string
}

interface Read {
  source: string
  pods: PodMetrics[]
  running: number
}

// Reads the metrics a Pod exposes, only when pressed. null for kinds whose logs cannot be read
// (kinds without Pods).
// On re-read, only the previous one is kept, showing the increase in between.
export function useAppMetrics({
  api,
  connectionId,
  target,
  object,
  podTable,
  podsError,
  brief,
  openTab,
}: DetailContext) {
  const isPod = isSameKind(target.kind, POD_KIND)
  const uid = uidOf(object)
  const slot = JSON.stringify([connectionId, uid])
  const reading = useMeasure<Read | null>(slot)
  // Number of Pods read
  const [progress, setProgress] = useState({ done: 0, total: 0 })
  const [typed, setTyped] = useState<{ slot: string } & Partial<ScrapeSource>>({
    slot,
  })
  // For workloads, look at the template's annotations and ports
  const template = isPod ? object : podTemplateOf(object)
  const annotated = useMemo(
    () => annotatedSource(record(record(template).metadata).annotations),
    [template],
  )
  const { busy, value } = reading.of("")
  const rows = useMemo(() => metricRows(value?.pods ?? []), [value])
  if (logContainers(object).length === 0) return null

  const own = typed.slot === slot ? typed : { slot }
  const port = own.port ?? annotated.port
  const path = own.path ?? annotated.path
  const number = parsePort(port)
  const found = isPod
    ? {
        pods: isRunning(object) ? [{ name: target.name, uid }] : [],
        running: 1,
      }
    : podTable && metricPods(podTable)
  const blocked = !found
    ? podsError
      ? `Could not read the pods: ${brief(podsError)}`
      : "The pods are still being read"
    : found.pods.length === 0
      ? isPod
        ? "This pod is not running"
        : "No pod is running"
      : number === null
        ? "Enter a port from 1 to 65535"
        : !path.startsWith("/")
          ? "The path must start with /"
          : annotated.https && port === annotated.port
            ? "The prometheus.io/scheme annotation says this port uses HTTPS, which cannot be read here"
            : null

  const read = () => {
    if (blocked !== null || !found || number === null) return
    const source = `${number}${path}`
    const earlier = value?.source === source ? value.pods : []
    const batch = {
      id: `metrics-${uid}-${Date.now()}`,
      label: `Read app metrics of ${target.name}, port ${number}`,
    }
    const { pods, running } = found
    reading.start("", async (signal) => {
      setProgress({ done: 0, total: pods.length })
      // Cancels and returns to the previous result without waiting for the sent request to finish
      const cancelled = new Promise<null>((resolve) =>
        signal.addEventListener("abort", () => resolve(null)),
      )
      const settling = settleLimited(
        pods.map((pod) => async (): Promise<PodMetrics> => {
          const last =
            earlier.find((entry) => entry.uid === pod.uid)?.now ?? null
          const outcome = await sendAlways("", () =>
            api.podAppMetrics(
              connectionId,
              {
                namespace: target.namespace ?? "",
                pod: pod.name,
                uid: pod.uid,
              },
              { port: number, path },
              batch,
            ),
          )
          setProgress(({ done, total }) => ({ done: done + 1, total }))
          return outcome.kind === "read"
            ? { ...pod, before: last, now: outcome, error: "" }
            : { ...pod, before: null, now: null, error: brief(outcome.error) }
        }),
        () => signal.aborted,
      )
      const results = await Promise.race([settling, cancelled])
      if (results === null) return value
      return {
        source,
        running,
        pods: results.flatMap((result) =>
          result.status === "fulfilled" ? result.value : [],
        ),
      }
    })
  }

  return {
    isPod,
    port,
    path,
    // Declared TCP ports
    ports: portNumbers(declaredPorts(template)),
    onChange: (change: Partial<ScrapeSource>) =>
      setTyped({ ...own, ...change }),
    blocked,
    busy: busy !== "",
    progress,
    read,
    cancel: () => reading.cancel(""),
    pods: value?.pods ?? null,
    running: value?.running ?? 0,
    rows,
    openOverview: () => openTab("overview"),
    refresh: undefined,
  }
}

export type AppMetricsValue = NonNullable<ReturnType<typeof useAppMetrics>>
