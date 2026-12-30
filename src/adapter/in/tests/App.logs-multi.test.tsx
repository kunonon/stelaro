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
  fakeApi,
  nextFrame,
  openCluster,
} from "@/adapter/in/tests/fake-cluster-api"
import type { ResourceTable } from "@/domain/resource"
import type { ReadOutcome } from "@/port/cluster-api"

vi.mock("@/adapter/in/ui/terminal", () => import("@/adapter/in/tests/fake-ui"))
vi.mock(
  "@/adapter/in/ui/code-editor",
  () => import("@/adapter/in/tests/fake-ui"),
)

afterEach(cleanup)

interface FakePod {
  name: string
  containers?: string[]
  revision?: string
}

const at = (second: number) =>
  `2026-12-23T10:00:${String(second).padStart(2, "0")}.000000000Z`

const tableOf = (rows: ResourceTable["rows"]): ResourceTable => ({
  columns: ["Status", "Ready"],
  rows,
  truncated: false,
})
const podRow = (
  { name, containers = ["app"], revision }: FakePod,
  namespace = "shop",
) => ({
  key: `${name}-uid`,
  name,
  namespace,
  cells: ["Running", "1/1"],
  object: {
    metadata: {
      labels: { "controller-revision-hash": revision },
      ownerReferences: [
        { kind: "StatefulSet", uid: "uid-of-body", controller: true },
      ],
    },
    spec: { containers: containers.map((name) => ({ name })) },
    status: { phase: "Running" },
  },
})

// Opens the StatefulSet web and shows Logs. The template has only the app container.
async function openLogs(
  pods: FakePod[],
  answers: Record<
    string,
    (namespace?: string) => ReadOutcome<{ table: ResourceTable }>
  > = {},
) {
  const fake = fakeApi()
  const state = { pods, observed: true }
  const readCalls: string[] = []
  const baseList = fake.api.listResources
  fake.api.listResources = async (connectionId, kind, field, label, ...rest) =>
    kind.kind === "Pod" && label
      ? tableOf(state.pods.map((pod) => podRow(pod)))
      : baseList(connectionId, kind, field, label, ...rest)
  const baseGet = fake.api.getResource
  fake.api.getResource = async (connectionId, target) => {
    const body = (await baseGet(connectionId, target)) as {
      metadata: object
    }
    return {
      ...body,
      metadata: { ...body.metadata, generation: 2 },
      spec: {
        replicas: state.pods.length,
        selector: { matchLabels: { app: "web" } },
        template: { spec: { containers: [{ name: "app" }] } },
      },
      status: {
        updateRevision: "web-new",
        replicas: state.pods.length,
        observedGeneration: state.observed ? 2 : 1,
      },
    }
  }
  fake.api.readObjects = async (_connectionId, kind, { namespace }) => {
    readCalls.push(`${namespace}/${kind.plural}`)
    return (
      answers[kind.kind]?.(namespace) ?? {
        kind: "read",
        readAt: 0,
        table: tableOf([]),
      }
    )
  }
  await openCluster(fake.api)
  fireEvent.click(screen.getByRole("button", { name: "StatefulSets" }))
  fireEvent.click(await screen.findByRole("cell", { name: "statefulsets-1" }))
  fireEvent.click(await screen.findByRole("tab", { name: "Logs" }))
  await waitFor(() => expect(fake.startedLogs.length).toBeGreaterThan(0))
  const say = (pod: string, second: number, text: string) =>
    act(() =>
      fake.logs.byPod.get(pod)?.({
        kind: "lines",
        lines: [{ time: at(second), text }],
      }),
    )
  return { ...fake, state, readCalls, say }
}

const select = (name: string) =>
  screen.getByRole<HTMLSelectElement>("combobox", { name })
const optionsOf = (name: string) =>
  [...select(name).options].map((option) => option.textContent)
