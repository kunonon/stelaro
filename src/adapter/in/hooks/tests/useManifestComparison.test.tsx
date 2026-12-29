import { act, renderHook } from "@testing-library/react"
import type { ReactNode } from "react"
import { expect, it, vi } from "vitest"
import {
  type ConnectedCluster,
  ConnectedTabsContext,
} from "@/adapter/in/hooks/useConnectedTabs"
import { useManifestComparison } from "@/adapter/in/hooks/useManifestComparison"
import { RefusedError } from "@/domain/refused"
import {
  RESOURCE_KINDS,
  type ResourceRef,
  SERVICE_KIND,
} from "@/domain/resource"
import { READ_ONLY } from "@/domain/write-access"

const SECRET_KIND = RESOURCE_KINDS.find(({ kind }) => kind === "Secret")
if (!SECRET_KIND) throw new Error("the Secret is missing")

const tab = (id: string, signIn = false): ConnectedCluster => ({
  id,
  name: id,
  access: READ_ONLY,
  connectionId: `c-${id}`,
  signIn,
})
const service = (port: number, clusterIP: string) => ({
  apiVersion: "v1",
  kind: "Service",
  metadata: { name: "web", namespace: "shop", uid: clusterIP },
  spec: { clusterIP, ports: [{ port }] },
})

function setup({
  target = { kind: SERVICE_KIND, namespace: "shop", name: "web" },
  object = service(80, "10.0.0.1") as unknown,
  other = async () => service(81, "10.0.0.2") as unknown,
  served = async () =>
    [] as { name: string; kind: string; namespaced: boolean }[] | null,
  tabs = [tab("dev"), tab("staging")],
}: {
  target?: ResourceRef
  object?: unknown
  other?: () => Promise<unknown>
  served?: () => Promise<
    { name: string; kind: string; namespaced: boolean }[] | null
  >
  tabs?: ConnectedCluster[]
} = {}) {
  const getResource = vi.fn((_: string, __: ResourceRef) => other())
  const listApiResources = vi.fn(served)
  const refresh = vi.fn(async () => object)
  const shown = { tabs }
  const wrapper = ({ children }: { children: ReactNode }) => (
    <ConnectedTabsContext value={shown.tabs}>{children}</ConnectedTabsContext>
  )
  const view = renderHook(
    () =>
      useManifestComparison(
        { getResource, listApiResources },
        { connectionId: "c-dev", target, object, refresh, unsaved: false },
      ),
    { wrapper },
  )
  const current = () => {
    const { view: shown } = view.result.current
    if (!shown) throw new Error("not open")
    return shown
  }
  act(() => view.result.current.menu[0].select())
  return {
    ...view,
    current,
    getResource,
    listApiResources,
    refresh,
    shown,
    compare: () => act(async () => current().onCompare()),
  }
}

it("reads nothing on open, and on Compare re-reads both and compares them without the fields the cluster added", async () => {
  const { current, compare, getResource, refresh } = setup()
  expect(current()).toMatchObject({
    tabId: "staging",
    namespace: "shop",
    name: "web",
    blocked: null,
    result: null,
  })
  expect(getResource).not.toHaveBeenCalled()
  await compare()
  expect(refresh).toHaveBeenCalledTimes(1)
  expect(getResource).toHaveBeenCalledWith("c-staging", {
    kind: SERVICE_KIND,
    namespace: "shop",
    name: "web",
  })
  const { result } = current()
  expect(result?.before).toContain("port: 80")
  expect(result?.after).toContain("port: 81")
  expect(result?.before).not.toContain("clusterIP")
  expect(result?.removed).toEqual(["metadata.uid", "spec.clusterIP"])
  expect(result?.names).toEqual({
    own: "web in shop on dev",
    other: "web in shop on staging",
  })
  act(() => current().onAll(true))
  expect(current().result?.after).toContain("clusterIP: 10.0.0.2")
  expect(current().result?.removed).toEqual([])
})

it("does not put Secret values in the result", async () => {
  const secret = (value: string) => ({
    apiVersion: "v1",
    kind: "Secret",
    metadata: { name: "db" },
    data: { password: value },
  })
  const { current, compare } = setup({
    target: { kind: SECRET_KIND, namespace: "shop", name: "db" },
    object: secret("bWluZQ=="),
    other: async () => secret("dGhlaXJz"),
  })
  await compare()
  act(() => current().onAll(true))
  expect(current().result?.keys).toEqual([
    { name: "password", state: "different" },
  ])
  const written = JSON.stringify(current())
  expect(written).not.toContain("bWluZQ==")
  expect(written).not.toContain("dGhlaXJz")
})

it("does not compare with the same object in the same tab, and can compare with another namespace", async () => {
  const { current, compare, getResource } = setup({ tabs: [tab("dev")] })
  expect(current().tabId).toBe("dev")
  expect(current().blocked).toBe("This is the same resource")
  await compare()
  expect(getResource).not.toHaveBeenCalled()
  act(() => current().onNamespace("shop-2"))
  expect(current().blocked).toBeNull()
  await compare()
  expect(current().result?.names).toEqual({
    own: "web in shop",
    other: "web in shop-2",
  })
})

const refuse = (code: number | null, reason: string) => async () => {
  throw new RefusedError(code, reason)
}
it.each([
  [
    "it does not exist",
    refuse(404, "not found"),
    "There is no Service web in namespace shop in staging.",
  ],
  [
    "there is no permission",
    refuse(403, "forbidden"),
    "Not allowed to read Service web in namespace shop in staging: forbidden",
  ],
  [
    "authentication is refused",
    refuse(401, "Unauthorized"),
    "Sign in and reconnect in the tab staging.",
  ],
  [
    "the version does not exist",
    refuse(null, "404 page not found"),
    "staging does not serve v1 Service.",
  ],
])(
  "distinguishes the reason the other side cannot be read: %s",
  async (_, other, expected) => {
    const { current, compare } = setup({ other, served: async () => null })
    await compare()
    expect(current().problem).toBe(expected)
    expect(current().result).toBeNull()
  },
)

it("shows the reason as is when the version exists but cannot be read", async () => {
  const { current, compare, listApiResources } = setup({
    other: refuse(null, "timed out"),
    served: async () => [
      { name: "services", kind: "Service", namespaced: true },
    ],
  })
  await compare()
  expect(listApiResources).toHaveBeenCalledWith("c-staging", "v1")
  expect(current().problem).toBe(
    "Could not read Service web in namespace shop in staging: timed out",
  )
})

it("does not send to a tab that requires sign-in, and when the tab is closed clears the result and asks to choose again", async () => {
  const signedOut = setup({ tabs: [tab("dev"), tab("staging", true)] })
  await signedOut.compare()
  expect(signedOut.getResource).not.toHaveBeenCalled()
  expect(signedOut.current().problem).toBe(
    "Sign in and reconnect in the tab staging.",
  )

  const { current, compare, shown, rerender } = setup()
  await compare()
  expect(current().result).not.toBeNull()
  shown.tabs = [tab("dev")]
  rerender()
  expect(current().result).toBeNull()
  expect(current().blocked).toBe("Select a connected tab first")
})

it("discards the previous target's result when another target is chosen while reading", async () => {
  let answer = (_: unknown) => {}
  const { current, compare } = setup({
    other: () =>
      new Promise((resolve) => {
        answer = resolve
      }),
  })
  await compare()
  expect(current().comparing).toBe(true)
  act(() => current().onName("other"))
  expect(current().comparing).toBe(false)
  await act(async () => answer(service(81, "10.0.0.2")))
  expect(current().result).toBeNull()
})
