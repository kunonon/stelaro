import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react"
import { afterEach, expect, it, vi } from "vitest"
import { App } from "@/adapter/in/App"
import { REMEMBER_DELAY_MS } from "@/adapter/in/hooks/useRememberPlace"
import { SESSION_SAVE_DELAY_MS } from "@/adapter/in/hooks/useSession"
import {
  fakeApi,
  fakeSettings,
  openCluster,
} from "@/adapter/in/tests/fake-cluster-api"
import { fakeDesktopApi } from "@/adapter/in/tests/fake-desktop-api"
import { RefusedError } from "@/domain/refused"
import { DEFAULT_SETTINGS, type Settings } from "@/domain/settings"
import type { ClusterApi } from "@/port/cluster-api"

// The terminal (xterm.js) and Monaco do not work in jsdom, so they are replaced with the parts in
// fake-ui.tsx.
vi.mock("@/adapter/in/ui/terminal", () => import("@/adapter/in/tests/fake-ui"))
vi.mock(
  "@/adapter/in/ui/code-editor",
  () => import("@/adapter/in/tests/fake-ui"),
)

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

const box = () =>
  screen.getByRole<HTMLInputElement>("combobox", { name: "Search resources" })
const type = (value: string) => fireEvent.change(box(), { target: { value } })

// Settings from a previous run that ended with this search left in the dev tab.
const restored = (search: string, view: "list" | "map" = "list"): Settings => ({
  ...DEFAULT_SETTINGS,
  tabs: [
    {
      target: {
        source: { kind: "default" },
        context: "dev",
        fingerprint: "fp-dev",
        awsProfile: null,
      },
      search,
      view,
    },
  ],
  activeTab: 0,
})

function renderRestored(search: string, view?: "list" | "map") {
  const fake = fakeApi()
  const listContexts = fake.api.listContexts
  fake.api.listContexts = async (...args) => {
    const found = await listContexts(...args)
    return {
      ...found,
      contexts: found.contexts.map((context) => ({
        ...context,
        fingerprint: `fp-${context.name}`,
      })),
    }
  }
  const store = fakeSettings(async () => restored(search, view))
  render(
    <App
      api={fake.api}
      desktop={fakeDesktopApi().desktop}
      settingsStore={store.store}
    />,
  )
  return fake
}

// Lists read without a namespace among those read (a list URL is "connection:plural").
const unscoped = (listed: string[]) =>
  listed.filter(
    (entry) => !entry.includes("/") && !entry.endsWith(":namespaces"),
  )

it.each([
  ["kind=Pod namespace=default ", ["default/pods"]],
  [
    "kind=Pod (namespace=default OR namespace=kube-system) ",
    ["default/pods", "kube-system/pods"],
  ],
])(
  "starting with a remembered %s never reads all namespaces and reads only the written namespace",
  async (search, urls) => {
    const fake = renderRestored(search)

    await screen.findAllByRole("cell", { name: "pods-1" })
    expect(box().value).toBe(search)
    expect(unscoped(fake.listed)).toEqual([])
    for (const url of urls)
      expect(fake.listed.some((entry) => entry.endsWith(`:${url}`))).toBe(true)
  },
)

it("even starting with a remembered search without a kind, searches only within the written namespace", async () => {
  const fake = renderRestored("namespace=default pods")

  await screen.findByRole("cell", { name: "pods-1" })
  await waitFor(() =>
    expect(
      fake.listed.some((entry) => entry.endsWith(":default/services")),
    ).toBe(true),
  )
  // Kinds without namespaces such as Node do not match namespace= with name conditions alone, so
  // they are not read.
  expect(unscoped(fake.listed)).toEqual([])
})

