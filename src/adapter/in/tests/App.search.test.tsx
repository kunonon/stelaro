import {
  act,
  cleanup,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react"
import { afterEach, expect, it, vi } from "vitest"
import {
  API_RESOURCES_MAX_RETRIES,
  API_RESOURCES_RETRY_MS,
} from "@/adapter/in/hooks/useApiResources"
import { AUTO_REFRESH_MS } from "@/adapter/in/hooks/useAutoRefresh"
import { NAMESPACE_CHECK_DELAY_MS } from "@/adapter/in/hooks/useResourceSearch"
import {
  chooseAction,
  fakeApi,
  manifestText,
  openCluster,
} from "@/adapter/in/tests/fake-cluster-api"
import type { DiscoveredKind, KindDiscovery } from "@/domain/resource"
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
  // Do not carry replacements such as matchMedia over to later tests.
  vi.unstubAllGlobals()
})

it("the search box holds the viewed kind by default, and removing it searches all kinds", async () => {
  const { api, listed } = fakeApi()
  await openCluster(api)
  const box = screen.getByRole<HTMLInputElement>("combobox", {
    name: "Search resources",
  })
  const current = (label: string) =>
    screen.getByRole("button", { name: label }).getAttribute("aria-current")
  expect(box.value).toBe("kind=Pod ")
  // In the default state, it is not treated as filtered and no clear button is shown.
  expect(screen.getByText("1 item")).toBeTruthy()
  expect(screen.queryByRole("button", { name: "Clear search" })).toBeNull()

  // Filters the viewed kind's list locally (without re-reading).
  fireEvent.change(box, { target: { value: "kind=Pod zzz" } })
  expect(screen.queryByRole("cell", { name: "pods-1" })).toBeNull()
  expect(screen.getByText("No matches in Pods")).toBeTruthy()
  expect(screen.getByText("0 of 1 item")).toBeTruthy()
  fireEvent.change(box, { target: { value: "kind=Pod POD" } })
  expect(screen.getByRole("cell", { name: "pods-1" })).toBeTruthy()
  expect(listed).toEqual(["c1:pods"])

  // Choosing a kind on the left rewrites only kind=. The clear button returns to that kind's
  // default.
  fireEvent.click(screen.getByRole("button", { name: "Services" }))
  expect(box.value).toBe("kind=Service POD")
  fireEvent.click(screen.getByRole("button", { name: "Clear search" }))
  expect(box.value).toBe("kind=Service ")
  await screen.findByRole("cell", { name: "services-1" })

  // Rewriting kind= in the search box also moves to that kind's list.
  fireEvent.change(box, { target: { value: "kind=ConfigMap " } })
  await screen.findByRole("cell", { name: "configmaps-1" })
  expect(current("ConfigMaps")).toBe("page")

  // Removing the kind searches all kinds.
  fireEvent.change(box, { target: { value: "deploy" } })
  const hit = await screen.findByRole("cell", { name: "deployments-1" })
  // Results are grouped by kind and shown with the same columns as that kind's list.
  const group = screen.getByRole("grid", { name: "Deployments" })
  expect(within(group).getByRole("cell", { name: "deployments-1" })).toBe(hit)
  expect(
    within(group)
      .getAllByRole("columnheader")
      .map((header) => header.textContent),
  ).toEqual(["Namespace", "Name"])
  expect(screen.queryByRole("cell", { name: "configmaps-1" })).toBeNull()
  // While all-kinds results are shown, no kind is selected in the left list.
  expect(current("ConfigMaps")).toBeNull()
  // Events are not a search target.
  expect(listed).toContain("c1:secrets")
  expect(listed).not.toContain("c1:events")

  // Can open details of a found resource.
  fireEvent.click(hit)
  const pane = await screen.findByRole("dialog")
  expect(pane.textContent).toContain("Deployment in kube-system")
})

it("entering the search box shows candidates, and choosing item then value adds a condition", async () => {
  const { api } = fakeApi()
  await openCluster(api)
  const box = screen.getByRole<HTMLInputElement>("combobox", {
    name: "Search resources",
  })
  // Look only at candidates in the candidate list (to distinguish from options such as color
  // themes).
  const options = () => {
    const list = screen.queryByRole("listbox", { name: "Search suggestions" })
    return list
      ? within(list)
          .getAllByRole("option")
          .map((option) => option.textContent)
      : []
  }

  // Not shown until entered. On entering, the filter items appear.
  expect(screen.queryByRole("listbox")).toBeNull()
  fireEvent.focus(box)
  expect(options().slice(0, 3)).toEqual(["Namespace", "Kind", "Name"])

  // Choosing Namespace shows namespaces in the cluster.
  fireEvent.click(screen.getByRole("option", { name: /^Namespace/ }))
  expect(box.value).toBe("kind=Pod namespace=")
  await waitFor(() => expect(options()).toEqual(["default", "kube-system"]))

  // Choosing a value adds the condition and filters the list. The next item can then be chosen.
  fireEvent.click(screen.getByRole("option", { name: /^default/ }))
  expect(box.value).toBe("kind=Pod namespace=default ")
  expect(screen.getByText("0 of 1 item")).toBeTruthy()
  expect(options()[0]).toBe("Namespace")

  // Can also choose with arrow keys and Enter. Escape closes.
  fireEvent.change(box, { target: { value: "kind=Pod namespace=kube" } })
  fireEvent.keyDown(box, { key: "ArrowDown" })
  expect(
    screen
      .getByRole("option", { name: /^kube-system/ })
      .getAttribute("aria-selected"),
  ).toBe("true")
  fireEvent.keyDown(box, { key: "Enter" })
  expect(box.value).toBe("kind=Pod namespace=kube-system ")
  expect(screen.getByRole("cell", { name: "pods-1" })).toBeTruthy()
  fireEvent.keyDown(box, { key: "Escape" })
  expect(screen.queryByRole("listbox")).toBeNull()
  // After closing, it appears again on click.
  fireEvent.click(box)
  expect(screen.getByRole("listbox")).toBeTruthy()

  // Conditions can be combined with AND / OR / NOT. The leading kind= applies to OR too.
  fireEvent.change(box, {
    target: { value: "kind=Pod namespace=kube-system AND NOT pods" },
  })
  expect(screen.getByText("0 of 1 item")).toBeTruthy()
  fireEvent.change(box, { target: { value: "kind=Pod zzz OR pods" } })
  expect(screen.getByRole("cell", { name: "pods-1" })).toBeTruthy()

  // Return to the default state with the clear button.
  fireEvent.click(screen.getByRole("button", { name: "Clear search" }))
  expect(box.value).toBe("kind=Pod ")
  expect(screen.getByText("1 item")).toBeTruthy()

  // Choosing Kind rewrites kind= without adding one and moves to that kind's list.
  fireEvent.focus(box)
  fireEvent.click(screen.getByRole("option", { name: /^Kind/ }))
  expect(box.value).toBe("kind=Pod kind=")
  fireEvent.click(screen.getByRole("option", { name: /^Deployments/ }))
  expect(box.value).toBe("kind=Deployment ")
  await screen.findByRole("cell", { name: "deployments-1" })
})

it("the candidate list has notes and footer outside the listbox and is referenced by aria-controls only while open", async () => {
  const { api } = fakeApi()
  await openCluster(api)
  const box = screen.getByRole("combobox", { name: "Search resources" })

  // While closed there is no target, so do not point to it.
  expect(box.getAttribute("aria-controls")).toBeNull()
  fireEvent.focus(box)
  const list = screen.getByRole("listbox", { name: "Search suggestions" })
  expect(box.getAttribute("aria-controls")).toBe(list.id)
  // The listbox children are only groups. The syntax help is outside.
  expect(
    Array.from(list.children).every(
      (child) => child.getAttribute("role") === "group",
    ),
  ).toBe(true)
  const footer = screen.getByText(/Combine with AND/)
  expect(list.contains(footer)).toBe(false)
  // The number of candidates is announced in the live region.
  const count = within(list).getAllByRole("option").length
  expect(
    screen.getByText(`${count} ${count === 1 ? "suggestion" : "suggestions"}`),
  ).toBeTruthy()
  fireEvent.keyDown(box, { key: "Escape" })
  expect(box.getAttribute("aria-controls")).toBeNull()
})

