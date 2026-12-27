import {
  act,
  cleanup,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react"
import { afterEach, expect, it, vi } from "vitest"
import { fakeApi, openCluster } from "@/adapter/in/tests/fake-cluster-api"
import { fakeDesktopApi } from "@/adapter/in/tests/fake-desktop-api"
import { pickCluster } from "@/adapter/in/tests/pick-cluster"
import { RESOURCE_KINDS } from "@/domain/resource"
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
  vi.unstubAllGlobals()
})

const uid = (at: number) => `00000000-0000-4000-8000-00000000000${at}`

// Makes the Pod list 3 rows, pods-0 to pods-2. The uid of the detail body matches the row key.
// Adding a name to gone makes that Pod's body fail with the same 404 text as the API server.
function threePods() {
  const fake = fakeApi()
  const { api, listed } = fake
  const gone = new Set<string>()
  // Pods shown in the list. Changing the contents makes them appear or disappear on the next read.
  const indexes = [0, 1, 2]
  const { listResources, getResource } = api
  api.listResources = async (...args) => {
    const table = await listResources(...args)
    const [connectionId, kind, fieldSelector, labelSelector, namespace] = args
    const at = namespace ?? "shop"
    if (kind.kind !== "Pod" || fieldSelector || labelSelector || !connectionId)
      return table
    return {
      ...table,
      columns: ["Namespace", "Name", "Status"],
      rows: indexes.map((index) => ({
        key: uid(index),
        name: `pods-${index}`,
        namespace: at,
        cells: [at, `pods-${index}`, index === 1 ? "a|b" : "Running"],
      })),
    }
  }
  api.getResource = async (connectionId, target) => {
    if (gone.has(target.name)) throw `pods "${target.name}" not found`
    const body = (await getResource(connectionId, target)) as {
      metadata: { uid: string }
    }
    const at = /^pods-(\d)$/.exec(target.name)?.[1]
    if (at) body.metadata.uid = uid(Number(at))
    return body
  }
  return { ...fake, listed, gone, indexes }
}

const open = async (api: ClusterApi, desktop = fakeDesktopApi()) => {
  await openCluster(api, undefined, desktop.desktop)
  return desktop
}

const rowOf = (name: string) => {
  const row = screen.getByRole("cell", { name }).closest("tr")
  if (!row) throw new Error("no rows")
  return row
}
const pane = () => screen.getByRole("dialog")
const title = () => pane().querySelector("h2")?.textContent
const selectedTab = () =>
  within(pane()).getByRole("tab", { selected: true }).textContent
const key = (element: Element, key: string, init: object = {}) =>
  fireEvent.keyDown(element, { key, ...init })
const press = (name: string) =>
  fireEvent.click(screen.getByRole("button", { name }))
const closePane = async () => {
  press("Close")
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
}
const menuOf = async (name: string) => {
  fireEvent.contextMenu(screen.getByRole("cell", { name }))
  return screen.findByRole("menu")
}
const choose = async (name: string | RegExp) => {
  fireEvent.click(await screen.findByRole("menuitem", { name }))
  await waitFor(() => expect(screen.queryByRole("menu")).toBeNull())
  await act(async () => {})
}
const moreMenu = async () => {
  const trigger = screen.getByRole("button", { name: "More" })
  trigger.focus()
  fireEvent.click(trigger)
  return screen.findByRole("menu")
}

it("pressing L, E, Y or P on a focused row opens details on that tab; held or modified keys are ignored", async () => {
  const { api } = threePods()
  await open(api)

  key(rowOf("pods-0"), "l", { repeat: true })
  key(rowOf("pods-0"), "l", { ctrlKey: true })
  expect(screen.queryByRole("dialog")).toBeNull()

  for (const [pressed, tab] of [
    ["l", "Logs"],
    ["e", "Events"],
    ["y", "YAML"],
    ["p", "Ports"],
  ]) {
    const row = rowOf("pods-0")
    row.focus()
    key(row, pressed)
    await screen.findByRole("dialog")
    await waitFor(() => expect(selectedTab()).toBe(tab))
    await closePane()
    // Closing returns to the original row.
    await waitFor(() => expect(document.activeElement).toBe(rowOf("pods-0")))
  }
})