it("remembers typed search and view in the tab, but not kubectl commands with tokens", async () => {
  const fake = fakeApi()
  const store = fakeSettings()
  await openCluster(fake.api, store.store)
  // There is a 1-second wait each before remembering in the tab and before saving to settings. Do
  // not wait in real time.
  // Do not advance more than needed, so the list auto-refresh (every 10 seconds) does not start.
  vi.useFakeTimers()
  const settle = async () => {
    await act(() => vi.advanceTimersByTimeAsync(REMEMBER_DELAY_MS))
    await act(() => vi.advanceTimersByTimeAsync(SESSION_SAVE_DELAY_MS))
  }
  const search = () => store.saved[store.saved.length - 1]?.tabs[0]?.search
  const view = () => store.saved[store.saved.length - 1]?.tabs[0]?.view

  fireEvent.click(screen.getByRole("button", { name: "Cluster Map" }))
  await settle()
  expect(view()).toBe("map")
  fireEvent.click(screen.getByRole("button", { name: "Pods" }))
  await settle()
  expect(view()).toBe("list")

  type("kind=Pod namespace=kube-system ")
  await settle()
  expect(search()).toBe("kind=Pod namespace=kube-system ")

  const before = fake.listed.length
  type("kubectl --token=abc123 get pod web-0")
  await settle()
  expect(search()).toBe("kind=Pod namespace=kube-system ")
  expect(JSON.stringify(store.saved)).not.toContain("abc123")
  expect(fake.listed.length).toBe(before)

  // Even text taken as a search rather than a command is not remembered if it contains a token.
  type("web --token=abc123")
  await settle()
  expect(JSON.stringify(store.saved)).not.toContain("abc123")
})

it("saves a search under a name and recalls it from the candidates of an empty search box", async () => {
  const fake = fakeApi()
  const store = fakeSettings()
  await openCluster(fake.api, store.store)
  const saved = () => store.saved[store.saved.length - 1]?.savedSearches

  fireEvent.focus(box())
  type("kind=Pod pods")
  fireEvent.click(screen.getByRole("option", { name: "Save this search…" }))
  const panel = screen.getByRole("region", { name: "Saved searches" })
  const name = within(panel).getByRole("textbox", { name: "Name" })
  expect(document.activeElement).toBe(name)
  fireEvent.change(name, { target: { value: "my pods" } })
  fireEvent.click(within(panel).getByRole("button", { name: "Save" }))

  await waitFor(() =>
    expect(saved()).toEqual([{ name: "my pods", query: "kind=Pod pods" }]),
  )
  expect(screen.queryByRole("region", { name: "Saved searches" })).toBeNull()
  expect(document.activeElement).toBe(box())

  type("")
  fireEvent.focus(box())
  fireEvent.click(await screen.findByRole("option", { name: "my pods" }))
  expect(box().value).toBe("kind=Pod pods ")

  // Return to a search without conditions and delete in the management box.
  type("")
  fireEvent.click(
    await screen.findByRole("option", { name: "Manage saved searches…" }),
  )
  fireEvent.click(screen.getByRole("button", { name: "Delete my pods" }))
  await waitFor(() => expect(saved()).toEqual([]))
  expect(document.activeElement).toBe(
    screen.getByRole("button", { name: "Close" }),
  )
})

it("pinning a kind from the list ⋯ puts it at the top left, and the heading remembers being collapsed", async () => {
  const fake = fakeApi()
  const store = fakeSettings()
  await openCluster(fake.api, store.store)
  const latest = () => store.saved[store.saved.length - 1]
  const kinds = () => screen.getByRole("navigation", { name: "Resource kinds" })

  const more = screen.getByRole("button", { name: "More" })
  more.focus()
  fireEvent.click(more)
  fireEvent.click(await screen.findByRole("menuitem", { name: "Pin Pods" }))

  await waitFor(() => expect(latest()?.pinnedKinds).toEqual(["/pods"]))
  const pinned = within(kinds()).getByRole("button", { name: "Pinned" })
  expect(pinned.getAttribute("aria-expanded")).toBe("true")
  expect(
    within(kinds()).getByRole("button", { name: "Pods pin actions" }),
  ).toBeTruthy()

  fireEvent.click(pinned)
  await waitFor(() => expect(latest()?.collapsedCategories).toEqual(["pinned"]))
  expect(
    within(kinds()).queryByRole("button", { name: "Pods pin actions" }),
  ).toBeNull()
})

