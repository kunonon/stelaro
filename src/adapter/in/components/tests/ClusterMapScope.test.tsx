import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react"
import { type ComponentProps, useState } from "react"
import { afterEach, expect, it, vi } from "vitest"
import type { MapResult } from "@/adapter/in/components/map/map-result"
import { StatefulClusterMap } from "@/adapter/in/components/tests/StatefulClusterMap"
import type { ClusterMapData, MapFailure } from "@/domain/cluster-map"
import { data, mapPod } from "@/domain/tests/cluster-map-data"

afterEach(cleanup)

const failure = (kind: string, over: Partial<MapFailure> = {}): MapFailure => ({
  kind,
  reason: `${kind.toLowerCase()} is forbidden`,
  partial: false,
  refused: true,
  ...over,
})

function show(
  map: ClusterMapData | null,
  props: Partial<ComponentProps<typeof StatefulClusterMap>> = {},
) {
  const onScopeChange = vi.fn()
  const view = render(
    <StatefulClusterMap
      data={map}
      loading={false}
      progress={null}
      reading={false}
      error=""
      onRefresh={() => {}}
      onOpen={() => {}}
      onShowNamespace={() => {}}
      scope={map?.scope ?? null}
      onScopeChange={onScopeChange}
      {...props}
    />,
  )
  return { ...view, onScopeChange }
}

const button = (name: string) => screen.getByRole("button", { name })
const policy = (name: string, spec: unknown) => ({
  kind: "NetworkPolicy",
  metadata: { name, namespace: "team-a", uid: `np-${name}` },
  spec,
})

it("shows the current scope in the heading, and changes it by typing a name or pressing a candidate", async () => {
  const onScopeOpen = vi.fn()
  const { onScopeChange } = show(data({}), {
    namespaces: ["team-a", "team-b"],
    onScopeOpen,
  })
  const trigger = button("Map scope: All namespaces")
  expect(trigger.textContent).toContain("All namespaces")
  fireEvent.click(trigger)
  expect(onScopeOpen).toHaveBeenCalledTimes(1)

  const input = await screen.findByRole("textbox", { name: "Namespace name" })
  fireEvent.change(input, { target: { value: "-b" } })
  const scopes = within(screen.getByRole("dialog", { name: "Map scope" }))
  expect(scopes.queryByRole("button", { name: "team-a" })).toBeNull()
  fireEvent.click(scopes.getByRole("button", { name: "team-b" }))
  expect(onScopeChange).toHaveBeenLastCalledWith("team-b")

  // A name not among the candidates can also be typed and confirmed with Enter. A similar candidate
  // is not chosen instead.
  fireEvent.click(trigger)
  const again = await screen.findByRole("textbox", { name: "Namespace name" })
  fireEvent.change(again, { target: { value: " Team " } })
  screen.getByText("Press Enter to open team.")
  const form = again.closest("form")
  if (!form) throw new Error("no form")
  fireEvent.submit(form)
  expect(onScopeChange).toHaveBeenLastCalledWith("team")
})

it("shows traffic with another namespace only as not loaded on a scoped map, writing neither allowed nor blocked", () => {
  show(
    data({
      scope: "team-a",
      namespaces: [
        {
          kind: "Namespace",
          metadata: { name: "team-a", uid: "ns", labels: {} },
        },
      ],
      pods: [
        mapPod("team-a", "web", { labels: { app: "web" } }),
        mapPod("team-a", "db"),
      ],
      // A policy that accepts only from team-b. team-b is not read, so it can be called neither
      // allowed nor blocked.
      networkPolicies: [
        policy("from-b", {
          podSelector: { matchLabels: { app: "web" } },
          ingress: [
            {
              from: [
                {
                  namespaceSelector: {
                    matchLabels: { "kubernetes.io/metadata.name": "team-b" },
                  },
                },
              ],
            },
          ],
        }),
      ],
    }),
  )
  screen.getByText("Namespace team-a · 2 workloads")
  screen.getByText(/Only team-a is loaded\. Pods and policies in other/)

  fireEvent.click(screen.getByTitle(/^Pod web: .*\(ok\)$/))
  const panel = screen.getByRole("complementary", { name: "Selection" })
  const others = within(panel).getAllByText("Other namespaces")
  // One line per direction.
  expect(others).toHaveLength(2)
  for (const term of others)
    expect(term.nextElementSibling?.textContent).toBe("not loaded")
  // An unread namespace appears in neither the allowed list, the blocked list, nor the arrows.
  expect(panel.textContent).not.toContain("team-b")
  expect(document.querySelector("[data-edge*='team-b']")).toBeNull()
  expect(document.querySelector("[data-edge^='in/ns/']")).toBeNull()
})