it("keys for tabs the kind lacks do nothing and are not in the right-click menu", async () => {
  const { api } = threePods()
  await open(api)
  press("Services")
  const row = await screen.findByRole("cell", { name: "services-1" })

  key(row.closest("tr") as Element, "l")
  key(row.closest("tr") as Element, "t")
  expect(screen.queryByRole("dialog")).toBeNull()

  const menu = await menuOf("services-1")
  expect(
    within(menu)
      .getAllByRole("menuitem")
      .map((item) => item.textContent),
  ).toEqual([
    "Open details",
    "Open EventsE",
    "Open YAMLY",
    "Open PortsP",
    "Copy name",
    "Copy namespace/name",
    "Copy reference",
    "Show resources in kube-system",
  ])
})

it("copies name, namespace/name and reference from the row menu and shows Copied", async () => {
  const { api } = threePods()
  const { clipboard } = await open(api)

  await menuOf("pods-0")
  await choose("Copy name")
  expect(clipboard.text).toBe("pods-0")
  expect(screen.getByText("Copied")).toBeTruthy()

  await menuOf("pods-0")
  await choose("Copy namespace/name")
  expect(clipboard.text).toBe("shop/pods-0")

  await menuOf("pods-0")
  await choose("Copy reference")
  expect(clipboard.text).toBe(
    [
      "Pod pods-0 in shop",
      "server: https://dev.example.com",
      "kind: v1 Pod",
      `uid: ${uid(0)}`,
      "kubectl get pods pods-0 -n shop",
    ].join("\n"),
  )
})

it("copies the name with the button beside it in details and the other two from ▾; not in Actions", async () => {
  const { api } = threePods()
  const { clipboard } = await open(api)
  key(rowOf("pods-1"), "Enter")
  await screen.findByText("Running", { selector: "[role=dialog] *" })

  fireEvent.click(within(pane()).getByRole("button", { name: "Copy name" }))
  await waitFor(() => expect(clipboard.text).toBe("pods-1"))
  // Shown both on the button text and in the screen reader live region.
  await waitFor(() =>
    expect(within(pane()).getAllByText("Copied")).toHaveLength(2),
  )

  const more = within(pane()).getByRole("button", {
    name: "More ways to copy",
  })
  fireEvent.click(more)
  await choose("Copy reference")
  expect(clipboard.text).toContain("kubectl get pods pods-1 -n shop")
  expect(clipboard.text).toContain(`uid: ${uid(1)}`)

  fireEvent.click(within(pane()).getByRole("button", { name: "Actions" }))
  const menu = await screen.findByRole("menu")
  // Copy summary… (which opens the screen to copy the summary) is placed in Actions, so check only
  // those that copy names and references.
  expect(
    within(menu).queryByRole("menuitem", {
      name: /^Copy (name|namespace|reference)/,
    }),
  ).toBeNull()
})

it("opening from the list shows position among 3 items; buttons and Alt+Up/Down move within the same tab", async () => {
  const { api } = threePods()
  await open(api)
  key(rowOf("pods-1"), "y")
  await screen.findByRole("textbox", { name: "Manifest" })
  expect(within(pane()).getByText("2 of 3")).toBeTruthy()

  press("Next in the list")
  await waitFor(() => expect(title()).toBe("pods-2"))
  expect(selectedTab()).toBe("YAML")
  expect(within(pane()).getByText("3 of 3")).toBeTruthy()
  // After moving with a button, keep focus on the button of the same direction. It cannot be
  // pressed at the end but keeps focus.
  const next = screen.getByRole("button", { name: "Next in the list" })
  expect(document.activeElement).toBe(next)
  expect(next.getAttribute("aria-disabled")).toBe("true")
  fireEvent.click(next)
  expect(title()).toBe("pods-2")

  key(next, "ArrowUp", { altKey: true })
  await waitFor(() => expect(title()).toBe("pods-1"))
  // After moving with a key, move focus to the title so it is announced.
  await waitFor(() =>
    expect(document.activeElement).toBe(pane().querySelector("h2")),
  )
})