it("after typing an unknown kind, re-reads the cluster's kinds only once", async () => {
  const fake = fakeApi()
  const listKinds = vi.fn(fake.api.listKinds)
  fake.api.listKinds = listKinds
  await openCluster(fake.api)
  await waitFor(() => expect(listKinds).toHaveBeenCalledTimes(1))

  type("kind=Widget ")
  await waitFor(() => expect(listKinds).toHaveBeenCalledTimes(2))
  type("kind=Pod ")
  type("kind=Widget ")
  expect(await screen.findByText(/^No kind named "Widget"\./)).toBeTruthy()
  expect(listKinds).toHaveBeenCalledTimes(2)
})

it("shows saved label and annotation columns, reading only the selected keys for annotations", async () => {
  const fake = fakeApi()
  const asked: (readonly string[] | undefined)[] = []
  const listResources: ClusterApi["listResources"] = fake.api.listResources
  fake.api.listResources = async (...args) => {
    const table = await listResources(...args)
    if (args[1].kind !== "Pod") return table
    asked.push(args[5])
    return {
      ...table,
      rows: table.rows.map((row) => ({
        ...row,
        object: {
          metadata: {
            labels: { "app.kubernetes.io/name": "web" },
            annotations: { "team/owner": "infra" },
          },
        },
      })),
    }
  }
  const store = fakeSettings(async () => ({
    ...DEFAULT_SETTINGS,
    columns: {
      "/v1/pods": [
        "Name",
        "label:app.kubernetes.io/name",
        "annotation:team/owner",
      ],
    },
  }))
  await openCluster(fake.api, store.store)

  await screen.findByRole("cell", { name: "infra" })
  expect(screen.getByRole("cell", { name: "web" })).toBeTruthy()
  expect(
    screen.getAllByRole("columnheader").map((header) => header.textContent),
  ).toEqual(["Name", "name", "owner"].map((n) => expect.stringContaining(n)))
  expect(asked[asked.length - 1]).toContain("metadata/annotations/team~1owner")

  // Can narrow by column name.
  type("kind=Pod annotation:team/owner=infra")
  expect(screen.getByRole("cell", { name: "pods-1" })).toBeTruthy()
  type("kind=Pod annotation:team/owner=none")
  expect(screen.queryByRole("cell", { name: "pods-1" })).toBeNull()
})

it("starting with a remembered CRD search waits until kinds are read without reading another kind's list", async () => {
  const fake = fakeApi()
  const listKinds = fake.api.listKinds
  let discover = () => {}
  const gate = new Promise<void>((resolve) => {
    discover = resolve
  })
  fake.api.listKinds = async (...args) => {
    await gate
    const found = await listKinds(...args)
    return {
      ...found,
      kinds: [
        ...found.kinds,
        {
          group: "example.com",
          version: "v1",
          plural: "widgets",
          kind: "Widget",
          namespaced: true,
          shortNames: [],
        },
      ],
    }
  }
  const listContexts = fake.api.listContexts
  fake.api.listContexts = async (...args) => {
    const found = await listContexts(...args)
    return {
      ...found,
      contexts: found.contexts.map((context) => ({
        ...context,
        fingerprint: `fp-${context.name}`,
      })),
    }
  }
  const store = fakeSettings(async () =>
    restored("kind=Widget namespace=default "),
  )
  render(
    <App
      api={fake.api}
      desktop={fakeDesktopApi().desktop}
      settingsStore={store.store}
    />,
  )

  expect(
    await screen.findByText(/No kind named "Widget" yet\. Still checking/),
  ).toBeTruthy()
  expect(fake.listed.filter((entry) => entry.endsWith("pods"))).toEqual([])

  await act(async () => discover())
  expect(await screen.findByRole("cell", { name: "widgets-1" })).toBeTruthy()
  expect(fake.listed.filter((entry) => entry.endsWith("pods"))).toEqual([])
})

