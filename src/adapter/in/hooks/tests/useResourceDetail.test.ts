import { act, cleanup, renderHook } from "@testing-library/react"
import { createElement, type ReactNode } from "react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { AUTO_REFRESH_MS } from "@/adapter/in/hooks/useAutoRefresh"
import {
  type RefreshMode,
  RefreshModeContext,
} from "@/adapter/in/hooks/useRefreshMode"
import { useResourceDetail } from "@/adapter/in/hooks/useResourceDetail"
import { podsForLogs } from "@/domain/overview"
import {
  PERSISTENT_VOLUME_CLAIM_KIND,
  type ResourceKind,
  type ResourceRef,
  type ResourceTable,
} from "@/domain/resource"

afterEach(() => {
  cleanup()
})

// A kind that has Pods under it and whose object and events this hook reads. The 6 kinds such as
// apps Deployments have their own events read by the Events tab hook (useWorkloadEvents), so they
// are not used here.
const DEPLOYMENTS: ResourceKind = {
  group: "argoproj.io",
  version: "v1alpha1",
  plural: "rollouts",
  kind: "Rollout",
  namespaced: true,
  label: "Rollouts",
}

const NODES: ResourceKind = {
  group: "",
  version: "v1",
  plural: "nodes",
  kind: "Node",
  namespaced: false,
  label: "Nodes",
}

const CONFIG_MAPS: ResourceKind = {
  group: "",
  version: "v1",
  plural: "configmaps",
  kind: "ConfigMap",
  namespaced: true,
  label: "ConfigMaps",
}

const PODS: ResourceKind = {
  group: "",
  version: "v1",
  plural: "pods",
  kind: "Pod",
  namespaced: true,
  label: "Pods",
}

const WEB: ResourceRef = { kind: DEPLOYMENTS, namespace: "shop", name: "web" }
const API: ResourceRef = { kind: DEPLOYMENTS, namespace: "shop", name: "api" }

// A Deployment with Pods under it. The version tells which response it is.
const deployment = (name: string, resourceVersion: string) => ({
  metadata: { name, namespace: "shop", uid: `uid-${name}`, resourceVersion },
  spec: {
    selector: { matchLabels: { app: name } },
    template: { spec: { containers: [{ name: "app" }] } },
  },
})

// Names of the Pods under it. null until read.
const podsOf = ({ podTable }: { podTable: ResourceTable | null }) =>
  podTable && podsForLogs(podTable)

const tableOf = (...names: string[]): ResourceTable => ({
  columns: ["Name"],
  rows: names.map((name) => ({
    key: name,
    name,
    namespace: "shop",
    cells: [name],
  })),
  truncated: false,
})

// Fake port that holds responses in call order and lets the test return them one at a time.
function fakeApi() {
  const calls: {
    what: string
    resolve: (value: never) => void
    reject: (cause: unknown) => void
  }[] = []
  const hold = <T>(what: string) =>
    new Promise<T>((resolve, reject) =>
      calls.push({ what, resolve: resolve as (value: never) => void, reject }),
    )
  const api = {
    getResource: (_connectionId: string, target: ResourceRef) =>
      hold<unknown>(`get ${target.name}`),
    listResources: (
      _connectionId: string,
      kind: ResourceKind,
      fieldSelector?: string,
      labelSelector?: string,
      namespace?: string,
    ) =>
      hold<ResourceTable>(
        `${kind.plural}${namespace ? ` in ${namespace}` : ""} ${labelSelector ?? fieldSelector}`,
      ),
  }
  // Answers the first of the calls not yet returned.
  const settle = async (
    what: string,
    outcome: { value: unknown } | { error: string },
  ) => {
    const index = calls.findIndex((call) => call.what === what)
    if (index < 0) throw new Error(`${what} has not been called`)
    const [call] = calls.splice(index, 1)
    await act(async () => {
      if ("value" in outcome) call.resolve(outcome.value as never)
      else call.reject(outcome.error)
    })
  }
  const pending = () => calls.map((call) => call.what)
  return { api, settle, pending }
}

// Opens a Deployment and advances until the object, its Pods and events are read.
async function openWeb() {
  const fake = fakeApi()
  const hook = renderHook(
    ({ target }) => useResourceDetail(fake.api, "c1", target),
    { initialProps: { target: WEB } },
  )
  await fake.settle("get web", { value: deployment("web", "1") })
  await fake.settle("pods in shop app=web", {
    value: tableOf("web-1", "web-2"),
  })
  await fake.settle("events in shop involvedObject.uid=uid-web", {
    value: tableOf("e1"),
  })
  return { ...fake, ...hook }
}