it("if the list changes while open, updates position and count", async () => {
  const { api, indexes } = threePods()
  await open(api)
  key(rowOf("pods-1"), "Enter")
  await screen.findByText("2 of 3")
  const refresh = async () => {
    fireEvent.click(
      screen.getAllByRole("button", { name: "Refresh", hidden: true })[0],
    )
    await act(async () => {})
  }
  indexes.shift()
  await refresh()
  await waitFor(() => expect(within(pane()).getByText("1 of 2")).toBeTruthy())
  // Even if the opened one disappears from the list, can move to the rest.
  indexes.shift()
  await refresh()
  await waitFor(() =>
    expect(within(pane()).getByText("Not in list, 1 left")).toBeTruthy(),
  )
  press("Next in the list")
  await waitFor(() => expect(title()).toBe("pods-2"))
  expect(within(pane()).getByText("1 of 1")).toBeTruthy()
})

it("closing after moving back and forth returns focus to the last viewed row", async () => {
  const { api } = threePods()
  await open(api)
  rowOf("pods-0").focus()
  key(rowOf("pods-0"), "e")
  await waitFor(() => expect(title()).toBe("pods-0"))
  press("Next in the list")
  await waitFor(() => expect(title()).toBe("pods-1"))
  await closePane()
  await waitFor(() => expect(document.activeElement).toBe(rowOf("pods-1")))
})

it("Alt+Up/Down is ignored in inputs, open menus and on key repeat", async () => {
  const { api } = threePods()
  await open(api)
  key(rowOf("pods-0"), "y")
  const editor = await screen.findByRole("textbox", { name: "Manifest" })

  key(editor, "ArrowDown", { altKey: true })
  key(pane(), "ArrowDown", { altKey: true, repeat: true })
  expect(title()).toBe("pods-0")

  fireEvent.click(within(pane()).getByRole("button", { name: "Actions" }))
  key(await screen.findByRole("menu"), "ArrowDown", { altKey: true })
  expect(title()).toBe("pods-0")
})

it("opening with L a listed Pod that is gone shows the reason in Overview, and can move to the next", async () => {
  const { api, gone } = threePods()
  gone.add("pods-1")
  await open(api)

  key(rowOf("pods-1"), "l")
  await screen.findByText(
    "This Pod is no longer in the cluster. It was in the list when you opened it.",
  )
  expect(selectedTab()).toBe("Overview")

  press("Next in the list")
  await waitFor(() => expect(title()).toBe("pods-2"))
})

it("Copy table in ⋯ copies shown rows and columns as Markdown and TSV; only filtered rows if filtered", async () => {
  const { api } = threePods()
  const { clipboard } = await open(api)

  await moreMenu()
  await choose("Copy table as Markdown (3 rows)")
  const [context, search, count, read, , header] = clipboard.text.split("\n")
  expect(context).toBe("- Context: dev")
  expect(search).toBe("- Search: kind=Pod")
  expect(count).toBe("- Pods: 3 items")
  expect(read).toMatch(/^- Read at \d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/)
  // The usage column becomes text instead of a bar.
  expect(header).toBe(
    "| Namespace | Name | Status | CPU | Memory | Last exit |",
  )
  expect(clipboard.text).toContain("| shop | pods-1 | a\\|b |")
  expect(screen.getByText("Copied 3 rows")).toBeTruthy()

  fireEvent.change(screen.getByRole("combobox", { name: "Search resources" }), {
    target: { value: "kind=Pod pods-2" },
  })
  await waitFor(() =>
    expect(screen.queryByRole("cell", { name: "pods-0" })).toBeNull(),
  )
  await moreMenu()
  await choose("Copy table as TSV (1 row)")
  expect(clipboard.text).toBe(
    "Namespace\tName\tStatus\tCPU\tMemory\tLast exit\nshop\tpods-2\tRunning\t—\t—\t",
  )
})