it("a candidate pointed to by arrow keys is scrolled into view", () => {
  const scrolled: (string | null)[] = []
  const original = Element.prototype.scrollIntoView
  Element.prototype.scrollIntoView = function (this: Element) {
    scrolled.push(this.textContent)
  }
  return (async () => {
    try {
      const { api } = fakeApi()
      await openCluster(api)
      const box = screen.getByRole("combobox", { name: "Search resources" })
      fireEvent.focus(box)
      fireEvent.keyDown(box, { key: "ArrowDown" })
      fireEvent.keyDown(box, { key: "ArrowDown" })
      expect(scrolled).toEqual(["Namespace", "Kind"])
    } finally {
      Element.prototype.scrollIntoView = original
    }
  })()
})

it("the active candidate clears on cursor move, close or blur, and does not swallow Enter or Tab", async () => {
  const { api } = fakeApi()
  await openCluster(api)
  const box = screen.getByRole<HTMLInputElement>("combobox", {
    name: "Search resources",
  })
  act(() => box.focus())
  const pointed = () => box.getAttribute("aria-activedescendant")

  // Moving the cursor to another word changes the list, so also remove the active target.
  fireEvent.keyDown(box, { key: "ArrowDown" })
  fireEvent.keyDown(box, { key: "ArrowDown" })
  expect(pointed()).not.toBeNull()
  box.setSelectionRange(0, 0)
  fireEvent.keyUp(box, { key: "ArrowLeft" })
  expect(pointed()).toBeNull()
  expect(fireEvent.keyDown(box, { key: "Enter" })).toBe(true)
  expect(box.value).toBe("kind=Pod ")
  // Enter without an active candidate closes the candidates without inserting one (moves to result
  // rows). Return to the input and reopen.
  expect(screen.queryByRole("listbox")).toBeNull()
  act(() => box.focus())
  fireEvent.click(box)

  // After closing, leave both Enter and Tab to the input's native behavior.
  fireEvent.keyDown(box, { key: "ArrowDown" })
  expect(pointed()).not.toBeNull()
  fireEvent.keyDown(box, { key: "Escape" })
  expect(fireEvent.keyDown(box, { key: "Enter" })).toBe(true)
  expect(fireEvent.keyDown(box, { key: "Tab" })).toBe(true)
  // Enter moved to the rows, so return to the input.
  act(() => box.focus())
  fireEvent.click(box)
  expect(pointed()).toBeNull()

  // The previous position does not remain after blurring and refocusing.
  fireEvent.keyDown(box, { key: "ArrowDown" })
  expect(pointed()).not.toBeNull()
  act(() => box.blur())
  act(() => box.focus())
  expect(pointed()).toBeNull()

  // Also cleared when the text is rewritten from outside the input. Point again after typing, to
  // distinguish from clearing right after typing.
  fireEvent.change(box, { target: { value: "kind=Pod n" } })
  expect(pointed()).toBeNull()
  fireEvent.keyDown(box, { key: "ArrowDown" })
  expect(pointed()).not.toBeNull()
  fireEvent.click(screen.getByRole("button", { name: "Clear search" }))
  expect(pointed()).toBeNull()
})

it("ArrowUp in a search box with nothing active points to the last candidate, and again to the one before", async () => {
  const { api } = fakeApi()
  await openCluster(api)
  const box = screen.getByRole("combobox", { name: "Search resources" })
  act(() => box.focus())
  const options = within(
    screen.getByRole("listbox", { name: "Search suggestions" }),
  ).getAllByRole("option")
  expect(options.length).toBeGreaterThan(1)

  fireEvent.keyDown(box, { key: "ArrowUp" })
  expect(box.getAttribute("aria-activedescendant")).toBe(
    options[options.length - 1].id,
  )
  fireEvent.keyDown(box, { key: "ArrowUp" })
  expect(box.getAttribute("aria-activedescendant")).toBe(
    options[options.length - 2].id,
  )
  // ArrowDown from the end wraps to the start, and ArrowUp from the start returns to the end.
  fireEvent.keyDown(box, { key: "ArrowDown" })
  fireEvent.keyDown(box, { key: "ArrowDown" })
  expect(box.getAttribute("aria-activedescendant")).toBe(options[0].id)
  fireEvent.keyDown(box, { key: "ArrowUp" })
  expect(box.getAttribute("aria-activedescendant")).toBe(
    options[options.length - 1].id,
  )
})

it("does not switch lists while a kind= value is being typed, and moves to that kind once determined", async () => {
  const { api, listed } = fakeApi()
  await openCluster(api)
  const box = screen.getByRole("combobox", { name: "Search resources" })

  // Keep showing the current list until the kind is determined. Do not search all kinds either.
  fireEvent.change(box, { target: { value: "kind=deploy" } })
  expect(screen.getByRole("cell", { name: "pods-1" })).toBeTruthy()
  expect(screen.queryByRole("region", { name: "Search results" })).toBeNull()

  fireEvent.change(box, { target: { value: "kind=deployment" } })
  await screen.findByRole("cell", { name: "deployments-1" })
  expect(screen.getByRole("region", { name: "Deployments" })).toBeTruthy()
  expect(listed).toEqual(["c1:pods", "c1:deployments"])

  // A query that does not specify a single kind searches all kinds.
  fireEvent.change(box, {
    target: { value: "kind=deployment OR kind=service" },
  })
  await screen.findByRole("region", { name: "Search results" })
  await screen.findByRole("cell", { name: "services-1" })
  expect(screen.getByRole("cell", { name: "deployments-1" })).toBeTruthy()
  expect(screen.queryByRole("cell", { name: "pods-1" })).toBeNull()
})

it("while typing a kind= value, does not read a partially matching kind's list and switches after finishing", async () => {
  const { api, listed } = fakeApi()
  await openCluster(api)
  const box = screen.getByRole("combobox", { name: "Search resources" })

  // The partial kind=PersistentVolume also matches a kind, but it is not read if typing continues.
  fireEvent.change(box, { target: { value: "kind=PersistentVolume" } })
  fireEvent.change(box, { target: { value: "kind=PersistentVolumeClaim" } })
  // While waiting, the previous list stays shown.
  expect(screen.getByRole("cell", { name: "pods-1" })).toBeTruthy()
  await screen.findByRole("region", { name: "PersistentVolumeClaims" })
  // There is a gap between the heading change and the read request, so wait to check (failed under
  // make check load).
  await waitFor(() =>
    expect(listed).toEqual(["c1:pods", "c1:persistentvolumeclaims"]),
  )
})

it("right-clicking a row and choosing Show resources fills the query and shows that namespace's resources", async () => {
  const { api, listed } = fakeApi()
  await openCluster(api)
  fireEvent.click(screen.getByRole("button", { name: "Namespaces" }))
  const row = await screen.findByRole("cell", { name: "kube-system" })

  fireEvent.contextMenu(row)
  fireEvent.click(
    await screen.findByRole("menuitem", {
      name: "Show resources in kube-system",
    }),
  )

  const box = screen.getByRole<HTMLInputElement>("combobox", {
    name: "Search resources",
  })
  expect(box.value).toBe("namespace=kube-system")
  const results = await screen.findByRole("region", { name: "Search results" })
  // The pressed row disappears with the list, so move focus to the button that returns to the
  // original scope.
  const back = screen.getByRole("button", { name: "Search Namespaces only" })
  await waitFor(() => expect(document.activeElement).toBe(back))
  // Read only namespaced kinds, using that namespace's URL.
  await waitFor(() => expect(listed).toContain("c1:kube-system/pods"))
  expect(listed).toContain("c1:kube-system/deployments")
  // The results show rows of the namespace that was read narrowed.
  await within(results).findByRole("cell", { name: "deployments-1" })
  expect(within(results).getByRole("cell", { name: "pods-1" })).toBeTruthy()
  // Only the first list and the Namespace list are read with all-namespace URLs. Kinds without
  // namespaces are not read.
  // No form that adds namespace filtering to an all-namespace URL remains.
  expect(listed.filter((entry) => !entry.includes("/"))).toEqual([
    "c1:pods",
    "c1:namespaces",
  ])
  expect(listed.some((entry) => entry.includes("nodes"))).toBe(false)
  expect(listed.some((entry) => entry.includes("metadata.namespace"))).toBe(
    false,
  )

  // Choosing a kind in the left list moves to that kind's list, keeping the conditions.
  fireEvent.click(screen.getByRole("button", { name: "Deployments" }))
  await screen.findByRole("region", { name: "Deployments" })
  expect(screen.queryByRole("region", { name: "Search results" })).toBeNull()
  expect(box.value).toBe("kind=Deployment namespace=kube-system")
  expect(
    await screen.findByText("1 of 1 item", { selector: "span" }),
  ).toBeTruthy()
})