const choose = (name: string, option: string) => {
  const found = [...select(name).options].find(
    ({ textContent }) => textContent === option,
  )
  fireEvent.change(select(name), { target: { value: found?.value } })
}
const showNames = async (label: string) => {
  fireEvent.click(screen.getByRole("button", { name: "Display" }))
  const box = await screen.findByRole("checkbox", { name: label })
  if (!(box as HTMLInputElement).checked) fireEvent.click(box)
}
// After Display is opened, lines are drawn one by one, so there is no newline character between
// lines.
const logText = () => {
  const box = screen.getByRole("log")
  const rows = [...(box.firstElementChild?.children ?? [])]
  return rows.length > 0
    ? rows.map(({ textContent }) => textContent).join("\n")
    : box.textContent
}

it("All containers also follows injected containers not in the template, and labels lines with container names", async () => {
  const { logTargets, stoppedLogs } = await openLogs([
    { name: "web-0", containers: ["app", "istio-proxy"] },
    { name: "web-1", containers: ["app", "istio-proxy", "extra"] },
  ])
  expect(optionsOf("Container")).toEqual([
    "All containers",
    "app",
    "istio-proxy",
    "extra",
    "Choose containers…",
  ])
  choose("Container", "All containers")
  await waitFor(() => expect(logTargets).toHaveLength(7))
  expect(stoppedLogs).toHaveLength(2)
  // Containers not in that Pod are not followed.
  expect(
    logTargets.slice(2).map(({ pod, container }) => `${pod} ${container}`),
  ).toEqual([
    "web-0 app",
    "web-0 istio-proxy",
    "web-1 app",
    "web-1 istio-proxy",
    "web-1 extra",
  ])
  await showNames("Pod and container names")
})

it("containers removed in Choose containers stop being followed and the rest re-read; the last cannot be removed", async () => {
  const { logTargets } = await openLogs([
    { name: "web-0", containers: ["app", "proxy", "extra"] },
  ])
  choose("Container", "All containers")
  await waitFor(() => expect(logTargets).toHaveLength(4))
  choose("Container", "Choose containers…")
  const chooser = await screen.findByRole("dialog", {
    name: "Containers to follow",
  })
  fireEvent.click(within(chooser).getByRole("checkbox", { name: "proxy" }))
  await waitFor(() => expect(logTargets).toHaveLength(6))
  expect(logTargets.slice(4).map(({ container }) => container)).toEqual([
    "app",
    "extra",
  ])
  expect(optionsOf("Container")).toContain("2 of 3 containers")
  fireEvent.click(within(chooser).getByRole("checkbox", { name: "extra" }))
  await waitFor(() => expect(select("Container").value).toBe("app"))
  expect(within(chooser).getByRole("checkbox", { name: "app" })).toHaveProperty(
    "disabled",
    true,
  )
})

it("with two versions shows New and Previous revision, marks lines and adds later Pods without removing lines", async () => {
  const { state, logTargets, say, api } = await openLogs([
    { name: "web-0", revision: "web-old" },
    { name: "web-1", revision: "web-new" },
  ])
  await waitFor(() =>
    expect(optionsOf("Pod")).toEqual([
      "All pods",
      "New revision (1 pod)",
      "Previous revision (1 pod)",
      "web-0",
      "web-1",
      "Add workloads…",
    ]),
  )
  await showNames("Pod names")
  say("web-0", 1, "a")
  say("web-1", 2, "b")
  await nextFrame()
  expect(logText()).toBe("[web-0 old] a\n[web-1 new] b")

  // web-0 was recreated with a new version. The marks on lines of the previous version do not
  // change.
  state.pods = [
    { name: "web-0", revision: "web-new" },
    { name: "web-1", revision: "web-new" },
  ]
  // The uid changes even with the same name.
  const listed = state.pods.map((pod) => podRow(pod))
  listed[0].key = "web-0-again"
  api.listResources = async () => tableOf(listed)
  act(() => screen.getByRole("button", { name: /^Refresh/ }).click())
  await waitFor(() => expect(logTargets).toHaveLength(3))
  expect(logTargets[2]).toMatchObject({ pod: "web-0", uid: "web-0-again" })
  say("web-0", 3, "c")
  await nextFrame()
  expect(logText()).toBe("[web-0 old] a\n[web-1 new] b\n[web-0 new] c")
  expect(optionsOf("Pod")).not.toContain("New revision (2 pods)")
})