const box = () =>
  screen.getByRole<HTMLInputElement>("combobox", { name: "Search resources" })
// Pastes by selecting and replacing the search box text.
const paste = (text: string) => {
  box().focus()
  fireEvent.focus(box())
  fireEvent.paste(box(), { clipboardData: { getData: () => text } })
  if (!/\n/.test(text)) fireEvent.change(box(), { target: { value: text } })
}

// A kubeconfig whose context has a namespace. namespace= goes into the default text.
// Use a name in the fake port's namespace list (with a nonexistent name, all namespaces are
// re-read).
function withContextNamespace() {
  const fake = threePods()
  const { connect } = fake.api
  fake.api.connect = async (...args) => {
    const result = await connect(...args)
    return result.kind === "connected"
      ? {
          ...result,
          connection: { ...result.connection, namespace: "kube-system" },
        }
      : result
  }
  return fake
}

it("pasting a kubectl command neither searches nor runs, shows openable candidates, and keeps no value flags", async () => {
  const { api, listed, deleted } = withContextNamespace()
  await open(api)
  await screen.findByRole("cell", { name: "pods-0" })

  paste("kubectl --token=secret delete pod pods-0")
  const candidate = await screen.findByRole("option", {
    name: "Open Pod pods-0 in kube-system",
  })
  await new Promise((resolve) => setTimeout(resolve, 600))
  // Nothing is read besides the namespace list read on search box focus (no all-kinds search is
  // started either).
  expect(listed.filter((entry) => !entry.endsWith(":namespaces"))).toEqual([
    "c1:kube-system/pods",
  ])
  expect(deleted).toEqual([])
  // The list is still that of the previous search.
  expect(screen.getByRole("cell", { name: "pods-2" })).toBeTruthy()

  fireEvent.click(candidate)
  await screen.findByRole("dialog")
  expect(title()).toBe("pods-0")
  expect(deleted).toEqual([])
  // It is behind the modal detail, so query it as a hidden element.
  const behind = screen.getByRole<HTMLInputElement>("combobox", {
    name: "Search resources",
    hidden: true,
  })
  expect(behind.value).toBe("kind=Pod namespace=kube-system ")
})

it("a two-line pasted command is read, Enter opens the only candidate, and a differing uid is reported", async () => {
  const { api } = threePods()
  await open(api)
  paste(
    [
      "Pod pods-0 in shop",
      "server: https://dev.example.com",
      "kind: v1 Pod",
      `uid: ${uid(9)}`,
      "kubectl get pods pods-0 -n shop",
    ].join("\n"),
  )
  await screen.findByRole("option", { name: "Open Pod pods-0 in shop" })
  fireEvent.keyDown(box(), { key: "Enter" })

  expect(
    await screen.findByText(
      "This Pod has a different UID from the one in the pasted reference. It is a different object with the same name.",
    ),
  ).toBeTruthy()
})

it("a reference to another server says no tab can open it and does not open until chosen", async () => {
  const { api } = threePods()
  await open(api)
  paste(
    "Pod pods-0 in shop\nserver: https://other.example.com\nkind: v1 Pod\nkubectl get pods pods-0 -n shop",
  )
  expect(
    await screen.findByText(
      "No open tab uses https://other.example.com. Choose where to open it.",
    ),
  ).toBeTruthy()
  expect(
    screen.getByRole("option", { name: "Open Pod pods-0 in shop (tab: dev)" }),
  ).toBeTruthy()
  // Shown at the bottom of the box, where it wraps without being cut, not in the narrow heading
  // field.
  expect(screen.getByRole("group", { name: "Open" })).toBeTruthy()
  // Even with a single candidate, Enter alone does not open it; the candidate stays shown.
  fireEvent.keyDown(box(), { key: "Enter" })
  expect(screen.queryByRole("dialog")).toBeNull()
  fireEvent.click(screen.getByRole("option", { name: /^Open Pod pods-0/ }))
  await screen.findByRole("dialog")
})

