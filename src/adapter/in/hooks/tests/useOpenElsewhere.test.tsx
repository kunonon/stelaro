import { act, renderHook } from "@testing-library/react"
import type { ReactNode } from "react"
import { expect, it, vi } from "vitest"
import type { Place, TabKinds } from "@/adapter/in/hooks/place"
import {
  type ConnectedCluster,
  ConnectedTabsContext,
} from "@/adapter/in/hooks/useConnectedTabs"
import { useOpenElsewhere } from "@/adapter/in/hooks/useOpenElsewhere"
import {
  APPLICATION_KIND,
  POD_KIND,
  RESOURCE_KINDS,
  type ResourceRef,
} from "@/domain/resource"
import { READ_ONLY } from "@/domain/write-access"
import type { ReadOutcome } from "@/port/cluster-api"

type Answer = ReadOutcome<{ object: unknown }>
const found: Answer = { kind: "read", readAt: 1, object: {} }
const refused = (code: number | null, error = "refused"): Answer => ({
  kind: "refused",
  code,
  error,
  retryable: false,
})

const tab = (id: string, change: Partial<ConnectedCluster> = {}) => ({
  id,
  name: id,
  access: READ_ONLY,
  connectionId: `c-${id}`,
  signIn: false,
  ...change,
})
const READ = { unread: false, error: "", failed: [] }
const LIST: Place = {
  view: "list",
  search: "kind=Pod namespace=shop web ",
  kind: POD_KIND,
  detail: null,
}
const withDetail = (target: Partial<ResourceRef> = {}): Place => ({
  ...LIST,
  detail: {
    target: { kind: POD_KIND, namespace: "shop", name: "web", ...target },
    tab: "yaml",
  },
})

function setup(
  place: Place,
  answer: (target: ResourceRef) => Answer | Promise<Answer>,
  {
    tabs = [tab("dev"), tab("staging")],
    kinds = { kinds: RESOURCE_KINDS, kindList: READ, note: null },
  }: { tabs?: ConnectedCluster[]; kinds?: TabKinds | null } = {},
) {
  const readObject = vi.fn(async (_: string, target: ResourceRef) =>
    answer(target),
  )
  const onOpen = vi.fn()
  const shown = { tabs, live: true }
  const wrapper = ({ children }: { children: ReactNode }) => (
    <ConnectedTabsContext value={shown.tabs}>{children}</ConnectedTabsContext>
  )
  const view = renderHook(
    () =>
      useOpenElsewhere(
        { readObject },
        {
          connectionId: "c-dev",
          place,
          kindsOf: () => kinds,
          live: shown.live,
          onOpen,
        },
      ),
    { wrapper },
  )
  return {
    ...view,
    readObject,
    onOpen,
    shown,
    open: () => act(async () => view.result.current.onOpen()),
  }
}

it("preselects the only other tab, and passes the same place without a notice when the object and namespace exist", async () => {
  const { open, onOpen, readObject } = setup(withDetail(), () => found)
  await open()
  expect(
    readObject.mock.calls.map(([id, { kind, name }]) => [id, kind.kind, name]),
  ).toEqual([
    ["c-staging", "Namespace", "shop"],
    ["c-staging", "Pod", "web"],
  ])
  expect(onOpen).toHaveBeenCalledWith("staging", withDetail(), null)
})

it("adds that the namespace is missing on the other side when passing only the list", async () => {
  const { open, onOpen } = setup(LIST, () => refused(404))
  await open()
  expect(onOpen).toHaveBeenCalledWith("staging", LIST, {
    text: "There is no namespace shop in staging.",
    offersAllNamespaces: true,
  })
})

it("passes the list without opening details and adds that the object is missing when it does not exist", async () => {
  const { open, onOpen } = setup(withDetail(), ({ kind }) =>
    kind.kind === "Pod" ? refused(404) : found,
  )
  await open()
  expect(onOpen).toHaveBeenCalledWith("staging", LIST, {
    text: "There is no Pod web in namespace shop in staging.",
    offersAllNamespaces: false,
  })
})

it("does not also write that the object is missing when the namespace is missing", async () => {
  const { open, onOpen } = setup(withDetail(), () => refused(404))
  await open()
  expect(onOpen.mock.calls[0][1].detail).toBeNull()
  expect(onOpen.mock.calls[0][2].text).toBe(
    "There is no namespace shop in staging.",
  )
})