it("choosing Previous revision follows only that version's Pods", async () => {
  const { logTargets } = await openLogs([
    { name: "web-0", revision: "web-old" },
    { name: "web-1", revision: "web-new" },
  ])
  await waitFor(() =>
    expect(optionsOf("Pod")).toContain("Previous revision (1 pod)"),
  )
  const before = logTargets.length
  choose("Pod", "Previous revision (1 pod)")
  await waitFor(() => expect(logTargets).toHaveLength(before + 1))
  expect(logTargets[before].pod).toBe("web-0")
})

it("right after a template change, while the new version is unknown, shows no marks or version choices", async () => {
  const { state, say } = await openLogs([
    { name: "web-0", revision: "web-old" },
    { name: "web-1", revision: "web-new" },
  ])
  await waitFor(() =>
    expect(optionsOf("Pod")).toContain("New revision (1 pod)"),
  )
  await showNames("Pod names")
  say("web-0", 1, "a")
  await nextFrame()
  expect(logText()).toBe("[web-0 old] a")

  state.observed = false
  fireEvent.click(screen.getByRole("button", { name: /^Refresh/ }))
  await waitFor(() =>
    expect(optionsOf("Pod")).not.toContain("New revision (1 pod)"),
  )
  expect(logText()).toBe("[web-0] a")
})

it("keeps the selected version after the update leaves one side, and a version with no Pods cannot be chosen", async () => {
  const { state } = await openLogs([
    { name: "web-0", revision: "web-old" },
    { name: "web-1", revision: "web-new" },
  ])
  await waitFor(() =>
    expect(optionsOf("Pod")).toContain("New revision (1 pod)"),
  )
  choose("Pod", "New revision (1 pod)")
  state.pods = [{ name: "web-1", revision: "web-new" }]
  fireEvent.click(screen.getByRole("button", { name: /^Refresh/ }))
  await waitFor(() =>
    expect(optionsOf("Pod")).toEqual([
      "All pods",
      "New revision (1 pod)",
      "web-1",
      "Add workloads…",
    ]),
  )
  expect(select("Pod").selectedOptions[0].textContent).toBe(
    "New revision (1 pod)",
  )
})

it("Add workloads adds workloads of another namespace, lists them named and reports those without matches", async () => {
  const deployment = {
    key: "api-deploy",
    name: "api",
    namespace: "default",
    cells: [],
    object: {
      spec: {
        selector: { matchLabels: { app: "api" } },
        template: { spec: { containers: [{ name: "main" }] } },
      },
    },
  }
  const { logTargets, readCalls, say } = await openLogs([{ name: "web-0" }], {
    Deployment: (namespace) =>
      namespace === "default"
        ? { kind: "read", readAt: 0, table: tableOf([deployment]) }
        : { kind: "refused", code: 403, error: "denied", retryable: false },
    Pod: () => ({
      kind: "read",
      readAt: 0,
      table: tableOf([
        podRow({ name: "api-1", containers: ["main"] }, "default"),
      ]),
    }),
  })
  choose("Pod", "Add workloads…")
  const work = await screen.findByRole("region", {
    name: "Add workloads to the logs",
  })
  // Even if some kinds cannot be read, show the reason and continue.
  expect(
    await within(work).findByText("Deployments could not be read: denied"),
  ).toBeTruthy()
  await waitFor(() => within(work).getByRole("combobox", { name: "Namespace" }))
  fireEvent.change(select("Namespace"), { target: { value: "default" } })
  fireEvent.click(
    await within(work).findByRole("button", { name: "Add Deployment api" }),
  )
  expect(document.activeElement).toBe(
    within(work).getByRole("textbox", { name: "Filter by name" }),
  )
  fireEvent.click(screen.getByRole("button", { name: /^Back to StatefulSet/ }))
  await waitFor(() =>
    expect(logTargets[logTargets.length - 1]).toMatchObject({
      namespace: "default",
      pod: "api-1",
      container: "main",
    }),
  )
  expect(readCalls).toContain("default/pods")
  expect(screen.getByText("Also following api (default)")).toBeTruthy()

  await showNames("Workload, pod and container names")
  say("web-0", 1, "req-1 in")
  say("api-1", 2, "req-1 out")
  say("web-0", 3, "req-2 in")
  await nextFrame()
  expect(logText()).toBe(
    "[statefulsets-1/web-0 app] req-1 in\n[api/api-1 main] req-1 out\n[statefulsets-1/web-0 app] req-2 in",
  )
  fireEvent.change(screen.getByRole("textbox", { name: "Find in logs" }), {
    target: { value: "req-2" },
  })
  expect(
    await screen.findByText("No match in the lines read from api."),
  ).toBeTruthy()
})