it("a command for another context or server says to check; a same-context tab offers opening directly", async () => {
  const { api } = threePods()
  await open(api)
  paste("kubectl --context prod delete pod pods-0 -n shop")
  await screen.findByText(
    "No open tab uses the context prod. Choose where to open it.",
  )
  screen.getByRole("option", { name: "Open Pod pods-0 in shop (tab: dev)" })

  paste("kubectl --context dev get pod pods-0 -n shop")
  await screen.findByRole("option", { name: "Open Pod pods-0 in shop" })
  expect(screen.queryByText(/^No open tab uses/)).toBeNull()

  paste("kubectl --server https://x get pod pods-0 -n shop")
  await screen.findByText(
    "This command sets --server. Check that the tab is connected to the same cluster.",
  )
})

it("an unreadable command is not searched and does not claim there is no name", async () => {
  const { api } = threePods()
  await open(api)
  paste("kubectl get pod web-0 --some-flag")
  await screen.findByText(
    "This command is not run or searched. It could not be read as a single resource.",
  )
  expect(screen.getByRole("cell", { name: "pods-0" })).toBeTruthy()
})

it.each(["docker.io/nginx", "app.kubernetes.io/name", "10.0.0.0/8"])(
  "%s, whose target cannot be decided, is searched at once when pasted",
  async (text) => {
    const { api } = threePods()
    await open(api)
    paste(text)
    await waitFor(() =>
      expect(screen.queryByRole("cell", { name: "pods-0" })).toBeNull(),
    )
    expect(
      screen.queryByRole("option", { name: "Search for this text instead" }),
    ).toBeNull()
  },
)

it("for the shop/pods-0 form, offers an item to search the text besides the candidates", async () => {
  const { api } = threePods()
  await open(api)
  paste("shop/pods-0")
  const group = await screen.findByRole("group", { name: "Search" })
  fireEvent.click(
    within(group).getByRole("option", { name: "Search for this text instead" }),
  )
  expect(box().value).toBe("shop/pods-0")
  await waitFor(() =>
    expect(screen.queryByRole("cell", { name: "pods-0" })).toBeNull(),
  )
})

it("if another tab of the same server exists, opens there, asking if it has unsaved edits", async () => {
  const { api } = threePods()
  await open(api)
  // The second tab is prod.
  fireEvent.click(screen.getByRole("button", { name: "New Tab" }))
  await pickCluster("prod")
  press("Connect")
  await screen.findByRole("cell", { name: "pods-0" })
  key(rowOf("pods-0"), "y")
  const editor = await screen.findByRole("textbox", { name: "Manifest" })
  fireEvent.change(editor, { target: { value: "kind: Pod # edited" } })

  fireEvent.click(screen.getByRole("tab", { name: "dev" }))
  paste(
    "Pod pods-2 in shop\nserver: https://prod.example.com\nkind: v1 Pod\nkubectl get pods pods-2 -n shop",
  )
  fireEvent.click(
    await screen.findByRole("option", {
      name: "Open Pod pods-2 in shop (tab: prod)",
    }),
  )

  const question = await screen.findByRole("alert")
  expect(screen.getByRole("tab", { name: "prod", selected: true })).toBeTruthy()
  expect(question.textContent).toContain("Discard unsaved changes?")
  fireEvent.click(
    within(question).getByRole("button", { name: "Keep editing" }),
  )
  await waitFor(() => expect(screen.queryByRole("alert")).toBeNull())
  expect(title()).toBe("pods-0")
})