it("on a connection that cannot list Namespaces, remembers those with readable rows and offers them as Used before", async () => {
  const fake = fakeApi()
  fake.api.listNamespaces = async () => ({
    kind: "rejected",
    error: "namespaces is forbidden",
    retryable: false,
  })
  const store = fakeSettings()
  await openCluster(fake.api, store.store)

  fireEvent.focus(box())
  type("kind=Pod namespace=team-a ")
  await waitFor(
    () =>
      expect(
        store.saved[store.saved.length - 1]?.clusters[0]?.namespaces,
      ).toContain("team-a"),
    { timeout: 3000 },
  )

  type("kind=Pod namespace=")
  const listbox = screen.getByRole("listbox", { name: "Search suggestions" })
  await waitFor(() =>
    expect(within(listbox).getByText("Used before")).toBeTruthy(),
  )
})

it("if the viewed kind vanishes from the cluster, keeps the rows and reports it", async () => {
  const fake = fakeApi()
  const listKinds = fake.api.listKinds
  let served = true
  fake.api.listKinds = async (...args) => {
    const found = await listKinds(...args)
    const widget = {
      group: "example.com",
      version: "v1",
      plural: "widgets",
      kind: "Widget",
      namespaced: true,
      shortNames: [],
    }
    return served ? { ...found, kinds: [...found.kinds, widget] } : found
  }
  await openCluster(fake.api)
  fireEvent.click(await screen.findByRole("button", { name: "Widget" }))
  await screen.findByRole("cell", { name: "widgets-1" })

  served = false
  fireEvent.click(screen.getByRole("button", { name: "Reload kinds" }))
  expect(
    await screen.findByText("This kind is no longer served by the cluster."),
  ).toBeTruthy()
  expect(screen.getByRole("cell", { name: "widgets-1" })).toBeTruthy()
})

it("Add label column… in Display adds labels and annotations found on rows as columns and saves them", async () => {
  const fake = fakeApi()
  const listResources = fake.api.listResources
  fake.api.listResources = async (...args) => {
    const table = await listResources(...args)
    if (args[1].kind !== "Pod") return table
    return {
      ...table,
      rows: table.rows.map((row) => ({
        ...row,
        object: { metadata: { labels: { app: "web" } } },
      })),
    }
  }
  const listPage = vi.fn(async () => ({
    table: {
      columns: ["Name"],
      rows: [
        {
          key: "a",
          name: "a",
          namespace: "default",
          cells: ["a"],
          object: {
            metadata: {
              annotations: {
                "team/owner": "infra",
                "kubectl.kubernetes.io/last-applied-configuration": "{}",
              },
            },
          },
        },
      ],
      truncated: false,
    },
    next: "more",
  }))
  fake.api.listPage = listPage
  const store = fakeSettings()
  await openCluster(fake.api, store.store)
  const columns = () => store.saved[store.saved.length - 1]?.columns["/v1/pods"]

  fireEvent.click(screen.getByRole("button", { name: "Display" }))
  fireEvent.click(
    await screen.findByRole("button", { name: "Add label column…" }),
  )
  const labels = screen.getByRole("list", { name: "Label keys" })
  fireEvent.click(within(labels).getByRole("button", { name: /^app/ }))
  await waitFor(() => expect(columns()).toContain("label:app"))
  expect(screen.getByRole("cell", { name: "web" })).toBeTruthy()

  fireEvent.click(screen.getByRole("button", { name: "Read annotation keys" }))
  const annotations = await screen.findByRole("list", {
    name: "Annotation keys",
  })
  expect(
    within(annotations)
      .getAllByRole("button")
      .map((button) => button.textContent),
  ).toEqual(["team/owner1"])
  expect(screen.getByText(/in the first 500 items/)).toBeTruthy()
  fireEvent.click(within(annotations).getByRole("button"))
  await waitFor(() => expect(columns()).toContain("annotation:team/owner"))
})