it("keeps the reason and reads neither Pods nor events when the object cannot be read", async () => {
  const { api, settle, pending } = fakeApi()
  const { result } = renderHook(() => useResourceDetail(api, "c1", WEB))
  expect(result.current.loading).toBe(true)

  await settle("get web", { error: "forbidden" })
  expect(result.current.error).toBe("Forbidden")
  expect(result.current.object).toBeNull()
  expect(result.current.loading).toBe(false)
  expect(pending()).toEqual([])
})

it("keeps the object and only the respective reasons when events or Pods cannot be read", async () => {
  const { api, settle } = fakeApi()
  const { result } = renderHook(() => useResourceDetail(api, "c1", WEB))
  await settle("get web", { value: deployment("web", "1") })

  await settle("events in shop involvedObject.uid=uid-web", {
    error: "events denied",
  })
  await settle("pods in shop app=web", { error: "pods denied" })
  expect(result.current.object).toEqual(deployment("web", "1"))
  expect(result.current.error).toBe("")
  expect(result.current.eventsError).toBe("events denied")
  expect(result.current.events).toBeNull()
  // Shown after "Cannot list pods: ...", so the first letter is not capitalized.
  expect(result.current.podsError).toBe("pods denied")
  expect(podsOf(result.current)).toBeNull()
})

it("for workloads that also show events of what is under them, does not read own events here, but reads the Pods under it", async () => {
  const { api, settle, pending } = fakeApi()
  const target: ResourceRef = {
    kind: { ...DEPLOYMENTS, group: "apps", kind: "Deployment" },
    namespace: "shop",
    name: "web",
  }
  const { result } = renderHook(() => useResourceDetail(api, "c1", target))

  await settle("get web", { value: deployment("web", "1") })
  await settle("pods in shop app=web", { value: tableOf("web-1") })
  act(() => result.current.reloadEvents())

  expect(pending()).toEqual([])
  expect(result.current.events).toBeNull()
  expect(podsOf(result.current)).not.toBeNull()
})

it("reads no Pods for kinds without Pods under them, and no events without a uid", async () => {
  const { api, settle, pending } = fakeApi()
  const target: ResourceRef = {
    kind: CONFIG_MAPS,
    namespace: "shop",
    name: "conf",
  }
  const { result } = renderHook(() => useResourceDetail(api, "c1", target))

  await settle("get conf", { value: { metadata: { name: "conf" }, data: {} } })
  expect(result.current.object).toEqual({
    metadata: { name: "conf" },
    data: {},
  })
  expect(pending()).toEqual([])
  expect(podsOf(result.current)).toBeNull()
  expect(result.current.events).toBeNull()
})

it("keeps the previous Pods and events during a re-read and until the new list arrives after it", async () => {
  const { result, settle } = await openWeb()
  expect(podsOf(result.current)).toEqual(["web-1", "web-2"])

  act(() => result.current.reload())
  expect(result.current.loading).toBe(true)
  expect(result.current.object).toEqual(deployment("web", "1"))

  await settle("get web", { value: deployment("web", "2") })
  expect(result.current.object).toEqual(deployment("web", "2"))
  expect(result.current.loading).toBe(false)
  // Returning it to empty would stop log following and remove the lines read.
  expect(podsOf(result.current)).toEqual(["web-1", "web-2"])
  expect(result.current.events).toEqual(tableOf("e1"))

  await settle("pods in shop app=web", { value: tableOf("web-3") })
  await settle("events in shop involvedObject.uid=uid-web", {
    value: tableOf("e2"),
  })
  expect(podsOf(result.current)).toEqual(["web-3"])
  expect(result.current.events).toEqual(tableOf("e2"))
})

it("does not keep the previous object's events when a re-read replaces it with a different one (other uid), even if new events cannot be read", async () => {
  const { result, settle } = await openWeb()

  act(() => result.current.showNew())
  const recreated = deployment("web", "2")
  recreated.metadata.uid = "uid-new"
  await settle("get web", { value: recreated })
  expect(result.current.object).toEqual(recreated)
  expect(result.current.events).toBeNull()

  await settle("events in shop involvedObject.uid=uid-new", {
    error: "events denied",
  })
  expect(result.current.events).toBeNull()
  expect(result.current.eventsError).toBe("events denied")
})