it("shows no Other namespaces row on a map that read everything", () => {
  show(data({ pods: [mapPod("team-a", "web")] }))
  fireEvent.click(screen.getByTitle(/^Pod web: .*\(ok\)$/))
  expect(screen.queryByText("Other namespaces")).toBeNull()
  screen.getByText(/This cluster has no NetworkPolicy/)
})

it("NetworkPolicy text on a scoped map makes no claim about the whole cluster", () => {
  show(data({ scope: "team-a", pods: [mapPod("team-a", "web")] }))
  screen.getByText(
    /Namespace team-a has no NetworkPolicy, so no NetworkPolicy restricts traffic between its pods\./,
  )
  expect(screen.queryByText(/This cluster has no/)).toBeNull()
})

it("shows a button for only the context namespace, or one to choose, when the whole read is rejected entirely", async () => {
  const error = "failed to read Namespace: namespaces is forbidden"
  const first = show(null, {
    error,
    refused: ["Namespace", "Pod"],
    contextNamespace: "team-a",
  })
  screen.getByText(
    "Not allowed to list Namespace, Pod. Not retried automatically. Use Refresh to try again. You may still have access to a single namespace.",
  )
  fireEvent.click(button("Show only team-a"))
  expect(first.onScopeChange).toHaveBeenCalledWith("team-a")
  // The pressed button disappears, so move focus to the scope button, which is always there.
  expect(document.activeElement).toBe(button("Map scope: All namespaces"))
  first.unmount()

  const second = show(null, { error, refused: ["Pod"] })
  fireEvent.click(button("Choose a namespace"))
  await screen.findByRole("textbox", { name: "Namespace name" })
  second.unmount()

  // Not shown for failures other than permissions.
  show(null, { error: "failed to read Namespace: connection refused" })
  expect(
    screen.queryByRole("button", { name: /Show only|Choose a/ }),
  ).toBeNull()
})

it("shows a namespace chooser next to the note when Pods are rejected or cut off at the limit, but not on a scoped map", () => {
  const forbidden = { failed: [failure("Pod")] }
  const pods = show(data(forbidden))
  const note = screen.getByText(/^Not allowed to list Pod\./)
  expect(note.textContent).toContain("Use Refresh to try again.")
  expect(note.textContent).toContain("pod is forbidden")
  // Lack of permission is not put in the red Could not read.
  expect(note.className).not.toContain("destructive")
  expect(screen.queryByText(/Could not read:/)).toBeNull()
  within(note).getByRole("button", { name: "Choose a namespace" })
  pods.unmount()

  const capped = show(data({ truncated: ["Pod"] }))
  button("Choose a namespace")
  capped.unmount()

  show(data({ scope: "team-a", ...forbidden, truncated: ["Pod"] }))
  screen.getByText(/^Not allowed to list Pod\./)
  expect(
    screen.queryByRole("button", { name: "Choose a namespace" }),
  ).toBeNull()
})

it("reports in one line on a scoped map that Argo CD was rejected or that outside the scope was not read", () => {
  const argoCd = { applications: [], applicationSets: [], appProjects: [] }
  const base = { scope: "team-a", argoCd, pods: [mapPod("team-a", "web")] }
  const readable = show(data(base))
  screen.getByText(
    "Argo CD applications outside team-a are not loaded, so sync marks may be missing.",
  )
  readable.unmount()

  show(
    data({
      ...base,
      failed: ["Application", "ApplicationSet", "AppProject"].map((kind) =>
        failure(kind),
      ),
    }),
  )
  screen.getByText(
    "Argo CD applications are not shown, because this account cannot list them in team-a.",
  )
  expect(screen.queryByText(/Not allowed to list|Could not read/)).toBeNull()
  // Do not report what could not be read as 0.
  expect(screen.queryByText(/0 Argo CD applications/)).toBeNull()
})