it("opening a command without namespace in another tab opens the resource in the namespace shown in candidates", async () => {
  const { api } = withContextNamespace()
  await open(api)
  press("New Tab")
  await pickCluster("prod")
  press("Connect")
  await screen.findByRole("cell", { name: "pods-0" })
  fireEvent.click(screen.getByRole("tab", { name: "dev" }))
  paste("kubectl --context prod get pod pods-2")
  fireEvent.click(
    await screen.findByRole("option", {
      name: "Open Pod pods-2 in kube-system (tab: prod)",
    }),
  )
  await screen.findByRole("dialog")
  expect(title()).toBe("pods-2")
  expect(
    screen.getByRole("tab", { name: "prod", selected: true, hidden: true }),
  ).toBeTruthy()
})

it("opens a Node reference that has neither namespace nor kind", async () => {
  const { api } = threePods()
  await open(api)
  expect(RESOURCE_KINDS.some((kind) => kind.kind === "Node")).toBe(true)
  paste("kubectl describe node worker-1")
  fireEvent.click(
    await screen.findByRole("option", { name: "Open Node worker-1" }),
  )
  await screen.findByRole("dialog")
  expect(title()).toBe("worker-1")
})

it("in the overview, copy buttons are only on Pod IP, Node, UID and image", async () => {
  const { api } = threePods()
  const { clipboard } = await open(api)
  key(rowOf("pods-0"), "Enter")
  // The image is inside the opened container row.
  fireEvent.click(await screen.findByRole("button", { name: "app" }))
  press("Copy image of app")
  await waitFor(() => expect(clipboard.text).toBe("nginx:latest"))

  fireEvent.click(within(pane()).getByRole("button", { name: /^Show all/ }))
  press("Copy UID")
  await waitFor(() => expect(clipboard.text).toBe(uid(0)))
  expect(
    within(pane())
      .getAllByRole("button", { name: /^Copy/ })
      .map((button) => button.getAttribute("aria-label")),
  ).toEqual(["Copy name", "Copy UID", "Copy image of app"])
})

it("moving on with unsaved edits asks, and cancelling stays on the same resource", async () => {
  const { api } = threePods()
  await open(api)
  key(rowOf("pods-0"), "y")
  fireEvent.change(await screen.findByRole("textbox", { name: "Manifest" }), {
    target: { value: "kind: Pod # edited" },
  })
  press("Next in the list")
  expect(screen.getByRole("alert").textContent).toContain(
    "Discard unsaved changes?",
  )
  press("Keep editing")
  expect(title()).toBe("pods-0")
})

it("a reference with the same uid is reported to be the same object", async () => {
  const { api } = threePods()
  await open(api)
  paste(
    [
      "Pod pods-0 in shop",
      "server: https://dev.example.com",
      "kind: v1 Pod",
      `uid: ${uid(0)}`,
      "kubectl get pods pods-0 -n shop",
    ].join(" "),
  )
  fireEvent.click(
    await screen.findByRole("option", { name: "Open Pod pods-0 in shop" }),
  )
  expect(
    await screen.findByText(
      "This is the same Pod as in the pasted reference (UIDs match).",
    ),
  ).toBeTruthy()
})

it("all-kinds search results are copied as per-kind tables, noting kinds that could not be read", async () => {
  const { api } = threePods()
  const { listResources } = api
  api.listResources = async (...args) => {
    if (args[1].kind === "Service") throw "services is forbidden"
    return listResources(...args)
  }
  const { clipboard } = await open(api)
  fireEvent.change(box(), { target: { value: "-1" } })
  fireEvent.change(box(), { target: { value: "name=deployments-1" } })
  await screen.findByRole("cell", { name: "deployments-1" })

  await moreMenu()
  await choose("Copy table as Markdown (1 row)")
  expect(clipboard.text).toContain("Search: name=deployments-1")
  expect(clipboard.text).toContain("### Deployments\n\n| Namespace | Name |")
  expect(clipboard.text).toMatch(/Could not search: .*Services/)
  expect(
    screen.getByText(/^Copied 1 row\. Could not search: .*Services/),
  ).toBeTruthy()
})