it("keeps the read contents and only holds the reason when a re-read fails, and clears it on the next success", async () => {
  const { result, settle } = await openWeb()

  act(() => result.current.reload())
  await settle("get web", { error: "timed out" })
  expect(result.current.error).toBe("Timed out")
  expect(result.current.loading).toBe(false)
  expect(result.current.object).toEqual(deployment("web", "1"))
  expect(podsOf(result.current)).toEqual(["web-1", "web-2"])
  expect(result.current.events).toEqual(tableOf("e1"))

  act(() => result.current.reload())
  // While re-reading, the previous reason is not shown. That the contents are still old is kept.
  expect(result.current.error).toBe("")
  expect(result.current.readFailed).toBe(true)
  await settle("get web", { value: deployment("web", "2") })
  expect(result.current.readFailed).toBe(false)
  expect(result.current.error).toBe("")
  expect(result.current.object).toEqual(deployment("web", "2"))
})

it("keeps the contents during the re-read when the same resource is passed again as a different object", async () => {
  const { result, rerender, settle } = await openWeb()

  rerender({ target: { ...WEB } })
  expect(result.current.loading).toBe(true)
  expect(result.current.object).toEqual(deployment("web", "1"))
  expect(podsOf(result.current)).toEqual(["web-1", "web-2"])
  await settle("get web", { value: deployment("web", "2") })
  expect(result.current.object).toEqual(deployment("web", "2"))
  expect(podsOf(result.current)).toEqual(["web-1", "web-2"])
})

it("replace swaps only the object and does not re-read", async () => {
  const { result, pending } = await openWeb()

  act(() => result.current.replace(deployment("web", "9")))
  expect(result.current.object).toEqual(deployment("web", "9"))
  expect(podsOf(result.current)).toEqual(["web-1", "web-2"])
  expect(result.current.events).toEqual(tableOf("e1"))
  expect(result.current.loading).toBe(false)
  expect(pending()).toEqual([])
})

it("does not carry over the previous contents when switching to another resource, and does not overwrite with late previous results", async () => {
  const { result, rerender, settle } = await openWeb()
  act(() => result.current.reload())

  rerender({ target: API })
  expect(result.current.object).toBeNull()
  expect(podsOf(result.current)).toBeNull()
  expect(result.current.events).toBeNull()

  await settle("get api", { value: deployment("api", "1") })
  // Results of a re-read requested before switching are discarded.
  await settle("get web", { value: deployment("web", "2") })
  expect(result.current.object).toEqual(deployment("api", "1"))
  await settle("pods in shop app=api", { value: tableOf("api-1") })
  expect(podsOf(result.current)).toEqual(["api-1"])
})

it("reads Pods and events under it within the target's namespace, and events of targets without a namespace from everywhere", async () => {
  const { pending } = await openWeb()
  expect(pending()).toEqual([])

  const fake = fakeApi()
  const node: ResourceRef = { kind: NODES, namespace: null, name: "n1" }
  renderHook(() => useResourceDetail(fake.api, "c1", node))
  await fake.settle("get n1", {
    value: { kind: "Node", metadata: { name: "n1", uid: "uid-n1" } },
  })
  // Events the kubelet emits on a Node do not have the Node's real uid, so only Node is filtered by
  // kind and name.
  expect(fake.pending()).toEqual([
    "events involvedObject.kind=Node,involvedObject.name=n1,involvedObject.namespace=",
  ])
})

it("reads Node events even without a uid, and filters by uid for another kind named Node", async () => {
  const fake = fakeApi()
  const node: ResourceRef = { kind: NODES, namespace: null, name: "n1" }
  const { result } = renderHook(() => useResourceDetail(fake.api, "c1", node))
  await fake.settle("get n1", { value: { metadata: { name: "n1" } } })
  await fake.settle(
    "events involvedObject.kind=Node,involvedObject.name=n1,involvedObject.namespace=",
    {
      value: tableOf("e1"),
    },
  )
  expect(result.current.events?.rows).toHaveLength(1)

  const custom: ResourceRef = {
    kind: { ...NODES, group: "example.com" },
    namespace: null,
    name: "n1",
  }
  const other = fakeApi()
  renderHook(() => useResourceDetail(other.api, "c1", custom))
  await other.settle("get n1", { value: { metadata: { uid: "uid-n1" } } })
  expect(other.pending()).toEqual(["events involvedObject.uid=uid-n1"])
})