it("if nothing is found in the viewed kind, the same search can be widened to all kinds", async () => {
  const { api } = fakeApi()
  await openCluster(api)
  const box = screen.getByRole<HTMLInputElement>("combobox", {
    name: "Search resources",
  })

  fireEvent.change(box, { target: { value: "kind=Pod deploy" } })
  expect(screen.getByText("No matches in Pods")).toBeTruthy()
  // Can also stop searching and show everything of this kind.
  fireEvent.click(screen.getByRole("button", { name: "Show all Pods" }))
  expect(box.value).toBe("kind=Pod ")
  expect(screen.getByRole("cell", { name: "pods-1" })).toBeTruthy()

  // Removes only kind= and searches all kinds with the same condition.
  fireEvent.change(box, { target: { value: "kind=Pod deploy" } })
  fireEvent.click(screen.getByRole("button", { name: "Search all kinds" }))
  expect(box.value).toBe("deploy")

  await screen.findByRole("cell", { name: "deployments-1" })
  expect(screen.getByRole("region", { name: "Search results" })).toBeTruthy()
})

// Swap how lists are read after entering all-kinds search. Before swapping (while reading the left
// list) it is unchanged.
async function openSearchWith(
  readKind: (plural: string) => ReturnType<ClusterApi["listResources"]> | null,
) {
  const { api } = fakeApi()
  const base = api.listResources
  let searching = false
  api.listResources = async (connectionId, kind, ...rest) =>
    (searching ? readKind(kind.plural) : null) ??
    base(connectionId, kind, ...rest)
  await openCluster(api)
  searching = true
  const box = screen.getByRole<HTMLInputElement>("combobox", {
    name: "Search resources",
  })
  fireEvent.change(box, { target: { value: "deploy" } })
  await screen.findByRole("region", { name: "Search results" })
}

it("kinds unreadable in all-kinds search are grouped by identical reason and shown with it", async () => {
  await openSearchWith((plural) => {
    if (plural === "secrets" || plural === "jobs") throw "forbidden"
    if (plural === "configmaps") throw "no response from the cluster"
    return null
  })

  const alert = await screen.findByRole("alert")
  expect(alert.textContent).toBe(
    "Could not search 3 kinds: Jobs, ConfigMaps, Secrets. Reasons: forbidden (Jobs, Secrets); no response from the cluster (ConfigMaps)",
  )
  // Results of readable kinds are shown.
  expect(screen.getByRole("cell", { name: "deployments-1" })).toBeTruthy()
})

it("if all-kinds search cannot read any kind, shows the reason instead of saying there are no matches", async () => {
  await openSearchWith(() => {
    throw "connection not found; reopen the tab"
  })

  const alert = await screen.findByRole("alert")
  expect(alert.textContent).toContain("(connection not found; reopen the tab)")
  expect(screen.queryByText("No matches")).toBeNull()
})

it("shows No matches when all-kinds search has no match", async () => {
  await openSearchWith(() => null)
  fireEvent.change(screen.getByRole("combobox", { name: "Search resources" }), {
    target: { value: "zzz" },
  })

  expect(await screen.findByText("No matches")).toBeTruthy()
  expect(screen.queryByRole("alert")).toBeNull()
})

it("with no match and some kinds searched only at the start, limits No matches to the searched range", async () => {
  await openSearchWith((plural) =>
    plural === "pods"
      ? Promise.resolve({
          columns: ["Namespace", "Name"],
          rows: [
            {
              key: "p",
              name: "web",
              namespace: "default",
              cells: ["default", "web"],
            },
          ],
          truncated: true,
        })
      : null,
  )
  fireEvent.change(screen.getByRole("combobox", { name: "Search resources" }), {
    target: { value: "zzz" },
  })

  expect(
    await screen.findByText("No matches in the items searched"),
  ).toBeTruthy()
  expect(screen.queryByText("No matches")).toBeNull()
})

it("all-kinds search results count every found row and report kinds searched only at the start with counts", async () => {
  await openSearchWith((plural) =>
    plural === "pods"
      ? Promise.resolve({
          columns: ["Namespace", "Name"],
          rows: Array.from({ length: 500 }, (_, at) => ({
            key: `p${at}`,
            name: `deploy-${at}`,
            namespace: "default",
            cells: ["default", `deploy-${at}`],
          })),
          truncated: true,
        })
      : null,
  )

  // The 1 Deployments item after 500 Pods is also shown without being cut.
  const results = screen.getByRole("region", { name: "Search results" })
  expect(await within(results).findByText("501 matches")).toBeTruthy()
  expect(screen.queryByText(/first \d+ of \d+ matches/)).toBeNull()
  const deployments = screen.getByRole("grid", { name: "Deployments" })
  expect(
    within(deployments.closest("section") as HTMLElement).getByRole("heading")
      .textContent,
  ).toBe("Deployments1")
  expect(
    within(deployments).getByRole("cell", { name: "deployments-1" }),
  ).toBeTruthy()
  expect(
    screen.getByText(
      "Only the first items of these kinds were searched: Pods (first 5,000). Narrow the search with namespace=… or label:key=value to cover the rest.",
    ),
  ).toBeTruthy()
})

it("right-clicking outside rows does not open the row menu", async () => {
  const { api } = fakeApi()
  await openCluster(api)
  fireEvent.click(screen.getByRole("button", { name: "Namespaces" }))
  const row = await screen.findByRole("cell", { name: "kube-system" })
  const trigger = () =>
    document.querySelector<HTMLElement>('[data-slot="context-menu-trigger"]')

  // The space below rows and the headings are inside the menu area but are not rows.
  fireEvent.contextMenu(trigger() as HTMLElement)
  fireEvent.contextMenu(screen.getAllByRole("columnheader")[0])
  await act(() => new Promise((resolve) => setTimeout(resolve, 50)))
  expect(screen.queryByRole("menuitem")).toBeNull()

  // Opens on a row.
  fireEvent.contextMenu(row)
  expect(
    await screen.findByRole("menuitem", { name: "Open details" }),
  ).toBeTruthy()
})

it("right-clicking a row and choosing Open details opens that row's details", async () => {
  const { api } = fakeApi()
  await openCluster(api)
  expect(screen.queryByRole("dialog")).toBeNull()

  fireEvent.contextMenu(screen.getByRole("cell", { name: "pods-1" }))
  fireEvent.click(await screen.findByRole("menuitem", { name: "Open details" }))

  const pane = await screen.findByRole("dialog")
  expect(await within(pane).findByText("Running")).toBeTruthy()
  expect(pane.textContent).toContain("pods-1")
})