it("shows the leader Pod in the select; a connection that cannot read Leases reads once and shows nothing", async () => {
  const lease = {
    key: "l",
    name: "web-controller",
    namespace: "shop",
    cells: [],
    object: {
      spec: { holderIdentity: "web-1_0a1b", leaseTransitions: 3 },
    },
  }
  await openLogs([{ name: "web-0" }, { name: "web-1" }], {
    Lease: () => ({ kind: "read", readAt: 0, table: tableOf([lease]) }),
  })
  await waitFor(() =>
    expect(optionsOf("Pod")).toContain("web-1 (leader, web-controller)"),
  )
  fireEvent.click(screen.getByRole("tab", { name: "Overview" }))
  expect(
    await screen.findByText("web-1 (Lease web-controller), 3 leader changes"),
  ).toBeTruthy()
  cleanup()

  const { readCalls } = await openLogs([{ name: "web-0" }], {
    Lease: () => ({
      kind: "refused",
      code: 403,
      error: "leases is forbidden",
      retryable: false,
    }),
  })
  fireEvent.click(screen.getByRole("tab", { name: "Overview" }))
  fireEvent.click(screen.getByRole("button", { name: /^Refresh/ }))
  await act(async () => {})
  expect(readCalls.filter((call) => call.endsWith("/leases"))).toHaveLength(1)
  expect(screen.queryByText(/leases is forbidden/)).toBeNull()
})

const refresh = () =>
  fireEvent.click(screen.getByRole("button", { name: /^Refresh/ }))

// Deployments that can be added.
const deployments = (...names: string[]) => ({
  kind: "read" as const,
  readAt: 0,
  table: tableOf(
    names.map((name) => ({
      key: `${name}-deploy`,
      name,
      namespace: "shop",
      cells: [],
      object: {
        spec: {
          selector: { matchLabels: { app: name } },
          template: {
            spec: {
              containers: [{ name: name === "parent" ? "app" : "main" }],
            },
          },
        },
      },
    })),
  ),
})
const podsRead = (...pods: FakePod[]) => ({
  kind: "read" as const,
  readAt: 0,
  table: tableOf(pods.map((pod) => podRow(pod))),
})
const denied = {
  kind: "refused" as const,
  code: 403,
  error: "pods is forbidden",
  retryable: false,
}
const addWorkload = async (name: string) => {
  choose("Pod", "Add workloads…")
  fireEvent.click(
    await screen.findByRole("button", { name: `Add Deployment ${name}` }),
  )
}
const back = () =>
  fireEvent.click(screen.getByRole("button", { name: /^Back to StatefulSet/ }))