it("does not say the namespace is missing when permission does not allow checking it", async () => {
  const { open, onOpen } = setup(LIST, () => refused(403, "forbidden"))
  await open()
  expect(onOpen.mock.calls[0][2]).toEqual({
    text: "Could not check whether the namespace shop exists in staging: forbidden",
    offersAllNamespaces: false,
  })
})

it("opens as is and lets the detail pane show the reason when the object is unreadable for a reason other than 404", async () => {
  const { open, onOpen } = setup(withDetail(), ({ kind }) =>
    kind.kind === "Pod" ? refused(403) : found,
  )
  await open()
  expect(onOpen).toHaveBeenCalledWith("staging", withDetail(), null)
})

const APP = {
  ...withDetail({ kind: APPLICATION_KIND }),
  search: "kind=Application ",
  kind: APPLICATION_KIND,
}

it("passes the list without reading the object when the other side does not serve that kind", async () => {
  const { open, onOpen, readObject } = setup(APP, () => found)
  await open()
  expect(readObject).not.toHaveBeenCalled()
  expect(onOpen).toHaveBeenCalledWith(
    "staging",
    { ...APP, detail: null },
    {
      text: "staging does not serve Application (argoproj.io).",
      offersAllNamespaces: false,
    },
  )
})

it("also reports when the other side does not serve that kind when passing only the list", async () => {
  // There is a kind with the same name in another group.
  const other = { ...APPLICATION_KIND, group: "app.k8s.io" }
  const { open, onOpen } = setup({ ...APP, detail: null }, () => found, {
    kinds: { kinds: [...RESOURCE_KINDS, other], kindList: READ, note: null },
  })
  await open()
  expect(onOpen).toHaveBeenCalledWith(
    "staging",
    { ...APP, detail: null },
    {
      text: "staging does not serve Application (argoproj.io).",
      offersAllNamespaces: false,
    },
  )
})

it("reads and opens with the other side's version when its preferred version differs", async () => {
  const newer = { ...APPLICATION_KIND, version: "v2" }
  const { open, onOpen, readObject } = setup(APP, () => found, {
    kinds: { kinds: [newer], kindList: READ, note: null },
  })
  await open()
  expect(readObject.mock.calls[1][1].kind).toBe(newer)
  expect(onOpen.mock.calls[0][1].detail.target.kind).toBe(newer)
})

it("opens with the original version without deciding it is missing when the other side's group has not been read", async () => {
  const { open, onOpen } = setup(
    APP,
    ({ kind }) => (kind.kind === "Application" ? refused(404) : found),
    {
      kinds: {
        kinds: RESOURCE_KINDS,
        kindList: {
          ...READ,
          failed: [{ groupVersion: "argoproj.io/v1alpha1", reason: "503" }],
        },
        note: "",
      },
    },
  )
  await open()
  expect(onOpen).toHaveBeenCalledWith("staging", APP, null)
})

it("moves to a tab that requires sign-in without sending anything", async () => {
  const { open, onOpen, readObject } = setup(withDetail(), () => found, {
    tabs: [tab("dev"), tab("staging", { signIn: true })],
  })
  await open()
  expect(readObject).not.toHaveBeenCalled()
  expect(onOpen).toHaveBeenCalledWith("staging", withDetail(), null)
})

it.each([
  [
    "Cancel is clicked",
    (view: ReturnType<typeof setup>) => view.result.current.onCancel(),
  ],
  [
    "the pane is closed",
    (view: ReturnType<typeof setup>) => {
      view.shown.live = false
      view.rerender()
    },
  ],
  [
    "the chosen tab is closed",
    (view: ReturnType<typeof setup>) => {
      view.shown.tabs = [tab("dev")]
      view.rerender()
    },
  ],
])(
  "does not switch tabs on a late result when %s during the check",
  async (_, leave) => {
    let answer = (_: Answer) => {}
    const view = setup(
      LIST,
      () =>
        new Promise<Answer>((resolve) => {
          answer = resolve
        }),
    )
    await view.open()
    expect(view.result.current.checking).toBe(true)
    act(() => leave(view))
    expect(view.result.current.checking).toBe(false)
    await act(async () => answer(found))
    expect(view.onOpen).not.toHaveBeenCalled()
  },
)

it("cannot open until one is chosen when there are two or more other tabs", async () => {
  const view = setup(LIST, () => found, {
    tabs: [tab("dev"), tab("staging"), tab("prod")],
  })
  expect(view.result.current.blocked).toBe("Select a connected tab first")
  act(() => view.result.current.onTabChange("prod"))
  await view.open()
  expect(view.onOpen).toHaveBeenCalledWith("prod", LIST, null)
})