it("right-clicking another row next and choosing Open details opens the later row's details", async () => {
  const { api } = fakeApi()
  api.listResources = async () => ({
    columns: ["Name"],
    rows: ["pods-1", "pods-2"].map((name) => ({
      key: name,
      name,
      namespace: "default",
      cells: [name],
    })),
    truncated: false,
  })
  await openCluster(api)

  fireEvent.contextMenu(screen.getByRole("cell", { name: "pods-1" }))
  fireEvent.click(await screen.findByRole("menuitem", { name: "Open details" }))
  const first = await screen.findByRole("dialog")
  expect(first.textContent).toContain("pods-1")
  fireEvent.click(screen.getByRole("button", { name: "Close" }))
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())

  // Opens the row right-clicked now, not the previously right-clicked row.
  fireEvent.contextMenu(screen.getByRole("cell", { name: "pods-2" }))
  fireEvent.click(await screen.findByRole("menuitem", { name: "Open details" }))
  const second = await screen.findByRole("dialog")
  expect(second.textContent).toContain("pods-2")
  expect(second.textContent).not.toContain("pods-1")
})

it("pressing Enter or Space on a focused row opens that row's details", async () => {
  const { api } = fakeApi()
  await openCluster(api)
  expect(screen.queryByRole("dialog")).toBeNull()
  const row = screen.getByRole("cell", { name: "pods-1" }).closest("tr")
  if (!row) throw new Error("no rows")

  // Does not open with keys other than the open keys (Enter and Space).
  fireEvent.keyDown(row, { key: "a" })
  expect(screen.queryByRole("dialog")).toBeNull()
  fireEvent.keyDown(row, { key: "Enter" })

  const pane = await screen.findByRole("dialog")
  expect(await within(pane).findByText("Running")).toBeTruthy()
  expect(pane.textContent).toContain("pods-1")

  // Also opens with Space after closing. Space stops the default scroll behavior.
  fireEvent.click(screen.getByRole("button", { name: "Close" }))
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
  const again = screen.getByRole("cell", { name: "pods-1" }).closest("tr")
  if (!again) throw new Error("no rows")
  expect(fireEvent.keyDown(again, { key: " " })).toBe(false)
  expect((await screen.findByRole("dialog")).textContent).toContain("pods-1")
})

it("all-kinds results have one Tab stop overall; ↓ goes from the last Pods row to the next kind, Space opens", async () => {
  const { api } = fakeApi()
  await openCluster(api)
  fireEvent.change(screen.getByRole("combobox", { name: "Search resources" }), {
    target: { value: "s-1" },
  })
  const results = await screen.findByRole("region", { name: "Search results" })
  const pods = await within(results).findByRole("grid", { name: "Pods" })
  const grids = within(results).getAllByRole("grid")
  const next = grids[grids.indexOf(pods) + 1]
  expect(next).toBeTruthy()
  expect(results.querySelectorAll("tbody tr[tabindex='0']")).toHaveLength(1)

  const podRows = within(pods).getAllByRole("row")
  const last = podRows[podRows.length - 1]
  act(() => last.focus())
  fireEvent.keyDown(last, { key: "ArrowDown" })
  const first = within(next).getAllByRole("row")[1]
  expect(document.activeElement).toBe(first)
  expect([...results.querySelectorAll("tbody tr[tabindex='0']")]).toEqual([
    first,
  ])
  expect(first.getAttribute("aria-selected")).toBe("true")

  const name = first.querySelectorAll("td")[1]?.textContent ?? ""
  expect(fireEvent.keyDown(first, { key: " " })).toBe(false)
  const pane = await screen.findByRole("dialog")
  expect(pane.textContent).toContain(name)
})

it("a long press outside rows does not open the row menu", async () => {
  const { api } = fakeApi()
  await openCluster(api)
  fireEvent.click(screen.getByRole("button", { name: "Namespaces" }))
  const row = await screen.findByRole("cell", { name: "kube-system" })
  const touch = { touches: [{ clientX: 10, clientY: 10 }] }

  // Long press opens without going through contextmenu, so check after waiting past the 500ms long
  // press.
  fireEvent.touchStart(screen.getAllByRole("columnheader")[0], touch)
  await act(() => new Promise((resolve) => setTimeout(resolve, 700)))
  expect(screen.queryByRole("menuitem")).toBeNull()

  // Long press on a row opens it and targets that row.
  fireEvent.touchStart(row, touch)
  fireEvent.click(
    await screen.findByRole(
      "menuitem",
      { name: "Open details" },
      { timeout: 2000 },
    ),
  )
  expect((await screen.findByRole("dialog")).textContent).toContain(
    "kube-system",
  )
})

it("in all-kinds search results too, right-clicking outside rows opens no menu", async () => {
  await openSearchWith(() => null)
  await screen.findByRole("cell", { name: "deployments-1" })

  fireEvent.contextMenu(
    document.querySelector<HTMLElement>(
      '[data-slot="context-menu-trigger"]',
    ) as HTMLElement,
  )
  fireEvent.contextMenu(screen.getByRole("heading", { name: /^Deployments/ }))
  await act(() => new Promise((resolve) => setTimeout(resolve, 50)))
  expect(screen.queryByRole("menuitem")).toBeNull()

  fireEvent.contextMenu(screen.getByRole("cell", { name: "deployments-1" }))
  expect(
    await screen.findByRole("menuitem", { name: "Open details" }),
  ).toBeTruthy()
})

it("namespace= in a kind search narrows the list read; filtering a cut-off list says only the start was searched", async () => {
  const { api, listed } = fakeApi()
  const base = api.listResources
  // Pods exceed the limit, and reading without narrowing returns only kube-system rows.
  api.listResources = async (
    connectionId,
    kind,
    fieldSelector,
    labelSelector,
    namespace,
  ) => {
    if (kind.plural !== "pods" || fieldSelector || labelSelector)
      return base(connectionId, kind, fieldSelector, labelSelector, namespace)
    listed.push(`${connectionId}:${namespace ? `${namespace}/` : ""}pods`)
    const name = namespace === undefined ? "pods-1" : `web-in-${namespace}`
    return {
      columns: ["Namespace", "Name"],
      rows: [
        {
          key: name,
          name,
          namespace: namespace ?? "kube-system",
          cells: [namespace ?? "kube-system", name],
        },
      ],
      truncated: namespace === undefined,
    }
  }
  await openCluster(api)
  const box = screen.getByRole<HTMLInputElement>("combobox", {
    name: "Search resources",
  })
  expect(screen.getByText("first 1 item")).toBeTruthy()

  // When filtering a loaded list locally, the count says only the beginning was searched.
  fireEvent.change(box, { target: { value: "kind=Pod zzz" } })
  expect(screen.getByText("0 of the first 1 item")).toBeTruthy()

  // Narrowing to an existing namespace re-reads with that namespace's URL.
  fireEvent.focus(box)
  await waitFor(() => expect(listed).toContain("c1:namespaces"))
  fireEvent.change(box, { target: { value: "kind=Pod namespace=default" } })
  await screen.findByRole("cell", { name: "web-in-default" })
  expect(listed).toContain("c1:default/pods")
  expect(screen.getByText("1 of 1 item", { selector: "span" })).toBeTruthy()

  // Clearing the condition re-reads without narrowing.
  fireEvent.click(screen.getByRole("button", { name: "Clear search" }))
  await screen.findByRole("cell", { name: "pods-1" })
})

it("while searching all kinds, does not re-read the hidden list in the background, and re-reads on return", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  try {
    const { api, listed } = fakeApi()
    await openCluster(api)
    const podReads = () => listed.filter((entry) => entry === "c1:pods").length

    fireEvent.change(
      screen.getByRole("combobox", { name: "Search resources" }),
      { target: { value: "deploy" } },
    )
    await screen.findByRole("region", { name: "Search results" })
    const before = podReads()
    await act(() => vi.advanceTimersByTimeAsync(AUTO_REFRESH_MS * 2))
    expect(podReads()).toBe(before)

    fireEvent.change(
      screen.getByRole("combobox", { name: "Search resources" }),
      { target: { value: "kind=Pod " } },
    )
    await waitFor(() => expect(podReads()).toBe(before + 1))
  } finally {
    vi.useRealTimers()
  }
})