it("adding workloads with overlapping Pods starts only one follow, stopped on leaving", async () => {
  const { startedLogs, stoppedLogs } = await openLogs([{ name: "web-0" }], {
    Deployment: () => deployments("parent"),
    Pod: () => podsRead({ name: "web-0" }),
  })
  await addWorkload("parent")
  back()
  expect(
    await screen.findByText(
      /The logs of parent are already shown under another workload/,
    ),
  ).toBeTruthy()
  // Leaving and returning restarts everything.
  fireEvent.click(screen.getByRole("tab", { name: "Overview" }))
  await waitFor(() => expect(stoppedLogs.length).toBe(startedLogs.length))
  const before = startedLogs.length
  fireEvent.click(screen.getByRole("tab", { name: "Logs" }))
  await waitFor(() => expect(startedLogs.length).toBeGreaterThan(before))
  await act(async () => {})
  expect(startedLogs).toHaveLength(before + 1)
  fireEvent.click(screen.getByRole("tab", { name: "Overview" }))
  await waitFor(() => expect(stoppedLogs).toHaveLength(before + 1))
})

it.each(["istio-proxy", "2 of 3 containers"])(
  "if Pods drop to 0 while %s is selected, keeps the selection and read lines",
  async (chosen) => {
    const pods = [{ name: "web-0", containers: ["app", "istio-proxy", "x"] }]
    const { state, say, logTargets } = await openLogs(pods)
    if (chosen === "istio-proxy") choose("Container", chosen)
    else {
      choose("Container", "All containers")
      choose("Container", "Choose containers…")
      const chooser = await screen.findByRole("dialog", {
        name: "Containers to follow",
      })
      fireEvent.click(within(chooser).getByRole("checkbox", { name: "x" }))
    }
    await waitFor(() =>
      expect(logTargets[logTargets.length - 1].container).toBe("istio-proxy"),
    )
    say("web-0", 1, "last words")
    await nextFrame()
    expect(logText()).toContain("last words")

    state.pods = []
    refresh()
    await waitFor(() => expect(optionsOf("Pod")).not.toContain("web-0"))
    expect(logText()).toContain("last words")
    expect(select("Container").selectedOptions[0].textContent).toBe(chosen)

    const before = logTargets.length
    state.pods = pods.map((pod) => ({ ...pod, name: "web-1" }))
    refresh()
    await waitFor(() => expect(logTargets.length).toBeGreaterThan(before))
    expect(logTargets[before].pod).toBe("web-1")
    expect(logText()).toContain("last words")
  },
)

it("even with 0 Pods under it, other workloads can be added from the Pod select", async () => {
  const { state, logTargets } = await openLogs([{ name: "web-0" }], {
    Deployment: () => deployments("api"),
    Pod: () => podsRead({ name: "api-1", containers: ["main"] }),
  })
  state.pods = []
  refresh()
  await waitFor(() =>
    expect(optionsOf("Pod")).toEqual(["All pods", "Add workloads…"]),
  )
  await addWorkload("api")
  await waitFor(() =>
    expect(logTargets[logTargets.length - 1].pod).toBe("api-1"),
  )
})

it("with the chooser open, injected containers of added workloads can be chosen; reopen from notice to remove", async () => {
  const { logTargets } = await openLogs([{ name: "web-0" }], {
    Deployment: () => deployments("api"),
    Pod: () => podsRead({ name: "api-1", containers: ["main", "istio-proxy"] }),
  })
  await addWorkload("api")
  const container = "Container of Deployment api in shop"
  await waitFor(() => expect(optionsOf(container)).toContain("istio-proxy"))
  choose(container, "istio-proxy")
  await waitFor(() =>
    expect(logTargets[logTargets.length - 1]).toMatchObject({
      pod: "api-1",
      container: "istio-proxy",
    }),
  )
  back()
  await screen.findByText(/^Also following api/)

  fireEvent.click(screen.getByRole("button", { name: "Edit workloads" }))
  const before = logTargets.length
  fireEvent.click(
    await screen.findByRole("button", {
      name: "Remove Deployment api in shop",
    }),
  )
  await waitFor(() => expect(logTargets.length).toBeGreaterThan(before))
  back()
  await waitFor(() => expect(screen.queryByText(/^Also following/)).toBeNull())
  expect(logTargets.slice(before).map(({ pod }) => pod)).toEqual(["web-0"])
})