it("filters events of a static Pod by the uid of the original Pod the kubelet uses", async () => {
  const fake = fakeApi()
  const pod: ResourceRef = { kind: PODS, namespace: "shop", name: "etcd-n1" }
  renderHook(() => useResourceDetail(fake.api, "c1", pod))
  await fake.settle("get etcd-n1", {
    value: {
      metadata: {
        uid: "uid-mirror",
        annotations: { "kubernetes.io/config.mirror": "uid-static" },
      },
    },
  })
  expect(fake.pending()).toEqual([
    "events in shop involvedObject.uid=uid-static",
  ])
})

it("holds the time the object was last read, unchanged when a re-read fails, and advances it on replacement with the saved resource", async () => {
  vi.useFakeTimers({ now: 1_000 })
  try {
    const { api, settle } = fakeApi()
    const { result } = renderHook(() => useResourceDetail(api, "c1", WEB))
    expect(result.current.readAt).toBeNull()
    vi.setSystemTime(2_000)
    await settle("get web", { value: deployment("web", "1") })
    expect(result.current.readAt).toBe(2_000)

    vi.setSystemTime(3_000)
    act(() => result.current.reload())
    await settle("get web", { error: "timed out" })
    expect(result.current.error).toBe("Timed out")
    expect(result.current.readAt).toBe(2_000)
    expect(result.current.readFailed).toBe(true)

    act(() => result.current.replace(deployment("web", "2")))
    expect(result.current.readAt).toBe(3_000)
    expect(result.current.readFailed).toBe(false)
  } finally {
    vi.useRealTimers()
  }
})

it("lists running Pods under it first", async () => {
  const { api, settle } = fakeApi()
  const { result } = renderHook(() => useResourceDetail(api, "c1", WEB))
  await settle("get web", { value: deployment("web", "1") })
  await settle("pods in shop app=web", {
    value: {
      columns: ["Name", "Ready", "Status"],
      rows: [
        ["web-a", "0/1", "Completed"],
        ["web-b", "1/1", "Running"],
      ].map(([name, ready, status]) => ({
        key: name,
        name,
        namespace: "shop",
        cells: [name, ready, status],
      })),
      truncated: false,
    },
  })
  expect(podsOf(result.current)).toEqual(["web-b", "web-a"])
})

it("reloadPods re-reads only the Pods under it without re-reading the object, and does nothing until the object is read", async () => {
  const fake = fakeApi()
  const { result } = renderHook(() => useResourceDetail(fake.api, "c1", WEB))
  act(() => void result.current.reloadPods())
  expect(fake.pending()).toEqual(["get web"])

  const { result: opened, settle, pending } = await openWeb()
  act(() => void opened.current.reloadPods())
  expect(pending()).toEqual(["pods in shop app=web"])
  await settle("pods in shop app=web", { value: tableOf("web-3") })
  expect(podsOf(opened.current)).toEqual(["web-3"])
  expect(opened.current.object).toEqual(deployment("web", "1"))
})

it("keeps the last requested list when reloadPods overlap, even if an earlier one arrives later", async () => {
  const { result, api } = await openWeb()
  // settle answers from the earliest request, so it is replaced to allow choosing the order of
  // answers.
  const answers: ((table: ResourceTable) => void)[] = []
  api.listResources = () =>
    new Promise<ResourceTable>((resolve) => answers.push(resolve))
  act(() => void result.current.reloadPods())
  act(() => void result.current.reloadPods())
  expect(answers).toHaveLength(2)

  await act(async () => answers[1](tableOf("web-new")))
  await act(async () => answers[0](tableOf("web-old")))
  expect(podsOf(result.current)).toEqual(["web-new"])
})

it("sets podsTruncated when the Pod list under it is cut off, and keeps the previous value during a re-read", async () => {
  const { result, settle } = await openWeb()
  expect(result.current.podsTruncated).toBe(false)

  act(() => void result.current.reloadPods())
  await settle("pods in shop app=web", {
    value: { ...tableOf("web-1", "web-2"), truncated: true },
  })
  expect(result.current.podsTruncated).toBe(true)

  // Previous values are kept during the object re-read and until the new list arrives.
  act(() => result.current.reload())
  await settle("get web", { value: deployment("web", "2") })
  expect(result.current.podsTruncated).toBe(true)
  await settle("pods in shop app=web", { value: tableOf("web-1") })
  expect(result.current.podsTruncated).toBe(false)
})