it("a kind search limited to an empty namespace says nothing was found and offers next steps, not while reading", async () => {
  const { api, listed } = fakeApi()
  const base = api.listResources
  // The Pod in default is not returned until resolve is called.
  let resolve = () => {}
  api.listResources = async (
    connectionId,
    kind,
    fieldSelector,
    labelSelector,
    namespace,
  ) => {
    if (kind.plural !== "pods" || !namespace || fieldSelector || labelSelector)
      return base(connectionId, kind, fieldSelector, labelSelector, namespace)
    listed.push(`${connectionId}:${namespace}/pods`)
    if (namespace === "default")
      await new Promise<void>((done) => {
        resolve = done
      })
    const rows =
      namespace === "kube-system"
        ? [
            {
              key: "web",
              name: "web",
              namespace,
              cells: [namespace, "web"],
            },
          ]
        : []
    return { columns: ["Namespace", "Name"], rows, truncated: false }
  }
  await openCluster(api)
  const box = screen.getByRole<HTMLInputElement>("combobox", {
    name: "Search resources",
  })
  fireEvent.focus(box)
  await waitFor(() => expect(listed).toContain("c1:namespaces"))
  fireEvent.change(box, {
    target: { value: "kind=Pod namespace=kube-system" },
  })
  await screen.findByRole("cell", { name: "web" })

  // Right after switching to another namespace, do not say not found based on filtering the
  // previous list.
  fireEvent.change(box, { target: { value: "kind=Pod namespace=default" } })
  expect(screen.queryByText("No matches in Pods")).toBeNull()

  // If narrowed server-side to 0 items, show it as a filtering result.
  await act(async () => resolve())
  await screen.findByText("No matches in Pods")
  expect(screen.queryByText("No resources")).toBeNull()
  expect(screen.getByRole("button", { name: "Search all kinds" })).toBeTruthy()
  expect(screen.getByRole("button", { name: "Show all Pods" })).toBeTruthy()
})

it("entering and leaving all-kinds search never reads the hidden list renarrowed or the same list twice", async () => {
  const { api, listed } = fakeApi()
  await openCluster(api)
  const box = screen.getByRole<HTMLInputElement>("combobox", {
    name: "Search resources",
  })
  const reads = (entry: string) =>
    listed.filter((listedEntry) => listedEntry === entry).length
  fireEvent.focus(box)
  await waitFor(() => expect(listed).toContain("c1:namespaces"))
  fireEvent.change(box, { target: { value: "kind=Pod namespace=default" } })
  await waitFor(() => expect(listed).toContain("c1:default/pods"))

  // Widening to all kinds within the same namespace does not re-read the hidden Pods unnarrowed.
  const unscoped = reads("c1:pods")
  fireEvent.change(box, { target: { value: "namespace=default" } })
  await screen.findByRole("region", { name: "Search results" })
  expect(reads("c1:pods")).toBe(unscoped)

  // Returning from all kinds to a search with a kind and without narrowing reads only once.
  fireEvent.change(box, { target: { value: "kind=Pod " } })
  await waitFor(() => expect(reads("c1:pods")).toBe(unscoped + 1))
  await act(async () => {})
  expect(reads("c1:pods")).toBe(unscoped + 1)

  // Moving from all kinds to another kind reads that kind only once.
  fireEvent.change(box, { target: { value: "deploy" } })
  await screen.findByRole("region", { name: "Search results" })
  await waitFor(() => expect(screen.queryByText(/Loading/)).toBeNull())
  const deployments = reads("c1:deployments")
  fireEvent.change(box, { target: { value: "kind=Deployment " } })
  await screen.findByRole("region", { name: "Deployments" })
  await act(async () => {})
  expect(reads("c1:deployments")).toBe(deployments + 1)
})

it("/ enters the search box; it has no effect while typing text", async () => {
  const { api } = fakeApi()
  await openCluster(api)
  const box = screen.getByRole<HTMLInputElement>("combobox", {
    name: "Search resources",
  })
  expect(document.activeElement).not.toBe(box)

  // Stops the default behavior (typing /) and enters the search box.
  expect(fireEvent.keyDown(document.body, { key: "/" })).toBe(false)
  expect(document.activeElement).toBe(box)
  // Can start typing after the default kind=Pod.
  expect(box.selectionStart).toBe("kind=Pod ".length)
  expect(
    screen.getByRole("listbox", { name: "Search suggestions" }),
  ).toBeTruthy()

  // Inside the search box, / is just a character.
  expect(fireEvent.keyDown(box, { key: "/" })).toBe(true)

  // While the detail pane is shown, do not move to the search box behind.
  fireEvent.click(screen.getByRole("cell", { name: "pods-1" }))
  const pane = await screen.findByRole("dialog")
  pane.focus()
  expect(fireEvent.keyDown(pane, { key: "/" })).toBe(true)
  expect(document.activeElement).not.toBe(box)

  // Even if focus is outside the pane (body), it has no effect while the pane is shown.
  act(() => pane.blur())
  expect(document.activeElement).toBe(document.body)
  expect(fireEvent.keyDown(document.body, { key: "/" })).toBe(true)
  expect(document.activeElement).not.toBe(box)

  // In the YAML editor and terminal, / is a character typed there.
  await screen.findByText("Running")
  fireEvent.click(screen.getByRole("tab", { name: "YAML" }))
  const editor = screen.getByRole("textbox", { name: "Manifest" })
  editor.focus()
  expect(fireEvent.keyDown(editor, { key: "/" })).toBe(true)
  expect(document.activeElement).toBe(editor)
  fireEvent.click(screen.getByRole("tab", { name: "Terminal" }))
  fireEvent.click(screen.getByRole("button", { name: "Shell" }))
  const terminal = await screen.findByRole("textbox", {
    name: "Terminal input",
  })
  terminal.focus()
  expect(fireEvent.keyDown(terminal, { key: "/" })).toBe(true)
  expect(document.activeElement).toBe(terminal)
})

it("the detail pane can also show the resources of that resource's namespace", async () => {
  const { api } = fakeApi()
  await openCluster(api)
  fireEvent.click(screen.getByRole("cell", { name: "pods-1" }))
  await screen.findByText("Running")

  await chooseAction("Show resources in kube-system")

  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
  const box = screen.getByRole<HTMLInputElement>("combobox", {
    name: "Search resources",
  })
  expect(box.value).toBe("namespace=kube-system")
  const results = await screen.findByRole("region", { name: "Search results" })
  const back = screen.getByRole("button", { name: "Search Pods only" })
  await waitFor(() => expect(document.activeElement).toBe(back))

  // When chosen from all-kinds results, the screen is not swapped; only the search text changes.
  // Also move when the text is unchanged.
  const hit = () => within(results).findByRole("cell", { name: "pods-1" })
  for (const before of ["pods", "namespace=kube-system"]) {
    fireEvent.change(box, { target: { value: before } })
    act(() => box.focus())
    fireEvent.contextMenu(await hit())
    fireEvent.click(
      await screen.findByRole("menuitem", {
        name: "Show resources in kube-system",
      }),
    )
    await waitFor(() => expect(document.activeElement).toBe(back))
  }
  // Typing after the move does not move focus from the search box.
  act(() => box.focus())
  fireEvent.change(box, { target: { value: "namespace=kube-system web" } })
  await act(async () => {})
  expect(document.activeElement).toBe(box)
})

it("pressing Show resources with unsaved edits asks whether they may be discarded", async () => {
  const { api } = fakeApi()
  await openCluster(api)
  fireEvent.click(screen.getByRole("cell", { name: "pods-1" }))
  await screen.findByText("Running")
  fireEvent.click(screen.getByRole("tab", { name: "YAML" }))
  fireEvent.change(screen.getByRole("textbox", { name: "Manifest" }), {
    target: { value: `${manifestText()}# edited\n` },
  })

  await chooseAction("Show resources in kube-system")

  // Only asks; the pane, the body being edited and the search stay as they are.
  expect(screen.getByRole("alert").textContent).toContain(
    "Discard unsaved changes?",
  )
  fireEvent.click(screen.getByRole("button", { name: "Keep editing" }))
  expect(screen.getByRole("dialog")).toBeTruthy()
  expect(manifestText()).toContain("# edited")
  // While the pane is shown, the screen behind is removed from screen reader output and cannot be
  // queried by role and name.
  expect(
    screen.queryByRole("combobox", { name: "Search resources" }),
  ).toBeNull()
  expect(
    screen.getByPlaceholderText<HTMLInputElement>(/^Search all kinds/).value,
  ).toBe("kind=Pod ")
})

