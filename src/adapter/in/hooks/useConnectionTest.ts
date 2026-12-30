import { useEffect, useRef, useState } from "react"
import { listedKind } from "@/adapter/in/hooks/listed-kind"
import { runOnce } from "@/adapter/in/hooks/run-once"
import { readEndpoints } from "@/adapter/in/hooks/service-backend"
import type { DetailWorkContext } from "@/adapter/in/hooks/useDetailWorks"
import { useRead } from "@/adapter/in/hooks/useRead"
import {
  clusterIpsOf,
  type PlannedCheck,
  planChecks,
  readCheck,
} from "@/domain/connection-test"
import { runningContainers } from "@/domain/disk-usage"
import { defaultContainerOf, podContainers, uidOf } from "@/domain/overview"
import { plural } from "@/domain/plural"
import { SERVICE_KIND } from "@/domain/resource"
import { type ServiceName, serviceNameOf } from "@/domain/run-locally"
import {
  addressesOfPort,
  ENDPOINT_SLICE,
  serviceOf,
} from "@/domain/service-endpoints"
import type { ServicePort } from "@/domain/service-ports"
import type { TestRow } from "@/domain/test-row"

export interface ConnectionTest {
  service: string
  onServiceChange: (text: string) => void
  // Why the written name cannot be read. Empty if none.
  problem: string
  onFind: () => void
  finding: boolean
  error: string
  // The read Service. Reverts to null when the written name changes.
  plan: {
    title: string
    ports: ServicePort[]
    port: number | null
    onPortChange: (port: number) => void
    containers: string[]
    container: string
    onContainerChange: (container: string) => void
    checks: PlannedCheck[]
    // Text on what cannot be tried and what could not be read
    notes: string[]
  } | null
  rows: TestRow[] | null
  // Done count. null if not running.
  progress: { done: number; total: number } | null
  stopping: boolean
  // Why it cannot be pressed. null if it can.
  blocked: string | null
  readOnly: boolean
  onRun: () => void
  onStop: () => void
  discard: () => void
}

const NOTHING = {
  // null until rewritten. Prefilled with the destination Service written in Trace.
  service: null as string | null,
  problem: "",
  asked: null as ServiceName | null,
  port: null as number | null,
  container: "",
  rows: null as TestRow[] | null,
  running: false,
  stopping: false,
}