describe("re-reading while the overview is shown", () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })
  afterEach(() => {
    cleanup()
    vi.useRealTimers()
  })
  const tick = () => act(() => vi.advanceTimersByTimeAsync(AUTO_REFRESH_MS))

  // Opens a Deployment with live. If pods is passed, makes it the result of the first Pod list.
  async function openLive(
    pods: { value: unknown } | { error: string } = { value: tableOf("web-1") },
    wrapper?: (props: { children: ReactNode }) => ReactNode,
  ) {
    const fake = fakeApi()
    const hook = renderHook(
      ({ live }) => useResourceDetail(fake.api, "c1", WEB, live),
      { initialProps: { live: true }, wrapper },
    )
    await fake.settle("get web", { value: deployment("web", "1") })
    await fake.settle("pods in shop app=web", pods)
    await fake.settle("events in shop involvedObject.uid=uid-web", {
      value: tableOf("e1"),
    })
    return { ...fake, ...hook }
  }

  it("reads the object and Pods once each 10 seconds after each read finishes", async () => {
    const { result, settle, pending } = await openLive()
    await tick()
    expect(pending()).toEqual(["get web", "pods in shop app=web"])
    expect(result.current.loading).toBe(false)

    await settle("get web", { value: deployment("web", "2") })
    // Does not schedule the next until both finish reading.
    await tick()
    expect(pending()).toEqual(["pods in shop app=web"])
    await settle("pods in shop app=web", { value: tableOf("web-2") })
    expect(result.current.object).toEqual(deployment("web", "2"))
    expect(result.current.podTable).toEqual(tableOf("web-2"))

    // If the version is the same, keeps the same object.
    const { object } = result.current
    await tick()
    await settle("get web", { value: deployment("web", "2") })
    expect(result.current.object).toBe(object)
  })

  it("does not re-read the object on a refresh mode change, keeping the same object", async () => {
    let mode: RefreshMode = "auto"
    const { result, rerender, pending } = await openLive(
      undefined,
      ({ children }) =>
        createElement(RefreshModeContext.Provider, { value: mode }, children),
    )
    const { object } = result.current
    for (const next of ["60s", "paused"] as const) {
      mode = next
      rerender({ live: true })
      await tick()
      expect(pending()).toEqual([])
      expect(result.current.object).toBe(object)
    }

    // Restoring it starts only the re-reading that was stopped.
    mode = "auto"
    rerender({ live: true })
    await act(() => vi.advanceTimersByTimeAsync(0))
    expect(pending()).toEqual(["get web", "pods in shop app=web"])
    expect(result.current.object).toBe(object)
  })

  it("does not read while the overview is not shown, and reads right away on return", async () => {
    const { rerender, settle, pending } = await openLive()
    rerender({ live: false })
    await tick()
    await tick()
    expect(pending()).toEqual([])

    rerender({ live: true })
    expect(pending()).toEqual(["get web", "pods in shop app=web"])
    // Does not overlap with the previous schedule that was waiting.
    await settle("get web", { value: deployment("web", "2") })
    await settle("pods in shop app=web", { value: tableOf("web-1") })
    await tick()
    expect(pending()).toEqual(["get web", "pods in shop app=web"])
  })

  it("does not re-read a Secret object automatically", async () => {
    const fake = fakeApi()
    const secret: ResourceRef = {
      kind: { ...CONFIG_MAPS, plural: "secrets", kind: "Secret" },
      namespace: "shop",
      name: "token",
    }
    const { rerender } = renderHook(
      ({ live }) => useResourceDetail(fake.api, "c1", secret, live),
      { initialProps: { live: true } },
    )
    await fake.settle("get token", { value: { metadata: { name: "token" } } })
    await tick()
    rerender({ live: false })
    rerender({ live: true })
    await tick()
    expect(fake.pending()).toEqual([])
  })

  it("keeps the previous contents and holds the reason when a re-read fails, keeps reading, and clears the reason once read", async () => {
    const { result, settle, pending } = await openLive()
    await tick()
    await settle("get web", { error: 'deployments.apps "web" not found' })
    await settle("pods in shop app=web", { error: "timed out" })
    expect(result.current.refreshError).toBe('deployments.apps "web" not found')
    expect(result.current.readFailed).toBe(true)
    // Background failures are not shown as Refresh failures.
    expect(result.current.error).toBe("")
    expect(result.current.object).toEqual(deployment("web", "1"))
    expect(result.current.podsError).toBe("timed out")
    expect(result.current.podTable).toEqual(tableOf("web-1"))

    await tick()
    expect(pending()).toEqual(["get web", "pods in shop app=web"])
    await settle("get web", { value: deployment("web", "2") })
    await settle("pods in shop app=web", { value: tableOf("web-2") })
    expect(result.current.refreshError).toBe("")
    expect(result.current.readFailed).toBe(false)
    expect(result.current.podsError).toBe("")
  })

  it("does not automatically re-read a Pod list unreadable from the start, and includes it from the next round once reloadPods reads it", async () => {
    const { result, settle, pending } = await openLive({ error: "forbidden" })
    await tick()
    expect(pending()).toEqual(["get web"])
    await settle("get web", { value: deployment("web", "1") })
    expect(result.current.podsError).toBe("forbidden")

    act(() => void result.current.reloadPods())
    // While re-reading, returns to loading.
    expect(result.current.podsError).toBe("")
    await settle("pods in shop app=web", { value: tableOf("web-1") })
    await tick()
    expect(pending()).toEqual(["get web", "pods in shop app=web"])
  })

  it("does not re-read automatically if the first object is unreadable, and continues on a Refresh failure because there are previous contents", async () => {
    const fake = fakeApi()
    renderHook(() => useResourceDetail(fake.api, "c1", WEB, true))
    await fake.settle("get web", { error: "forbidden" })
    await tick()
    expect(fake.pending()).toEqual([])
    cleanup()

    const { result, settle } = await openLive()
    act(() => result.current.reload())
    await settle("get web", { error: "timed out" })
    expect(result.current.error).toBe("Timed out")
    await tick()
    await settle("get web", { error: "timed out" })
    // The same thing is not shown in two places.
    expect(result.current.error).toBe("Timed out")
    expect(result.current.refreshError).toBe("")
    await settle("pods in shop app=web", { value: tableOf("web-1") })
    await tick()
    await settle("get web", { value: deployment("web", "2") })
    expect(result.current.error).toBe("")
    expect(result.current.readFailed).toBe(false)
  })

  it("does not overwrite the saved object with the response of a re-read requested before the save", async () => {
    const { result, settle } = await openLive()
    await tick()
    act(() => result.current.replace(deployment("web", "9")))
    await settle("get web", { value: deployment("web", "2") })
    expect(result.current.object).toEqual(deployment("web", "9"))
    await settle("pods in shop app=web", { value: tableOf("web-1") })
    // From the next round, takes in the newest object again.
    await tick()
    await settle("get web", { value: deployment("web", "10") })
    expect(result.current.object).toEqual(deployment("web", "10"))
  })

  it("stops without taking it in when it became a different object of the same name, and takes it in and resumes when asked", async () => {
    const { result, settle, pending } = await openLive()
    const other = deployment("web", "20")
    other.metadata.uid = "uid-other"
    await tick()
    await settle("get web", { value: other })
    await settle("pods in shop app=web", { value: tableOf("web-1") })
    expect(result.current.recreated).toBe(true)
    expect(result.current.object).toEqual(deployment("web", "1"))
    await tick()
    expect(pending()).toEqual([])

    // Re-reads the user did not request (reconnect, container restart) do not replace it.
    act(() => result.current.reload())
    await settle("get web", { value: other })
    expect(result.current.recreated).toBe(true)
    expect(result.current.loading).toBe(false)
    expect(result.current.object).toEqual(deployment("web", "1"))

    act(() => result.current.showNew())
    await settle("get web", { value: other })
    expect(result.current.recreated).toBe(false)
    expect(result.current.object).toEqual(other)
    await settle("pods in shop app=web", { value: tableOf("web-1") })
    await tick()
    expect(pending()).toContain("get web")
  })

  it("clears the earlier failure when a different object is found after it was seen to be gone", async () => {
    const { result, settle } = await openLive()
    const other = deployment("web", "20")
    other.metadata.uid = "uid-other"
    await tick()
    await settle("get web", { error: "not found" })
    await settle("pods in shop app=web", { value: tableOf("web-1") })
    expect(result.current.refreshError).toBe("not found")
    await tick()
    await settle("get web", { value: other })
    expect(result.current.recreated).toBe(true)
    expect(result.current.refreshError).toBe("")
    expect(result.current.readFailed).toBe(false)
    // What is shown remains the contents read before.
    expect(result.current.object).toEqual(deployment("web", "1"))
  })

  it("reads events after the object for a Pod only while it is not ready", async () => {
    const fake = fakeApi()
    const target: ResourceRef = { kind: PODS, namespace: "shop", name: "p" }
    const pod = (resourceVersion: string, ready: string) => ({
      metadata: { name: "p", uid: "uid-p", resourceVersion },
      spec: { containers: [{ name: "app" }] },
      status: { conditions: [{ type: "Ready", status: ready }] },
    })
    const EVENTS = "events in shop involvedObject.uid=uid-p"
    const { result } = renderHook(() =>
      useResourceDetail(fake.api, "c1", target, true),
    )
    await fake.settle("get p", { value: pod("1", "False") })
    // Events never read are not read automatically.
    await fake.settle(EVENTS, { error: "denied" })
    await tick()
    await fake.settle("get p", { value: pod("2", "False") })
    expect(fake.pending()).toEqual([])

    act(() => result.current.reloadEvents())
    await fake.settle(EVENTS, { value: tableOf("e1") })
    await tick()
    await fake.settle("get p", { value: pod("2", "False") })
    expect(fake.pending()).toEqual([EVENTS])
    // Does not schedule the next until events finish reading.
    await tick()
    expect(fake.pending()).toEqual([EVENTS])
    await fake.settle(EVENTS, { error: "timed out" })
    // Keeps the previously read table, holds the reason too and reads in the next round.
    expect(result.current.events).toEqual(tableOf("e1"))
    expect(result.current.eventsError).toBe("timed out")
    await tick()
    await fake.settle("get p", { value: pod("3", "False") })
    await fake.settle(EVENTS, { value: tableOf("e2") })
    expect(result.current.events).toEqual(tableOf("e2"))
    expect(result.current.eventsError).toBe("")

    await tick()
    await fake.settle("get p", { value: pod("4", "True") })
    expect(fake.pending()).toEqual([])
  })

  it("reads events after the object for a Pending PVC too, and not once bound", async () => {
    const fake = fakeApi()
    const target: ResourceRef = {
      kind: PERSISTENT_VOLUME_CLAIM_KIND,
      namespace: "shop",
      name: "data",
    }
    const claim = (resourceVersion: string, phase: string) => ({
      metadata: { name: "data", uid: "uid-c", resourceVersion },
      status: { phase },
    })
    const EVENTS = "events in shop involvedObject.uid=uid-c"
    renderHook(() => useResourceDetail(fake.api, "c1", target, true))
    await fake.settle("get data", { value: claim("1", "Pending") })
    await fake.settle(EVENTS, { value: tableOf("e1") })
    await tick()
    await fake.settle("get data", { value: claim("1", "Pending") })
    await fake.settle(EVENTS, { value: tableOf("e2") })
    await tick()
    await fake.settle("get data", { value: claim("2", "Bound") })
    expect(fake.pending()).toEqual([])
  })

  it("reads only the object while the Pod list is not read, reads both without waiting on return, and waits if paused", async () => {
    for (const mode of ["auto", "paused"] as const) {
      const fake = fakeApi()
      const { rerender } = renderHook(
        ({ pods }) => useResourceDetail(fake.api, "c1", WEB, true, false, pods),
        {
          initialProps: { pods: false },
          wrapper: ({ children }: { children: ReactNode }) =>
            createElement(RefreshModeContext, { value: mode }, children),
        },
      )
      await fake.settle("get web", { value: deployment("web", "1") })
      await fake.settle("pods in shop app=web", { value: tableOf("web-1") })
      await fake.settle("events in shop involvedObject.uid=uid-web", {
        value: tableOf(),
      })
      await tick()
      if (mode === "auto") {
        expect(fake.pending()).toEqual(["get web"])
        await fake.settle("get web", { value: deployment("web", "2") })
      }
      rerender({ pods: true })
      expect(fake.pending()).toEqual(
        mode === "auto" ? ["get web", "pods in shop app=web"] : [],
      )
      cleanup()
    }
  })

  it("for a Node, reads the Pods placed on it from all namespaces", async () => {
    const fake = fakeApi()
    const node: ResourceRef = { kind: NODES, namespace: null, name: "n1" }
    const { result } = renderHook(() =>
      useResourceDetail(fake.api, "c1", node, true),
    )
    await fake.settle("get n1", {
      value: { apiVersion: "v1", kind: "Node", metadata: { name: "n1" } },
    })
    await fake.settle("pods spec.nodeName=n1", { value: tableOf("a", "b") })
    expect(result.current.podTable?.rows).toHaveLength(2)
  })
})