it("choosing Discard after Show resources with unsaved edits closes the pane and shows the namespace's resources", async () => {
  const { api } = fakeApi()
  await openCluster(api)
  fireEvent.click(screen.getByRole("cell", { name: "pods-1" }))
  await screen.findByText("Running")
  fireEvent.click(screen.getByRole("tab", { name: "YAML" }))
  fireEvent.change(screen.getByRole("textbox", { name: "Manifest" }), {
    target: { value: `${manifestText()}# edited\n` },
  })

  await chooseAction("Show resources in kube-system")
  fireEvent.click(screen.getByRole("button", { name: "Discard" }))

  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
  expect(
    screen.getByRole<HTMLInputElement>("combobox", {
      name: "Search resources",
    }).value,
  ).toBe("namespace=kube-system")
  await screen.findByRole("region", { name: "Search results" })
})

it("if a save is rejected, shows the reason and keeps the body being edited", async () => {
  const { api } = fakeApi()
  // Someone else changed the same resource after it was loaded.
  api.applyManifest = async () => {
    throw "the object has been modified"
  }
  await openCluster(api)
  fireEvent.click(screen.getByRole("cell", { name: "pods-1" }))
  await screen.findByText("Running")
  fireEvent.click(screen.getByRole("tab", { name: "YAML" }))
  fireEvent.change(screen.getByRole("textbox", { name: "Manifest" }), {
    target: { value: `${manifestText()}# edited\n` },
  })

  fireEvent.click(screen.getByRole("button", { name: "Review and save" }))

  const alert = await screen.findByRole("alert")
  expect(alert.textContent).toBe(
    "Not saved. The check did not finish: The object has been modified",
  )
  expect(manifestText()).toContain("# edited")
  expect(
    screen.getByRole<HTMLButtonElement>("button", { name: "Review and save" })
      .disabled,
  ).toBe(false)
})

// Kinds found on the cluster besides the fixed ones.
const WIDGETS: DiscoveredKind = {
  group: "example.com",
  version: "v1",
  plural: "widgets",
  kind: "Widget",
  namespaced: true,
  shortNames: ["wd"],
}
const APPLICATIONS: DiscoveredKind = {
  group: "argoproj.io",
  version: "v1alpha1",
  plural: "applications",
  kind: "Application",
  namespaced: true,
  shortNames: [],
}

// Adds the added kinds and unreadable groups to the kind discovery result.
function discovering(
  api: ClusterApi,
  extra: DiscoveredKind[],
  failed: KindDiscovery["failed"] = [],
) {
  const base = api.listKinds
  let calls = 0
  api.listKinds = async (connectionId) => {
    calls += 1
    const found = await base(connectionId)
    return { kinds: [...found.kinds, ...extra], failed }
  }
  return { calls: () => calls }
}

it("CRDs found on the cluster appear under group headings on the left, are found by all-kinds search and open", async () => {
  const { api, listed } = fakeApi()
  discovering(api, [WIDGETS])
  await openCluster(api)

  const kinds = screen.getByRole("navigation", { name: "Resource kinds" })
  await within(kinds).findByRole("heading", { name: "example.com" })
  fireEvent.click(within(kinds).getByRole("button", { name: "Widget" }))
  const box = screen.getByRole<HTMLInputElement>("combobox", {
    name: "Search resources",
  })
  expect(box.value).toBe("kind=Widget ")
  await screen.findByRole("cell", { name: "widgets-1" })

  // Rows of that kind also appear in all-kinds search results.
  fireEvent.change(box, { target: { value: "widgets" } })
  const results = await screen.findByRole("region", { name: "Search results" })
  await within(results).findByRole("cell", { name: "widgets-1" })
  expect(listed.filter((entry) => entry === "c1:widgets")).toHaveLength(2)
  // Does not say that only fixed kinds were searched.
  expect(within(results).queryByText(/built-in kinds/)).toBeNull()

  // Can open details from a row.
  fireEvent.click(within(results).getByRole("cell", { name: "widgets-1" }))
  const pane = await screen.findByRole("dialog")
  expect(within(pane).getAllByText("widgets-1").length).toBeGreaterThan(0)
})

it("creating a resource of a CRD found on the cluster opens it in the detail pane like built-in kinds", async () => {
  const { api, applied } = fakeApi()
  discovering(api, [WIDGETS])
  await openCluster(api)
  const kinds = screen.getByRole("navigation", { name: "Resource kinds" })
  fireEvent.click(await within(kinds).findByRole("button", { name: "Widget" }))
  await screen.findByRole("cell", { name: "widgets-1" })
  fireEvent.click(screen.getByRole("button", { name: "New" }))
  await screen.findByRole("button", { name: "Create" })
  fireEvent.change(screen.getByRole("textbox", { name: "Manifest" }), {
    target: { value: manifestText().replace('name: ""', "name: made") },
  })
  fireEvent.click(screen.getByRole("button", { name: "Create" }))
  expect(await screen.findByRole("heading", { name: "made" })).toBeTruthy()
  expect(applied).toHaveLength(1)
})

it("Refresh in all-kinds search re-reads cluster kinds too; if unchanged, re-reads each kind only once", async () => {
  const { api, listed } = fakeApi()
  const discovery = discovering(api, [WIDGETS])
  await openCluster(api)
  await screen.findByRole("button", { name: "Widget" })
  const box = screen.getByRole("combobox", { name: "Search resources" })
  fireEvent.change(box, { target: { value: "web" } })
  const results = await screen.findByRole("region", { name: "Search results" })
  await waitFor(() => expect(listed).toContain("c1:widgets"))
  await waitFor(() => expect(screen.queryByText(/Searching/)).toBeNull())
  const reads = (entry: string) =>
    listed.filter((listedEntry) => listedEntry === entry).length
  const before = { widgets: reads("c1:widgets"), secrets: reads("c1:secrets") }
  expect(discovery.calls()).toBe(1)

  fireEvent.click(within(results).getByRole("button", { name: "Refresh" }))
  await waitFor(() => expect(discovery.calls()).toBe(2))
  await waitFor(() => expect(reads("c1:widgets")).toBe(before.widgets + 1))
  await act(async () => {})
  await waitFor(() => expect(screen.queryByText(/Searching/)).toBeNull())
  expect(reads("c1:widgets")).toBe(before.widgets + 1)
  expect(reads("c1:secrets")).toBe(before.secrets + 1)
})

it("if some API groups cannot be read, all-kinds search lists those not searched, except never-shown groups", async () => {
  const { api } = fakeApi()
  discovering(
    api,
    [],
    [
      { groupVersion: "example.com/v1", reason: "service unavailable" },
      { groupVersion: "metrics.k8s.io/v1beta1", reason: "service unavailable" },
    ],
  )
  await openCluster(api)
  fireEvent.change(screen.getByRole("combobox", { name: "Search resources" }), {
    target: { value: "web" },
  })
  await screen.findByText(
    "These API groups were not searched: example.com/v1 (service unavailable).",
  )
  // Unreadable groups are also shown in the left list (so that kinds missing from the list are
  // noticeable).
  // metrics.k8s.io, which appears in neither list nor search, is not shown.
  const kinds = screen.getByRole("navigation", { name: "Resource kinds" })
  const alert = await within(kinds).findByRole("alert")
  expect(alert.textContent).toContain("These API groups could not be read:")
  expect(alert.textContent).toContain("example.com/v1 (service unavailable)")
  expect(
    within(alert).getByRole("button", { name: "Why? example.com/v1" }),
  ).toBeTruthy()
  expect(alert.textContent).not.toContain("metrics.k8s.io")
})