// Actually tries from inside a Pod to the chosen Service. Only when pressed, runs one at a time in
// the order shown.
// host is the destination traced on the configuration. If it is a Service name, it is the initial
// value.
export function useConnectionTest(
  context: DetailWorkContext,
  host: string,
): ConnectionTest {
  const { api, connectionId, target, object, active, kinds, kindList, brief } =
    context
  const uid = uidOf(object)
  const slot = JSON.stringify([connectionId, uid])
  const [held, setHeld] = useState(slot)
  const [state, setState] = useState(NOTHING)
  if (held !== slot) {
    setHeld(slot)
    setState(NOTHING)
  }
  const change = (next: Partial<typeof NOTHING>) =>
    setState((now) => ({ ...now, ...next }))
  const namespace = target.namespace ?? ""
  // Do not suggest an external name such as example.com as a Service name
  const suggested =
    host.includes(".") && !host.split(".").includes("svc")
      ? null
      : serviceNameOf(host, namespace)
  const written =
    state.service ??
    (suggested
      ? suggested.namespace === namespace
        ? suggested.name
        : `${suggested.name}.${suggested.namespace}`
      : "")
  const { asked } = state
  const slice = listedKind(kinds, kindList, ENDPOINT_SLICE)
  const found = useRead(
    asked
      ? async () => {
          const service = await api.readObject(connectionId, {
            kind: SERVICE_KIND,
            ...asked,
          })
          if (service.kind === "refused")
            return service.code === 404
              ? {
                  ...service,
                  error: `There is no Service ${asked.name} in namespace ${asked.namespace}.`,
                }
              : service
          const parsed = serviceOf(service.object)
          const { slices, slicesError } = await readEndpoints(
            api,
            (_, send) => send(),
            connectionId,
            { kind: slice.kind, error: slice.error },
            parsed,
            { withPods: false },
          )
          return {
            kind: "read" as const,
            readAt: Date.now(),
            service: parsed,
            clusterIps: clusterIpsOf(service.object),
            slices,
            slicesError,
          }
        }
      : null,
    {
      key: JSON.stringify([connectionId, uid, asked]),
      every: "press",
      active: active && !slice.waiting,
    },
  )

  const current = useRef<AbortController | null>(null)
  // biome-ignore lint/correctness/useExhaustiveDependencies: when replaced by something else, stop as when unmounted
  useEffect(
    () => () => {
      current.current?.abort()
      current.current = null
    },
    [slot],
  )

  const read = found.value
  // The status list is in name order, so use the order written in the spec. Those added by Debug
  // come later.
  const running = runningContainers(object)
  const containers = podContainers(object)
    .map(({ name }) => name)
    .filter((name) => running.includes(name))
  const container =
    [state.container, defaultContainerOf(object)].find((name) =>
      containers.includes(name),
    ) ??
    containers[0] ??
    ""
  const ports =
    read?.service.ports.filter(({ protocol }) => protocol === "TCP") ?? []
  const port =
    ports.find((entry) => entry.port === state.port) ?? ports[0] ?? null
  const planned =
    read &&
    planChecks(
      read.service,
      read.clusterIps,
      port,
      port && read.slices ? addressesOfPort(port, read.slices.items) : [],
    )
  const notes = read
    ? [
        ...(read.service.externalName !== null
          ? [
              `This Service points to the external name ${read.service.externalName}. Only the name is tested.`,
            ]
          : port === null
            ? ["This Service has no TCP port. Only the name is tested."]
            : []),
        ...(read.slicesError
          ? [
              `The pods behind the Service could not be read, so they are not tested: ${brief(read.slicesError)}`,
            ]
          : read.slices?.truncated
            ? ["Not all endpoints were read, so some pods are missing here."]
            : port &&
                planned?.checks.every(({ key }) => !key.startsWith("pod "))
              ? ["The Service has no pod address on this port."]
              : []),
        ...(planned?.note ? [planned.note] : []),
      ]
    : []

  const run = async () => {
    if (!planned || !read || blocked !== null) return
    const controller = new AbortController()
    const { signal } = controller
    current.current = controller
    const put = (key: string, next: Partial<TestRow>) => {
      if (current.current !== controller) return
      setState((now) => ({
        ...now,
        rows:
          now.rows?.map((row) =>
            row.key === key ? { ...row, ...next } : row,
          ) ?? null,
      }))
    }
    change({
      running: true,
      stopping: false,
      rows: planned.checks.map(({ key, step, to }) => ({
        key,
        step,
        to,
        state: "waiting",
        result: "",
        ms: null,
        evidence: [],
      })),
    })
    const batch = {
      id: `connection test ${uid} ${Date.now()}`,
      label: `Test ${plural(planned.checks.length, "connection")} from pod ${target.name}`,
    }
    for (const check of planned.checks) {
      if (signal.aborted) {
        put(check.key, { state: "notRun", result: "Not run" })
        continue
      }
      put(check.key, { state: "running" })
      const outcome = await runOnce(signal, () =>
        api.testConnection(
          connectionId,
          { namespace, pod: target.name, uid, container },
          check.check,
          batch,
          signal,
        ),
      )
      const result = readCheck(check, outcome, read.clusterIps)
      put(check.key, {
        ...result,
        evidence: result.evidence.map((line) => brief(line)),
      })
    }
    if (current.current !== controller) return
    current.current = null
    change({ running: false, stopping: false })
  }

  const blocked = state.running
    ? "The test is running"
    : container === ""
      ? "No container of this pod is running"
      : null
  const done = state.rows?.filter(
    ({ state }) => state !== "waiting" && state !== "running",
  ).length
  return {
    service: written,
    onServiceChange: (service) =>
      change({ service, problem: "", asked: null, rows: null }),
    problem: state.problem,
    onFind: () => {
      const name = serviceNameOf(written.trim(), namespace)
      const label = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?$/
      if (!name || !label.test(name.name) || !label.test(name.namespace))
        return change({
          problem: "Enter the name of a Service, such as api or api.shop.",
        })
      change({
        service: written,
        problem: "",
        asked: { namespace: name.namespace, name: name.name },
        port: null,
        rows: null,
      })
      found.refresh()
    },
    finding: found.loading || (asked !== null && active && slice.waiting),
    error: brief(found.error),
    plan:
      read && planned && asked
        ? {
            title: `Service ${asked.namespace}/${asked.name}`,
            ports,
            port: port?.port ?? null,
            onPortChange: (port) => change({ port, rows: null }),
            containers,
            container,
            onContainerChange: (container) => change({ container, rows: null }),
            checks: planned.checks,
            notes,
          }
        : null,
    rows: state.rows,
    progress: state.running
      ? { done: done ?? 0, total: state.rows?.length ?? 0 }
      : null,
    stopping: state.stopping,
    blocked,
    readOnly: context.readOnly,
    onRun: () => void run(),
    onStop: () => {
      if (!current.current) return
      change({ stopping: true })
      current.current.abort()
    },
    discard: () => {
      current.current?.abort()
      current.current = null
      setState(NOTHING)
    },
  }
}