it("reloadEvents re-reads only events without touching the object, and clears the reason once read", async () => {
  const { result, settle, pending } = await openWeb()
  const { object } = result.current
  act(() => result.current.reloadEvents())
  await settle("events in shop involvedObject.uid=uid-web", {
    error: "timed out",
  })
  // Keeps the previously read table and holds the reason too.
  expect(result.current.eventsError).toBe("timed out")
  expect(result.current.events).toEqual(tableOf("e1"))
  act(() => result.current.reloadEvents())
  expect(pending()).toEqual(["events in shop involvedObject.uid=uid-web"])
  await settle("events in shop involvedObject.uid=uid-web", {
    value: tableOf("e2"),
  })
  expect(result.current.eventsError).toBe("")
  expect(result.current.events).toEqual(tableOf("e2"))
  expect(result.current.object).toBe(object)
})

describe("reading right now on request", () => {
  const next = deployment("web", "2")

  it("puts the read object into the UI and returns it, reading Pods too only when asked", async () => {
    const { result, settle, pending } = await openWeb()
    let read: Promise<unknown> = Promise.resolve()
    act(() => {
      read = result.current.refresh()
    })
    expect(result.current.loading).toBe(false)
    await settle("get web", { value: next })
    expect(await read).toBe(next)
    expect(result.current.object).toBe(next)
    expect(pending()).toEqual([])

    act(() => void result.current.refresh({ pods: true }))
    await settle("get web", { value: next })
    expect(pending()).toEqual(["pods in shop app=web"])
  })

  it("only returns it, without putting it into the UI, when recreated as a different object", async () => {
    const { result, settle } = await openWeb()
    const other = deployment("web", "20")
    other.metadata.uid = "uid-other"
    let read: Promise<unknown> = Promise.resolve()
    act(() => {
      read = result.current.refresh()
    })
    await settle("get web", { value: other })
    expect(await read).toBe(other)
    expect(result.current.recreated).toBe(true)
    expect(result.current.object).toEqual(deployment("web", "1"))
  })

  it("returns failures to the caller without changing the UI state", async () => {
    const { result, settle } = await openWeb()
    let read: Promise<unknown> = Promise.resolve()
    act(() => {
      read = result.current.refresh()
      read.catch(() => {})
    })
    await settle("get web", { error: "timed out" })
    await expect(read).rejects.toBe("timed out")
    expect(result.current.readFailed).toBe(false)
    expect(result.current.error).toBe("")
  })

  it("does not revert a new object to an old one when the response of an earlier request arrives later", async () => {
    const answers: ((object: unknown) => void)[] = []
    const api = {
      getResource: () =>
        new Promise<unknown>((resolve) => answers.push(resolve)),
      listResources: async () => tableOf(),
    }
    const { result } = renderHook(() => useResourceDetail(api, "c1", WEB))
    await act(async () => answers[0](deployment("web", "1")))
    act(() => void result.current.refresh())
    act(() => result.current.reload())
    act(() => void result.current.refresh())
    await act(async () => answers[3](deployment("web", "4")))
    await act(async () => answers[1](deployment("web", "2")))
    expect(result.current.object).toEqual(deployment("web", "4"))
    await act(async () => answers[2](deployment("web", "3")))
    expect(result.current.object).toEqual(deployment("web", "4"))
    expect(result.current.loading).toBe(false)
  })

  it("stops background re-reading while watching a change through", async () => {
    vi.useFakeTimers()
    try {
      const fake = fakeApi()
      const { rerender } = renderHook(
        ({ watched }) => useResourceDetail(fake.api, "c1", WEB, true, watched),
        { initialProps: { watched: true } },
      )
      await fake.settle("get web", { value: deployment("web", "1") })
      await fake.settle("pods in shop app=web", { value: tableOf("web-1") })
      await fake.settle("events in shop involvedObject.uid=uid-web", {
        value: tableOf(),
      })
      await act(() => vi.advanceTimersByTimeAsync(AUTO_REFRESH_MS))
      expect(fake.pending()).toEqual([])
      rerender({ watched: false })
      expect(fake.pending()).toContain("get web")
    } finally {
      cleanup()
      vi.useRealTimers()
    }
  })
})