it("while or if cluster kinds cannot be fully checked, says only built-in kinds were searched; Retry rechecks", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  try {
    const { api } = fakeApi()
    const base = api.listKinds
    let refusing = true
    api.listKinds = async (connectionId) => {
      if (refusing) throw "the server could not find the requested resource"
      const found = await base(connectionId)
      return { ...found, kinds: [...found.kinds, APPLICATIONS] }
    }
    await openCluster(api)
    const box = screen.getByRole("combobox", { name: "Search resources" })
    const kinds = screen.getByRole("navigation", { name: "Resource kinds" })

    // While re-reading, unknown kinds also show that they are still being checked.
    fireEvent.change(box, { target: { value: "kind=foo " } })
    await act(() => vi.advanceTimersByTimeAsync(NAMESPACE_CHECK_DELAY_MS))
    expect(
      screen
        .getByText(
          'No kind named "foo" yet. Still checking the cluster for other kinds.',
        )
        .getAttribute("role"),
    ).toBe("status")
    fireEvent.change(box, { target: { value: "web" } })
    await screen.findByText(
      "Still checking the cluster for other kinds. Only the built-in kinds were searched so far.",
    )
    expect(within(kinds).queryByRole("alert")).toBeNull()

    await act(() =>
      vi.advanceTimersByTimeAsync(
        API_RESOURCES_RETRY_MS * (API_RESOURCES_MAX_RETRIES + 1),
      ),
    )
    await screen.findByText(
      "Only the built-in kinds were searched: could not list the cluster's kinds (the server could not find the requested resource).",
    )
    const alert = within(kinds).getByRole("alert")
    expect(alert.textContent).toContain(
      "Could not check for Argo CD and other kinds: the server could not find the requested resource",
    )

    refusing = false
    fireEvent.click(within(alert).getByRole("button", { name: "Retry" }))
    await within(kinds).findByRole("heading", { name: "Argo CD" })
    expect(within(kinds).queryByRole("alert")).toBeNull()
  } finally {
    vi.useRealTimers()
  }
})

it("an unknown kind= shows guidance instead of the list with no kind selected; candidates can still be chosen", async () => {
  // Replace the clock before opening so that background list re-read timers can be advanced too.
  vi.useFakeTimers({ shouldAdvanceTime: true })
  try {
    const { api, listed } = fakeApi()
    await openCluster(api)
    const box = screen.getByRole<HTMLInputElement>("combobox", {
      name: "Search resources",
    })
    const kinds = screen.getByRole("navigation", { name: "Resource kinds" })

    fireEvent.change(box, { target: { value: "kind=foo nginx" } })
    const unknown =
      'No kind named "foo". Write a kind such as Pod, its plural (Pods, pods) or its short name (po), or pick one on the left.'
    const notice = await screen.findByText(unknown)
    expect(notice.getAttribute("role")).toBe("status")
    // Do not present it as the result of filtering another kind's (Pods) list.
    expect(screen.queryByRole("cell", { name: "pods-1" })).toBeNull()
    expect(
      within(kinds)
        .getAllByRole("button")
        .some((button) => button.getAttribute("aria-current") === "page"),
    ).toBe(false)
    expect(listed).toEqual(["c1:pods"])

    // During the guidance, do not re-read the hidden list and usage in the background, and writing
    // namespace= reads no list.
    await act(() => vi.advanceTimersByTimeAsync(AUTO_REFRESH_MS * 2))
    fireEvent.focus(box)
    await waitFor(() => expect(listed).toContain("c1:namespaces"))
    fireEvent.change(box, { target: { value: "kind=foo namespace=default" } })
    await screen.findByText(unknown)
    await act(async () => {})
    expect(listed).toEqual(["c1:pods", "c1:namespaces"])

    // Search box candidates can be chosen during the guidance too.
    fireEvent.change(box, { target: { value: "kind=foo nginx " } })
    fireEvent.click(screen.getByRole("option", { name: /^Namespace/ }))
    expect(box.value).toBe("kind=foo nginx namespace=")

    // Writing a short name moves to that kind's list.
    fireEvent.change(box, { target: { value: "kind=svc " } })
    await screen.findByRole("cell", { name: "services-1" })
    expect(screen.queryByText(unknown)).toBeNull()
  } finally {
    vi.useRealTimers()
  }
})

it("pasting a change of both kind and namespace reads the list once with the new kind and namespace", async () => {
  const { api, listed } = fakeApi()
  await openCluster(api)
  const box = screen.getByRole("combobox", { name: "Search resources" })
  fireEvent.focus(box)
  await waitFor(() => expect(listed).toContain("c1:namespaces"))
  fireEvent.change(box, { target: { value: "kind=Pod namespace=default" } })
  await waitFor(() => expect(listed).toContain("c1:default/pods"))
  const before = listed.length

  fireEvent.change(box, {
    target: { value: "kind=Service namespace=kube-system" },
  })
  await screen.findByRole("region", { name: "Services" })
  await waitFor(() => expect(listed.length).toBe(before + 1))
  await act(async () => {})
  expect(listed.slice(before)).toEqual(["c1:kube-system/services"])
})

it("pressing Enter in the search box moves to the current result row, in lists and all-kinds results alike", async () => {
  const { api } = fakeApi()
  await openCluster(api)
  const box = screen.getByRole<HTMLInputElement>("combobox", {
    name: "Search resources",
  })

  act(() => box.focus())
  fireEvent.change(box, { target: { value: "kind=Pod pods" } })
  fireEvent.keyDown(box, { key: "Enter" })
  const row = screen.getByRole("cell", { name: "pods-1" }).closest("tr")
  expect(document.activeElement).toBe(row)

  act(() => box.focus())
  fireEvent.change(box, { target: { value: "s-1" } })
  const results = await screen.findByRole("region", { name: "Search results" })
  await within(results).findByRole("cell", { name: "services-1" })
  fireEvent.keyDown(box, { key: "Enter" })
  const current = results.querySelector("tbody tr[tabindex='0']")
  expect(current).toBeTruthy()
  expect(document.activeElement).toBe(current)
})

it("pressing Enter right after writing another kind= stays in the search box, not the previous kind's rows", async () => {
  const { api } = fakeApi()
  await openCluster(api)
  const box = screen.getByRole<HTMLInputElement>("combobox", {
    name: "Search resources",
  })

  act(() => box.focus())
  fireEvent.change(box, { target: { value: "kind=Deployment " } })
  // Until the switch, Pods rows stay shown.
  expect(screen.getByRole("cell", { name: "pods-1" })).toBeTruthy()
  fireEvent.keyDown(box, { key: "Enter" })
  expect(document.activeElement).toBe(box)

  // After switching and finishing reading, move to that kind's rows.
  const cell = await screen.findByRole("cell", { name: "deployments-1" })
  fireEvent.keyDown(box, { key: "Enter" })
  expect(document.activeElement).toBe(cell.closest("tr"))
})

it("after Enter moves from the search box to a row, a held Enter reaching the row does not open details", async () => {
  const { api } = fakeApi()
  await openCluster(api)
  const box = screen.getByRole("combobox", { name: "Search resources" })

  act(() => box.focus())
  fireEvent.keyDown(box, { key: "Enter" })
  const row = screen.getByRole("cell", { name: "pods-1" }).closest("tr")
  if (!row) throw new Error("no rows")
  expect(document.activeElement).toBe(row)

  fireEvent.keyDown(row, { key: "Enter", repeat: true })
  await act(() => new Promise((resolve) => setTimeout(resolve, 50)))
  expect(screen.queryByRole("dialog")).toBeNull()

  // Pressing again opens it.
  fireEvent.keyDown(row, { key: "Enter" })
  expect((await screen.findByRole("dialog")).textContent).toContain("pods-1")
})

