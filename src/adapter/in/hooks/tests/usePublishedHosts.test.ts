import { act, cleanup, renderHook } from "@testing-library/react"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { usePublishedHosts } from "@/adapter/in/hooks/usePublishedHosts"
import { GATEWAY_KINDS } from "@/domain/gateway-api"
import { RESOURCE_KINDS, type ResourceKind } from "@/domain/resource"

beforeEach(() => {
  vi.useFakeTimers()
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

const READ = { unread: false, error: "", failed: [] }
const table = (objects: unknown[], truncated = false) => ({
  kind: "read",
  readAt: 1,
  table: {
    columns: [],
    truncated,
    rows: objects.map((object) => ({ object })),
  },
})
const refused = (code: number, error: string) => ({
  kind: "refused",
  code,
  error,
  retryable: code >= 500,
})
const ingress = {
  metadata: { name: "web", namespace: "shop" },
  spec: { rules: [{ host: "a.example.com" }] },
}
const route = {
  metadata: { name: "api", namespace: "shop" },
  spec: { parentRefs: [{ name: "gw" }] },
}
const gateway = {
  metadata: { name: "gw", namespace: "shop" },
  spec: {
    listeners: [
      { name: "http", port: 80, protocol: "HTTP", hostname: "b.example.com" },
    ],
  },
}

type Props = Parameters<typeof usePublishedHosts>[0]
function render(answers: Record<string, unknown>, props: Partial<Props> = {}) {
  const reads: string[] = []
  const api = {
    readObjects: async (
      _: string,
      { plural }: ResourceKind,
      { namespace }: { namespace?: string },
    ) => {
      reads.push(namespace ? `${namespace}/${plural}` : plural)
      return answers[plural] ?? table([])
    },
  } as unknown as Props["api"]
  const initialProps: Props = {
    api,
    connectionId: "c1",
    active: true,
    scope: null,
    reloads: 0,
    kinds: [...RESOURCE_KINDS, ...GATEWAY_KINDS],
    kindList: READ,
    brief: (reason) => reason,
    ...props,
  }
  const hook = renderHook(usePublishedHosts, { initialProps })
  return {
    ...hook,
    rerender: (next: Partial<Props>) =>
      hook.rerender({ ...initialProps, ...next }),
    take: () => reads.splice(0).sort(),
  }
}
const settle = (ms = 0) => act(() => vi.advanceTimersByTimeAsync(ms))
const ALL = ["gateways", "httproutes", "ingresses", "listenersets", "services"]

it("reads 5 lists only once when opened, and does not re-read until asked", async () => {
  const { result, take, rerender } = render({
    ingresses: table([ingress]),
    httproutes: table([route]),
    gateways: table([gateway]),
  })
  expect(result.current.hosts).toBeNull()
  await settle()
  expect(take()).toEqual(ALL)
  expect(result.current.hosts?.map(({ host }) => host)).toEqual([
    "a.example.com",
    "b.example.com",
  ])
  expect(result.current).toMatchObject({
    partial: false,
    loading: false,
    notes: [],
  })

  await settle(120_000)
  expect(take()).toEqual([])
  act(() => result.current.refresh())
  await settle()
  expect(take()).toEqual(ALL)
  // Reconnects and changes in this tab.
  rerender({ reloads: 1 })
  await settle()
  expect(take()).toEqual(ALL)
  // What was requested while hidden is read when shown.
  rerender({ reloads: 2, active: false })
  await settle()
  expect(take()).toEqual([])
  rerender({ reloads: 2, active: true })
  await settle()
  expect(take()).toEqual(ALL)
})

it("clears the previous rows when the scope changes, and reads only with that namespace's URL", async () => {
  const { result, take, rerender } = render({ ingresses: table([ingress]) })
  await settle()
  take()
  rerender({ scope: "shop" })
  expect(result.current.hosts).toBeNull()
  await settle()
  expect(take()).toEqual(ALL.map((plural) => `shop/${plural}`))
})

it("reports that it is not read when an HTTPRoute has a parent Gateway outside the scope", async () => {
  const outside = {
    ...route,
    spec: { parentRefs: [{ name: "gw", namespace: "infra" }] },
  }
  const { result } = render({ httproutes: table([outside]) }, { scope: "shop" })
  await settle()
  expect(result.current).toMatchObject({
    // Nothing was unreadable.
    partial: false,
    notes: [
      {
        tone: "muted",
        text: "Gateways outside shop are not loaded, so some hosts, addresses, and links are missing.",
      },
    ],
  })
})

it("does not blame a Gateway outside the scope when a ListenerSet within the scope is unreadable", async () => {
  const inside = {
    ...route,
    spec: { parentRefs: [{ kind: "ListenerSet", name: "extra" }] },
  }
  const { result } = render(
    {
      httproutes: table([inside]),
      listenersets: refused(403, "listenersets is forbidden"),
    },
    { scope: "shop" },
  )
  await settle()
  expect(result.current.hosts?.[0].addresses).toEqual(["Not read"])
  expect(result.current.notes.map(({ id }) => id)).toEqual(["refused"])
})

it("does not request those kinds, and shows no notice, on a cluster without Gateway API", async () => {
  const { result, take } = render(
    { ingresses: table([ingress]) },
    { kinds: RESOURCE_KINDS },
  )
  await settle()
  expect(take()).toEqual(["ingresses", "services"])
  expect(result.current.hosts).toHaveLength(1)
  expect(result.current.notes).toEqual([])
})

it("waits until the list of kinds is read, and reports that HTTPRoutes may be missing if it cannot be read", async () => {
  const { result, rerender } = render(
    { ingresses: table([ingress]) },
    { kinds: RESOURCE_KINDS, kindList: { ...READ, unread: true } },
  )
  await settle()
  expect(result.current.hosts).toBeNull()
  rerender({
    kinds: RESOURCE_KINDS,
    kindList: {
      ...READ,
      failed: [
        { groupVersion: "gateway.networking.k8s.io/v1", reason: "timed out" },
      ],
    },
  })
  await settle()
  expect(result.current.hosts).toHaveLength(1)
  expect(result.current.notes.map(({ text }) => text)).toEqual([
    "Could not check for Gateway API, so hosts of HTTPRoutes may be missing: timed out",
  ])
})

it("shows other rows even with unreadable kinds, and reports refused and failed kinds separately", async () => {
  const { result } = render({
    ingresses: table([ingress], true),
    httproutes: table([route]),
    gateways: refused(403, "gateways is forbidden"),
    services: refused(500, "server error"),
  })
  await settle()
  expect(result.current.hosts?.map(({ host }) => host)).toEqual([
    "a.example.com",
    "host not read",
  ])
  expect(result.current.partial).toBe(true)
  expect(result.current.notes).toEqual([
    {
      id: "Services",
      tone: "failed",
      text: "Could not read Services: server error",
    },
    {
      id: "refused",
      tone: "muted",
      text: "Not allowed to list Gateways. Not retried automatically. Use Refresh to try again. The cluster said: gateways is forbidden You may still have access to a single namespace.",
    },
    {
      id: "Ingresses-capped",
      tone: "warning",
      text: "Only the first 5,000 Ingresses were read. Some Ingresses are not shown.",
    },
  ])
})