it("a tab that was viewing the map starts on the map next time too", async () => {
  renderRestored("kind=Pod ", "map")
  expect(
    await screen.findByRole("region", { name: "Cluster Map" }),
  ).toBeTruthy()
})

it("even if one narrowed namespace is rejected, shows annotation keys of readable ones with the rejection reason", async () => {
  const fake = fakeApi()
  fake.api.listPage = async (_connection, _kind, { namespace }) => {
    if (namespace === "kube-system")
      throw new RefusedError(403, "pods is forbidden")
    return {
      table: {
        columns: ["Name"],
        rows: [
          {
            key: "a",
            name: "a",
            namespace: "default",
            cells: ["a"],
            object: { metadata: { annotations: { "team/owner": "infra" } } },
          },
        ],
        truncated: false,
      },
      next: "more",
    }
  }
  await openCluster(fake.api)
  fireEvent.focus(box())
  type("kind=Pod (namespace=default OR namespace=kube-system) ")
  await waitFor(() =>
    expect(
      fake.listed.some((entry) => entry.endsWith(":kube-system/pods")),
    ).toBe(true),
  )
  await screen.findAllByRole("cell", { name: "pods-1" })

  fireEvent.click(screen.getByRole("button", { name: "Display" }))
  fireEvent.click(
    await screen.findByRole("button", { name: "Add label column…" }),
  )
  fireEvent.click(screen.getByRole("button", { name: "Read annotation keys" }))
  const keys = await screen.findByRole("list", { name: "Annotation keys" })
  expect(within(keys).getByRole("button").textContent).toBe("team/owner1")
  expect(
    screen.getByText(
      /^Could not read the annotations in kube-system: .*forbidden/,
    ),
  ).toBeTruthy()
  expect(
    screen.getByText(
      "Annotations found in the first 500 items of each namespace.",
    ),
  ).toBeTruthy()
})

it("a namespace opened from the field on a rejected list is also remembered once rows are read", async () => {
  const fake = fakeApi()
  const listResources = fake.api.listResources
  fake.api.listResources = async (...args) => {
    if (args[1].kind === "Service" && args[4] === undefined)
      throw new RefusedError(403, "services is forbidden")
    return listResources(...args)
  }
  fake.api.listNamespaces = async () => ({
    kind: "rejected",
    error: "namespaces is forbidden",
    retryable: false,
  })
  const store = fakeSettings()
  await openCluster(fake.api, store.store)
  // Do not enter the search box (entering it would read the Namespace list there).
  type("kind=Service ")
  const name = await screen.findByRole("textbox", { name: "Namespace name" })
  fireEvent.change(name, { target: { value: "team-a" } })
  fireEvent.click(screen.getByRole("button", { name: "Open namespace" }))
  await waitFor(
    () =>
      expect(
        store.saved[store.saved.length - 1]?.clusters[0]?.namespaces,
      ).toEqual(["team-a"]),
    { timeout: 3000 },
  )
})

it("when the cluster's kinds cannot be read, does not say a kind is unknown but why it could not be checked", async () => {
  const fake = fakeApi()
  const listKinds = fake.api.listKinds
  fake.api.listKinds = async (...args) => ({
    ...(await listKinds(...args)),
    failed: [{ groupVersion: "example.com/v1", reason: "timed out" }],
  })
  await openCluster(fake.api)
  type("kind=Widget ")
  expect(
    await screen.findByText(
      'Could not check the cluster for the kind "Widget": could not read example.com/v1 (timed out).',
    ),
  ).toBeTruthy()

  fake.api.listKinds = async () => {
    throw new Error("connection refused")
  }
  fireEvent.click(screen.getByRole("button", { name: "Reload kinds" }))
  expect(
    await screen.findByText(
      /^Could not check the cluster for the kind "Widget": .*connection refused/,
    ),
  ).toBeTruthy()
  expect(screen.queryByText(/No kind named/)).toBeNull()
})