// The area enclosing the search box and the button to its right.
const searchArea = (box: HTMLElement) => box.closest("search") as HTMLElement

it("the button by the search box widens the same condition to all kinds and back to the viewed kind only", async () => {
  const { api } = fakeApi()
  await openCluster(api)
  const box = screen.getByRole<HTMLInputElement>("combobox", {
    name: "Search resources",
  })

  fireEvent.change(box, { target: { value: "kind=Pod pods" } })
  const list = screen.getByRole("region", { name: "Pods" })
  expect(within(list).getByText("1 of 1 item")).toBeTruthy()
  fireEvent.click(
    within(searchArea(box)).getByRole("button", { name: "Search all kinds" }),
  )
  expect(box.value).toBe("pods")

  const results = await screen.findByRole("region", { name: "Search results" })
  await within(results).findByRole("cell", { name: "pods-1" })
  fireEvent.click(
    within(searchArea(box)).getByRole("button", { name: "Search Pods only" }),
  )
  expect(box.value).toBe("kind=Pod pods")
  expect(screen.queryByRole("region", { name: "Search results" })).toBeNull()
  expect(
    await within(screen.getByRole("region", { name: "Pods" })).findByText(
      "1 of 1 item",
    ),
  ).toBeTruthy()
})

it("when filtering finds nothing, the only Search all kinds button is the one in the body", async () => {
  const { api } = fakeApi()
  await openCluster(api)
  const box = screen.getByRole("combobox", { name: "Search resources" })

  fireEvent.change(box, { target: { value: "kind=Pod zzz" } })
  expect(screen.getByText("No matches in Pods")).toBeTruthy()
  expect(
    screen.getAllByRole("button", { name: "Search all kinds" }),
  ).toHaveLength(1)
})

it("while switching kinds, shows no non-field x=y guidance using the previous kind's columns", async () => {
  const { api } = fakeApi()
  await openCluster(api)
  const box = screen.getByRole("combobox", { name: "Search resources" })

  act(() => box.focus())
  // The Status column is in Namespaces and not in Pods.
  fireEvent.change(box, { target: { value: "kind=Namespace status=Active" } })
  expect(screen.queryByText(/is not a field here/)).toBeNull()
  await screen.findByRole("region", { name: "Namespaces" })
  await screen.findByRole("cell", { name: "kube-system" })
  expect(screen.queryByText(/is not a field here/)).toBeNull()

  // After switching, judge by that kind's columns and guide.
  fireEvent.change(box, { target: { value: "kind=Namespace stauts=Active" } })
  expect(
    screen.getByText(
      '"stauts" is not a field here, so "stauts=Active" is searched as text. To match a label, type label:stauts=Active.',
    ),
  ).toBeTruthy()
})

it("the filtered count is announced after typing stops; choosing a kind on the left alone announces nothing", async () => {
  const { api } = fakeApi()
  await openCluster(api)
  const box = screen.getByRole("combobox", { name: "Search resources" })
  const announced = () =>
    box.closest("search")?.querySelector('[role="status"]')?.textContent

  fireEvent.change(box, { target: { value: "kind=Pod pods" } })
  expect(announced()).toBe("")
  await waitFor(() => expect(announced()).toBe("1 of 1 item"))

  // All-kinds results read the same N matches as the heading.
  fireEvent.change(box, { target: { value: "pods" } })
  expect(announced()).toBe("")
  await waitFor(() => expect(announced()).toBe("1 match"))

  // An unfiltered list is not read (resetting to default, choosing a kind on the left).
  fireEvent.click(screen.getByRole("button", { name: "Clear search" }))
  expect(box).toHaveProperty("value", "kind=Pod ")
  fireEvent.click(screen.getByRole("button", { name: "Services" }))
  expect(box).toHaveProperty("value", "kind=Service ")
  await screen.findByRole("cell", { name: "services-1" })
  await act(() => new Promise((resolve) => setTimeout(resolve, 600)))
  expect(announced()).toBe("")
})

it("while a trailing kind= value leaves the kind undetermined, Enter does not move to the previous kind's rows", async () => {
  const { api } = fakeApi()
  await openCluster(api)
  const box = screen.getByRole<HTMLInputElement>("combobox", {
    name: "Search resources",
  })

  // Partial, mistyped or unknown kinds (no trailing space).
  for (const text of ["kind=Dep", "kind=Deploymnet", "kind=Foo"]) {
    act(() => box.focus())
    fireEvent.change(box, { target: { value: text } })
    // Rows of the previous kind (Pods) stay shown unfiltered.
    expect(screen.getByRole("cell", { name: "pods-1" })).toBeTruthy()
    fireEvent.keyDown(box, { key: "Enter" })
    expect(document.activeElement, text).toBe(box)
  }
})

it("switching scope with the search box button focuses the paired button or heading; switching by typing does not", async () => {
  const { api } = fakeApi()
  await openCluster(api)
  const box = screen.getByRole<HTMLInputElement>("combobox", {
    name: "Search resources",
  })

  fireEvent.change(box, { target: { value: "kind=Pod pods" } })
  const searchAll = within(searchArea(box)).getByRole("button", {
    name: "Search all kinds",
  })
  act(() => searchAll.focus())
  fireEvent.click(searchAll)
  await screen.findByRole("region", { name: "Search results" })
  expect(document.activeElement).toBe(
    within(searchArea(box)).getByRole("button", { name: "Search Pods only" }),
  )

  // The list returned to is still loading and has no Search all kinds, so move to the heading.
  fireEvent.click(
    within(searchArea(box)).getByRole("button", { name: "Search Pods only" }),
  )
  const list = await screen.findByRole("region", { name: "Pods" })
  expect(document.activeElement).toBe(
    within(list).getByRole("heading", { name: "Pods" }),
  )

  // Same for the body button when nothing is found.
  fireEvent.change(box, { target: { value: "kind=Pod zzz" } })
  fireEvent.click(screen.getByRole("button", { name: "Search all kinds" }))
  await screen.findByRole("region", { name: "Search results" })
  expect(document.activeElement).toBe(
    screen.getByRole("button", { name: "Search Pods only" }),
  )

  // When switching by typing in the search box, stay in the search box.
  act(() => box.focus())
  fireEvent.change(box, { target: { value: "kind=Pod zzz" } })
  await screen.findByRole("region", { name: "Pods" })
  expect(document.activeElement).toBe(box)
  fireEvent.change(box, { target: { value: "zzz" } })
  await screen.findByRole("region", { name: "Search results" })
  expect(document.activeElement).toBe(box)
})

it("choosing a kind on the left with the context namespace set announces no count; adding a condition does", async () => {
  const { api } = fakeApi()
  const connect = api.connect
  api.connect = async (...args) => {
    const result = await connect(...args)
    return result.kind === "connected"
      ? { ...result, connection: { ...result.connection, namespace: "team-a" } }
      : result
  }
  await openCluster(api)
  const box = screen.getByRole<HTMLInputElement>("combobox", {
    name: "Search resources",
  })
  const announced = () =>
    box.closest("search")?.querySelector('[role="status"]')?.textContent
  expect(box.value).toBe("kind=Pod namespace=team-a ")

  fireEvent.click(screen.getByRole("button", { name: "Services" }))
  expect(box.value).toBe("kind=Service namespace=team-a ")
  const list = await screen.findByRole("region", { name: "Services" })
  await within(list).findByRole("cell", { name: "services-1" })
  // The heading count and the button beside the search box are shown in the filtered form as
  // before.
  expect(within(list).getByText("1 of 1 item")).toBeTruthy()
  expect(
    within(searchArea(box)).getByRole("button", { name: "Search all kinds" }),
  ).toBeTruthy()
  await act(() => new Promise((resolve) => setTimeout(resolve, 600)))
  expect(announced()).toBe("")

  fireEvent.change(box, {
    target: { value: "kind=Service namespace=team-a services" },
  })
  await waitFor(() => expect(announced()).toBe("1 of 1 item"))
})