it("tells a missing namespace from an empty one, and allows moving to the whole map", () => {
  const missing = show(data({ scope: "team-a", missing: true }))
  screen.getByText("Namespace team-a was not found.")
  expect(screen.queryByText(/No workloads/)).toBeNull()
  expect(screen.queryByRole("region", { name: "Map canvas" })).toBeNull()
  fireEvent.click(button("Show all namespaces"))
  expect(missing.onScopeChange).toHaveBeenCalledWith(null)
  missing.unmount()

  const empty = show(data({ scope: "team-a" }))
  screen.getByText("No workloads, services or ingresses in team-a.")
  expect(screen.queryByText(/No matches|Nothing to show/)).toBeNull()
  empty.unmount()

  // When only kinds unrelated to the content are rejected, do not say it could not be read.
  const argoCd = show(
    data({
      scope: "team-a",
      failed: [failure("Application"), failure("AppProject")],
    }),
  )
  screen.getByText("No workloads, services or ingresses in team-a.")
  argoCd.unmount()

  const pods = show(data({ scope: "team-a", failed: [failure("Pod")] }))
  screen.getByText(
    "No workloads, services or ingresses could be read in team-a.",
  )
  pods.unmount()

  // If Namespace cannot be read, say neither that it does not exist nor that it does.
  show(data({ scope: "team-a", failed: [failure("Namespace")] }))
  screen.getByText(
    /ingresses in team-a\. Whether namespace team-a exists could not be checked\./,
  )
})

it("clears the selection and keeps the typed text when the scope changes", () => {
  const props = {
    loading: false,
    progress: null,
    reading: false,
    error: "",
    onRefresh: () => {},
    onOpen: () => {},
    onShowNamespace: () => {},
  }
  const pods = [mapPod("team-a", "web")]
  const { rerender } = render(
    <StatefulClusterMap {...props} data={data({ pods })} scope={null} />,
  )
  fireEvent.change(screen.getByRole("textbox", { name: "Filter map" }), {
    target: { value: "web" },
  })
  fireEvent.click(screen.getByTitle(/^Pod web: .*\(ok\)$/))
  screen.getByRole("complementary", { name: "Selection" })
  rerender(
    <StatefulClusterMap
      {...props}
      data={data({ pods, scope: "team-a" })}
      scope="team-a"
    />,
  )
  screen.getByRole("complementary", { name: "Legend" })
  expect(
    screen.getByRole<HTMLInputElement>("textbox", { name: "Filter map" }).value,
  ).toBe("web")
})

it("keeps the right panel result while a target is selected, returns to the heading with Back, and closes both with ×", async () => {
  const onResultClose = vi.fn()
  const map = data({ pods: [mapPod("team-a", "web")] })
  const result = {
    id: "r",
    title: "Shared causes",
    content: () => <p>node-3</p>,
  }
  show(map, { result, onResultClose })
  const content = screen.getByText("node-3")
  const panel = screen.getByRole("complementary", { name: "Shared causes" })
  expect(panel.style.width).toBe("384px")

  fireEvent.click(screen.getByTitle(/^Pod web: .*\(ok\)$/))
  // The result is only hidden, not recreated (the scroll position is kept).
  expect(screen.getByText("node-3")).toBe(content)
  expect(content.closest("[hidden]")).not.toBeNull()
  const back = button("Back to Shared causes")
  back.focus()
  fireEvent.click(back)
  expect(content.closest("[hidden]")).toBeNull()
  await waitFor(() =>
    expect(document.activeElement?.textContent).toBe("Shared causes"),
  )
  expect(onResultClose).not.toHaveBeenCalled()

  fireEvent.click(screen.getByTitle(/^Pod web: .*\(ok\)$/))
  fireEvent.click(button("Clear selection"))
  expect(onResultClose).toHaveBeenCalledTimes(1)
  fireEvent.click(button("Close Shared causes"))
  expect(onResultClose).toHaveBeenCalledTimes(2)
})

it("resizes the right panel with keys, with a default of 288px for a target alone", () => {
  show(data({ pods: [mapPod("team-a", "web")] }))
  const panel = screen.getByRole("complementary", { name: "Legend" })
  expect(panel.style.width).toBe("288px")
  vi.spyOn(panel, "getBoundingClientRect").mockReturnValue({
    width: 288,
  } as DOMRect)
  fireEvent.keyDown(
    screen.getByRole("separator", { name: "Resize the map panel" }),
    { key: "ArrowLeft" },
  )
  expect(panel.style.width).toBe("304px")
})

it("shows menu items and row marks only when they are passed", async () => {
  const map = data({ pods: [mapPod("team-a", "web")] })
  const without = show(map)
  expect(screen.queryByRole("button", { name: "Filter" })).toBeNull()
  expect(screen.queryByRole("button", { name: "More" })).toBeNull()
  without.unmount()

  show(map, {
    filterEntries: [{ id: "node", label: "Node…", select: () => {} }],
    moreEntries: [{ id: "base", label: "Set baseline", select: () => {} }],
    rowMarks: new Map([
      ["Pod/team-a/web", [{ id: "hpa", text: "HPA 2-5", title: "Scaled" }]],
    ]),
  })
  button("Filter")
  button("More")
  expect(screen.getByText("HPA 2-5").title).toBe("Scaled")
})