it("the chooser also shows why an added workload's Pods are unreadable; fix permissions and Refresh re-reads", async () => {
  const answer: { now: ReturnType<typeof podsRead> | typeof denied } = {
    now: denied,
  }
  const { logTargets, readCalls } = await openLogs([{ name: "web-0" }], {
    Deployment: () => deployments("api"),
    Pod: () => answer.now,
  })
  await addWorkload("api")
  expect(await screen.findByText(/^Could not read its pods: /)).toBeTruthy()
  back()
  expect(
    await screen.findByText(/^Could not read the pods of api/),
  ).toBeTruthy()
  const podReads = () => readCalls.filter((call) => call === "shop/pods").length
  expect(podReads()).toBe(1)

  answer.now = podsRead({ name: "api-1", containers: ["main"] })
  refresh()
  await waitFor(() =>
    expect(logTargets[logTargets.length - 1].pod).toBe("api-1"),
  )
  expect(podReads()).toBe(2)
  expect(screen.queryByText(/^Could not read the pods of api/)).toBeNull()
})

it("even Paused, Refresh moves to the replaced Pods of added workloads", async () => {
  const answer = { now: podsRead({ name: "api-1", containers: ["main"] }) }
  const { logTargets } = await openLogs([{ name: "web-0" }], {
    Deployment: () => deployments("api"),
    Pod: () => answer.now,
  })
  fireEvent.click(
    await screen.findByRole("button", { name: "Auto-refresh: Auto" }),
  )
  fireEvent.click(await screen.findByRole("menuitemradio", { name: /^Paused/ }))
  await addWorkload("api")
  back()
  await waitFor(() =>
    expect(logTargets[logTargets.length - 1].pod).toBe("api-1"),
  )
  answer.now = podsRead({ name: "api-2", containers: ["main"] })
  refresh()
  await waitFor(() =>
    expect(logTargets[logTargets.length - 1].pod).toBe("api-2"),
  )
})

it("when one Pod holds two Leases, both names appear in the select", async () => {
  const lease = (name: string) => ({
    key: name,
    name,
    namespace: "shop",
    cells: [],
    object: { spec: { holderIdentity: "web-0_a" } },
  })
  await openLogs([{ name: "web-0" }], {
    Lease: () => ({
      kind: "read",
      readAt: 0,
      table: tableOf([lease("lease-a"), lease("lease-b")]),
    }),
  })
  await waitFor(() =>
    expect(optionsOf("Pod")).toContain("web-0 (leader, lease-a, lease-b)"),
  )
})

it("when the Choose containers box is closed by pressing an outside input, does not steal focus from it", async () => {
  await openLogs([{ name: "web-0", containers: ["app", "proxy", "extra"] }])
  choose("Container", "Choose containers…")
  await screen.findByRole("dialog", {
    name: "Containers to follow",
  })
  const find = screen.getByRole("textbox", {
    name: "Find in logs",
    hidden: true,
  })
  fireEvent.pointerDown(find)
  fireEvent.mouseDown(find)
  act(() => find.focus())
  fireEvent.click(find)
  await waitFor(() =>
    expect(
      screen.queryByRole("dialog", { name: "Containers to follow" }),
    ).toBeNull(),
  )
  await nextFrame()
  expect(document.activeElement).toBe(find)

  // When closed with Esc, return to the select.
  act(() => select("Container").focus())
  choose("Container", "Choose containers…")
  const chooser = await screen.findByRole("dialog", {
    name: "Containers to follow",
  })
  act(() => within(chooser).getByRole("checkbox", { name: "app" }).focus())
  fireEvent.keyDown(chooser, { key: "Escape" })
  await waitFor(() => expect(document.activeElement).toBe(select("Container")))
})