it("copying a list of several namespaces notes unreadable namespaces in the Markdown and the notice", async () => {
  const { api } = threePods()
  const { listResources } = api
  api.listResources = async (...args) => {
    if (args[1].kind === "Pod" && args[4] === "team-b")
      throw "pods is forbidden"
    return listResources(...args)
  }
  api.listNamespaces = async () => ({
    kind: "listed",
    names: ["team-a", "team-b"],
    truncated: false,
  })
  const { clipboard } = await open(api)
  fireEvent.focus(box())
  await screen.findByRole("listbox")
  fireEvent.change(box(), {
    target: { value: "kind=Pod (namespace=team-a OR namespace=team-b)" },
  })
  const missing = "Could not read Pods in team-b (pods is forbidden)."
  await screen.findByText(
    `${missing} Rows from the other namespaces are shown.`,
  )

  await moreMenu()
  await choose("Copy table as Markdown (3 rows)")
  expect(clipboard.text).toContain(`- ${missing}\n`)
  await moreMenu()
  await choose("Copy table as TSV (3 rows)")
  expect(clipboard.text).not.toContain("Could not read")
  expect(screen.getByText(`Copied 3 rows. ${missing}`)).toBeTruthy()
})

// A Pod list cut off at the limit. listPage returns pages of count items each and fails if there
// are not enough.
function manyPods(pages: number[]) {
  const fake = threePods()
  const { api } = fake
  const rowsOf = (from: number, count: number) =>
    Array.from({ length: count }, (_, at) => ({
      key: `pods-${from + at}`,
      name: `pods-${from + at}`,
      namespace: "shop",
      cells: ["shop", `pods-${from + at}`],
    }))
  const tableOf = (from: number, count: number, truncated: boolean) => ({
    columns: ["Namespace", "Name"],
    rows: rowsOf(from, count),
    truncated,
  })
  api.listResources = async () => tableOf(0, 3, true)
  let read = 0
  let page = 0
  api.listPage = async () => {
    const count = pages[page]
    if (!count) throw "boom"
    page += 1
    const table = tableOf(read, count, false)
    read += count
    return { table, next: page < pages.length ? `n${page}` : null }
  }
  return fake
}

const searchAllItems = async (text: string) => {
  fireEvent.change(box(), { target: { value: `kind=Pod ${text}` } })
  fireEvent.click(
    await screen.findByRole("button", { name: "Search all items" }),
  )
}

it("a Search all items result stopped midway copies the same state as on screen", async () => {
  const { api } = manyPods([7, 0])
  const { clipboard } = await open(api)
  await searchAllItems("pods-6")
  await screen.findByText(/^Reading stopped/)
  await moreMenu()
  await choose("Copy table as Markdown (1 row)")
  expect(clipboard.text).toMatch(
    /- Reading stopped at \d\d:\d\d after 7 Pods: boom\. 1 found in the part that was read\.\n/,
  )
  expect(clipboard.text).not.toContain("items were read")
  expect(clipboard.text).not.toContain("Not refreshed")
})

it("a result read to the end with matches over the limit says the copy is partial", async () => {
  const { api } = manyPods([5001])
  const { clipboard } = await open(api)
  await searchAllItems("pods")
  await screen.findByText(/^Searched all 5,001 Pods/)
  await moreMenu()
  await choose(/^Copy table as Markdown/)
  expect(clipboard.text).toMatch(
    /- Searched all 5,001 Pods at \d\d:\d\d, 5,001 found\. Only the first 5,000 of them are shown\.\n/,
  )
})