it("shows that re-reading stopped after being rejected, and a scope chooser, even if a previously read map remains", () => {
  show(data({ pods: [mapPod("team-a", "web")] }), {
    error: "failed to read Pod: pods is forbidden",
    refused: ["Pod"],
  })
  screen.getByText(/^Could not refresh the map: /)
  screen.getByText(/^Not allowed to list Pod\. Not retried automatically\./)
  button("Choose a namespace")
})

// Map where a result can be closed or swapped for another.
function ResultMap({ map }: { map: ClusterMapData }) {
  const [result, setResult] = useState<MapResult | null>(null)
  const resultOf = (id: string): MapResult => ({
    id,
    title: `Result ${id}`,
    content: (select) => (
      <button
        type="button"
        onClick={() => select({ type: "namespace", name: "team-a" })}
      >
        Go to team-a
      </button>
    ),
  })
  return (
    <>
      <button type="button" onClick={() => setResult(resultOf("1"))}>
        Run 1
      </button>
      <button type="button" onClick={() => setResult(resultOf("2"))}>
        Run 2
      </button>
      <StatefulClusterMap
        data={map}
        loading={false}
        progress={null}
        reading={false}
        error=""
        onRefresh={() => {}}
        onOpen={() => {}}
        onShowNamespace={() => {}}
        result={result}
        onResultClose={() => setResult(null)}
      />
    </>
  )
}

it("moves focus to the target heading from a result line, and to the result heading on return", () => {
  render(<ResultMap map={data({ pods: [mapPod("team-a", "web")] })} />)
  fireEvent.click(button("Run 1"))
  const row = button("Go to team-a")
  row.focus()
  fireEvent.click(row)
  const panel = screen.getByRole("complementary", { name: "Selection" })
  // The pressed button remains hidden, so do not leave focus on it.
  expect(row.closest("[hidden]")).not.toBeNull()
  expect(document.activeElement).toBe(panel.querySelector("h3"))

  const back = button("Back to Result 1")
  back.focus()
  fireEvent.click(back)
  expect(document.activeElement?.textContent).toBe("Result 1")
  expect(button("Go to team-a")).toBe(row)
})

it("returns focus to the map when the result is closed with ×", () => {
  render(<ResultMap map={data({ pods: [mapPod("team-a", "web")] })} />)
  fireEvent.click(button("Run 1"))
  const close = button("Close Result 1")
  close.focus()
  fireEvent.click(close)
  screen.getByRole("complementary", { name: "Legend" })
  expect(document.activeElement).toBe(
    screen.getByRole("region", { name: "Map canvas" }),
  )
})

it("clears the selection and shows the result when a new result arrives with a target selected", () => {
  render(<ResultMap map={data({ pods: [mapPod("team-a", "web")] })} />)
  for (const id of ["1", "2"]) {
    fireEvent.click(screen.getByTitle(/^Pod web: .*\(ok\)$/))
    const clear = button("Clear selection")
    clear.focus()
    fireEvent.click(button(`Run ${id}`))
    screen.getByRole("complementary", { name: `Result ${id}` })
    expect(button("Go to team-a").closest("[hidden]")).toBeNull()
    expect(document.activeElement?.textContent).toBe(`Result ${id}`)
  }
})

it("moves from the scope name field to candidates with the up and down arrows, listing only matching candidates while typing", async () => {
  show(data({}), { namespaces: ["team-a", "team-b"] })
  fireEvent.click(button("Map scope: All namespaces"))
  const input = await screen.findByRole("textbox", { name: "Namespace name" })
  fireEvent.change(input, { target: { value: "team-" } })
  input.focus()
  const press = (key: string) =>
    fireEvent.keyDown(document.activeElement ?? input, { key })
  // WebKit reports the key that ends an IME conversion this way.
  fireEvent.keyDown(input, { key: "ArrowDown", keyCode: 229 })
  expect(document.activeElement).toBe(input)
  press("ArrowDown")
  expect(document.activeElement).toBe(button("team-a"))
  press("ArrowDown")
  press("ArrowDown")
  expect(document.activeElement).toBe(button("team-b"))
  press("ArrowUp")
  press("ArrowUp")
  expect(document.activeElement).toBe(input)
})
