import { cleanup, fireEvent, render, screen } from "@testing-library/react"
import { type ReactNode, useState } from "react"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { SectionStateContext } from "@/adapter/in/components/overview/section-state"
import {
  type OverviewNotice,
  ResourceOverviewPanel,
} from "@/adapter/in/components/ResourceOverviewPanel"
import type {
  DetailSections,
  OpenRelated,
} from "@/adapter/in/hooks/useDetailSections"
import type { NodeLeaseState } from "@/adapter/in/hooks/useNodeLease"
import {
  type SectionChoices,
  useSectionState,
} from "@/adapter/in/hooks/useSectionState"
import { overviewOf } from "@/domain/overview"
import type { CpuMemoryUsage } from "@/domain/usage"

beforeEach(() => {
  vi.stubEnv("TZ", "Asia/Tokyo")
  vi.useFakeTimers({ now: new Date("2026-12-22T05:10:10Z") })
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.unstubAllEnvs()
})

// Stand-in for the detail pane that holds section open state.
function Pane({ children }: { children: ReactNode }) {
  const [choices, setChoices] = useState<SectionChoices>({})
  return (
    <SectionStateContext value={useSectionState(choices, setChoices)}>
      {children}
    </SectionStateContext>
  )
}

const onOpenLogs = vi.fn()

const panel = (
  object: unknown,
  lease: NodeLeaseState | null = null,
  notices: OverviewNotice[] = [],
  sections: Partial<DetailSections> = {},
  paused = false,
  openRelated: OpenRelated = () => null,
) => (
  <Pane>
    <ResourceOverviewPanel
      overview={overviewOf(object, (value) => value)}
      notices={notices}
      openRelated={openRelated}
      openPermissions={() => null}
      trouble={null}
      pods={null}
      sections={{
        lease: lease && {
          ...lease,
          paused,
          lost: false,
          live: true,
          refresh: () => {},
        },
        resources: null,
        history: null,
        gpu: null,
        appMetrics: null,
        managedBy: null,
        fieldManagers: null,
        service: null,
        data: null,
        certificates: null,
        autoscaling: null,
        roomToGrow: null,
        quotaUse: null,
        routes: null,
        gateway: null,
        applied: null,
        leader: null,
        newestPod: null,
        serviceAccount: null,
        startup: null,
        containerFacts: { facts: new Map(), refresh: undefined },
        templateDiff: null,
        allocation: null,
        stuck: null,
        comparison: null,
        daemonNodes: null,
        remains: null,
        writes: null,
        issuance: null,
        flux: null,
        scrapePath: null,
        backups: null,
        reports: null,
        related: null,
        crdVersions: null,
        webhooks: null,
        ...sections,
        workload: null,
        replicas: null,
        argoRollout: null,
        events: null,
        references: null,
        usedBy: null,
        storage: null,
        measures: null,
        volumes: null,
        rules: null,
        boundTo: null,
        subjects: null,
        permissions: null,
        access: null,
        security: null,
        attempts: null,
        queue: null,
        cleanup: null,
        runs: null,
        schedule: null,
        zones: null,
      }}
      onOpenLogs={onOpenLogs}
      onOpenPodLogs={() => {}}
    />
  </Pane>
)

const show = (...args: Parameters<typeof panel>) => render(panel(...args))

const toggle = (name: string) => screen.getByRole("button", { name })

// Heading and row text of the table with heading title.
const tableOf = (title: string) => {
  const section = screen.getByText(title).closest("section") as HTMLElement
  return [...section.querySelectorAll("tr")].map((row) =>
    [...row.querySelectorAll("th, td")].map((cell) => cell.textContent),
  )
}

it("shows the reason without removing the item when the leader Lease cannot be read", () => {
  const leaderOf = (lines: string[], error: string) =>
    panel(
      { apiVersion: "apps/v1", kind: "Deployment", metadata: { name: "web" } },
      null,
      [],
      { leader: { leaders: [], lines, error, refresh: () => {} } },
    )
  const { rerender } = render(leaderOf([], "timed out"))
  expect(screen.getByText("Leader")).toBeTruthy()
  expect(screen.getByText("Could not read leases: timed out")).toBeTruthy()
  rerender(leaderOf([], ""))
  expect(screen.queryByText("Leader")).toBeNull()
})

it("adds (sidecar) to the name on sidecar rows in Resources", () => {
  const entry: CpuMemoryUsage = {
    cpuRequest: 100,
    cpuLimit: null,
    memoryRequest: null,
    memoryLimit: null,
    cpu: 50,
    memory: null,
  }
  render(
    <ResourceOverviewPanel
      overview={{
        fields: [],
        labels: [],
        annotations: [],
        conditions: [],
        conditionSummary: { text: "", abnormal: false },
        containers: [],
        taints: [],
        sections: [],
      }}
      notices={[]}
      openRelated={() => null}
      openPermissions={() => null}
      trouble={null}
      pods={null}
      sections={{
        lease: null,
        history: null,
        gpu: null,
        appMetrics: null,
        managedBy: null,
        fieldManagers: null,
        service: null,
        data: null,
        certificates: null,
        autoscaling: null,
        roomToGrow: null,
        quotaUse: null,
        routes: null,
        gateway: null,
        applied: null,
        leader: null,
        newestPod: null,
        serviceAccount: null,
        startup: null,
        containerFacts: { facts: new Map(), refresh: undefined },
        templateDiff: null,
        allocation: null,
        stuck: null,
        comparison: null,
        daemonNodes: null,
        remains: null,
        writes: null,
        issuance: null,
        flux: null,
        scrapePath: null,
        backups: null,
        reports: null,
        related: null,
        crdVersions: null,
        webhooks: null,
        workload: null,
        replicas: null,
        argoRollout: null,
        events: null,
        references: null,
        usedBy: null,
        storage: null,
        measures: null,
        volumes: null,
        rules: null,
        boundTo: null,
        subjects: null,
        permissions: null,
        access: null,
        security: null,
        attempts: null,
        queue: null,
        cleanup: null,
        runs: null,
        schedule: null,
        zones: null,
        resources: {
          lost: false,
          live: true,
          usage: {
            containers: [
              { name: "app", sidecar: false, ...entry },
              { name: "proxy", sidecar: true, ...entry },
            ],
            total: entry,
            usageError: null,
            retryable: true,
          },
          error: "",
          notice: null,
          inUse: new Map(),
          refresh: () => {},
        },
      }}
      onOpenLogs={() => {}}
      onOpenPodLogs={() => {}}
    />,
  )

  expect(screen.getByRole("cell", { name: "app" })).toBeTruthy()
  expect(screen.getByRole("cell", { name: "proxy (sidecar)" })).toBeTruthy()
  expect(screen.getByRole("cell", { name: "Pod total" })).toBeTruthy()
})

it("shows the last transition time in Conditions between Reason and Message, leaving it blank for conditions without a time", () => {
  show({
    status: {
      conditions: [
        {
          type: "Ready",
          status: "False",
          reason: "NotReady",
          message: "waiting",
          lastTransitionTime: "2026-12-18T21:00:00Z",
        },
        { type: "Custom", status: "True" },
      ],
    },
  })
  expect(tableOf("Conditions")).toEqual([
    ["Type", "Status", "Reason", "Last transition", "Message"],
    ["Ready", "False", "NotReady", "3d8h ago2026-12-19 06:00:00", "waiting"],
    ["Custom", "True", "", "", ""],
  ])
})

it("omits the whole Last transition column when no condition has a time", () => {
  show({ status: { conditions: [{ type: "Ready", status: "True" }] } })
  fireEvent.click(toggle("Conditions"))
  expect(tableOf("Conditions")[0]).toEqual(["Type", "Status", "Message"])
})

it("shows only state and last termination on container rows, and on opening shows times, running duration, and a button to open the previous run's log", () => {
  show({
    kind: "Pod",
    spec: {
      initContainers: [{ name: "init", image: "busybox" }],
      containers: [
        { name: "app", image: "registry.example.com:5000/team/nginx:1.27" },
        { name: "bad", image: "nginx" },
      ],
    },
    status: {
      initContainerStatuses: [
        {
          name: "init",
          restartCount: 0,
          state: {
            terminated: {
              reason: "Completed",
              exitCode: 0,
              startedAt: "2026-12-18T20:59:48Z",
              finishedAt: "2026-12-18T21:00:00Z",
            },
          },
        },
      ],
      containerStatuses: [
        {
          name: "app",
          restartCount: 1,
          state: { running: { startedAt: "2026-12-22T01:02:00Z" } },
          lastState: {
            terminated: {
              reason: "OOMKilled",
              exitCode: 137,
              startedAt: "2026-12-22T00:58:10Z",
              finishedAt: "2026-12-22T04:58:10Z",
            },
          },
        },
        {
          name: "bad",
          restartCount: 2,
          state: { waiting: { reason: "CrashLoopBackOff" } },
          lastState: {
            terminated: {
              reason: "StartError",
              exitCode: 128,
              startedAt: "1970-01-01T00:00:00Z",
              finishedAt: "2026-12-22T04:58:10Z",
            },
          },
        },
      ],
    },
  })
  expect(tableOf("Containers")).toEqual([
    ["Name", "Image", "State", "Restarts", "Last exit"],
    ["init", "busybox", "terminated (Completed), exit code 0", "0", ""],
    [
      "app",
      "nginx:1.27",
      "running",
      "1",
      "terminated (OOMKilled), exit code 13712m ago2026-12-22 13:58:10",
    ],
    [
      "bad",
      "nginx",
      "waiting (CrashLoopBackOff)",
      "2",
      "terminated (StartError), exit code 12812m ago2026-12-22 13:58:10",
    ],
  ])
  // Items inside an opened row.
  const items = (name: string) => {
    fireEvent.click(toggle(name))
    const list = toggle(name).closest("tr")?.nextElementSibling
    return [...(list?.querySelectorAll("dt") ?? [])].map((label) => [
      label.textContent,
      label.nextElementSibling?.textContent,
    ])
  }
  expect(items("init")).toEqual([
    ["Image", "busybox"],
    ["Started", "3d8h ago2026-12-19 05:59:48"],
    ["Finished", "3d8h ago, ran for 12s2026-12-19 06:00:00"],
  ])
  expect(items("app")).toEqual([
    ["Image", "registry.example.com:5000/team/nginx:1.27"],
    ["Started", "4h8m ago2026-12-22 10:02:00"],
    ["Last exit", "finished 12m ago, ran for 4h2026-12-22 13:58:10"],
    ["Logs", "Open previous run logs"],
  ])
  // waiting has no time. The start is unknown, so the running duration is not shown.
  expect(items("bad")).toEqual([
    ["Image", "nginx"],
    ["Last exit", "finished 12m ago2026-12-22 13:58:10"],
    ["Logs", "Open previous run logs"],
  ])
  fireEvent.click(toggle("Open previous run logs of app"))
  expect(onOpenLogs).toHaveBeenLastCalledWith("app", true)
})

it("shows the full registry digest as Digest, and an ID of another form as Image ID, inside the container row", () => {
  const digest = `sha256:${"a".repeat(64)}`
  show({
    kind: "Pod",
    spec: {
      containers: [
        { name: "app", image: "web:1" },
        { name: "local", image: "web:1" },
      ],
    },
    status: {
      containerStatuses: [
        { name: "app", imageID: `registry.example.com/web@${digest}` },
        { name: "local", imageID: digest },
      ],
    },
  })
  const items = (name: string) => {
    fireEvent.click(toggle(name))
    const list = toggle(name).closest("tr")?.nextElementSibling
    return [...(list?.querySelectorAll("dt") ?? [])].map((label) => [
      label.textContent,
      label.nextElementSibling?.textContent,
    ])
  }
  expect(items("app")).toEqual([
    ["Image", "web:1"],
    ["Digest", digest],
  ])
  expect(items("local")).toEqual([
    ["Image", "web:1"],
    ["Image ID", digest],
  ])
})

it("opens the previous run's log of a Debug container by the name without (ephemeral)", () => {
  show({
    kind: "Pod",
    spec: { ephemeralContainers: [{ name: "debugger-1", image: "busybox" }] },
    status: {
      ephemeralContainerStatuses: [
        { name: "debugger-1", lastState: { terminated: { exitCode: 1 } } },
      ],
    },
  })
  fireEvent.click(toggle("debugger-1 (ephemeral)"))
  fireEvent.click(toggle("Open previous run logs of debugger-1 (ephemeral)"))
  expect(onOpenLogs).toHaveBeenLastCalledWith("debugger-1", true)
})

const NODE = {
  apiVersion: "v1",
  kind: "Node",
  metadata: {
    name: "n1",
    uid: "u-1",
    labels: { a: "1", b: "2" },
    annotations: { note: "hello" },
  },
  spec: { taints: [{ key: "dedicated", effect: "NoSchedule" }] },
}
const conditions = (ready: string) => ({
  ...NODE,
  status: {
    conditions: [
      { type: "Ready", status: ready },
      { type: "MemoryPressure", status: "False" },
    ],
  },
})
const sectionsOf = () =>
  [...document.querySelectorAll("h3 button")].map((button) => [
    button.textContent,
    button.getAttribute("aria-expanded"),
    document.getElementById(button.getAttribute("aria-describedby") ?? "")
      ?.textContent ?? "",
  ])

it("orders sections as the main one, Details, Conditions, Labels, Annotations, closing those from Conditions on and showing only summaries", () => {
  show(conditions("True"), {
    read: true,
    renewTime: "",
    readAt: null,
    error: "",
  })
  expect(sectionsOf()).toEqual([
    ["Kubelet lease", "true", ""],
    ["Taints", "true", ""],
    ["Details", "true", ""],
    ["Conditions", "false", "2 conditions, all normal"],
    ["Labels", "false", "2"],
    ["Annotations", "false", "1"],
  ])
  expect(screen.queryByText("hello")).toBeNull()
  fireEvent.click(toggle("Annotations"))
  expect(screen.getByText("hello")).toBeTruthy()
})

it("folds UID and the like in Details under Show all, and restores with the same button", () => {
  show(NODE)
  expect(screen.queryByText("u-1")).toBeNull()
  fireEvent.click(toggle("Show all"))
  expect(screen.getByText("u-1")).toBeTruthy()
  fireEvent.click(toggle("Show less"))
  expect(screen.queryByText("u-1")).toBeNull()
})

it("opens Conditions when abnormal, does not close it when a re-read returns to normal, and stays closed once the user closes it", () => {
  const { rerender } = show(conditions("True"))
  const conditionsRow = () =>
    sectionsOf().find(([title]) => title === "Conditions")
  expect(conditionsRow()?.[1]).toBe("false")
  rerender(panel(conditions("Unknown")))
  expect(conditionsRow()).toEqual([
    "Conditions",
    "true",
    "1 of 2 conditions not normal",
  ])
  rerender(panel(conditions("True")))
  expect(conditionsRow()?.[1]).toBe("true")
  fireEvent.click(toggle("Conditions"))
  rerender(panel(conditions("False")))
  // Even when closed, keep the number of abnormal ones in the heading.
  expect(conditionsRow()).toEqual([
    "Conditions",
    "false",
    "1 of 2 conditions not normal",
  ])
})

it("shows the link to the Pod, the reason, and the evidence in Newest pod", () => {
  const open = vi.fn()
  const openRelated = vi.fn(() => open)
  show(
    { kind: "Deployment", metadata: { name: "web" } },
    null,
    [],
    {
      newestPod: {
        pod: {
          name: "web-abc-1",
          uid: "p1",
          namespace: "shop",
          created: "2026-12-23T00:00:00Z",
        },
        reason: "Rollout restart",
        basis: ["Created 1s after revision 2."],
        wantsEvents: false,
        refresh: () => {},
      },
    },
    false,
    openRelated,
  )
  expect(screen.getByText("Newest pod")).toBeTruthy()
  expect(screen.getByText("Rollout restart")).toBeTruthy()
  expect(screen.getByText("Created 1s after revision 2.")).toBeTruthy()
  fireEvent.click(screen.getByRole("button", { name: /web-abc-1/ }))
  expect(open).toHaveBeenCalled()
  expect(openRelated).toHaveBeenCalledWith({
    group: "",
    kind: "Pod",
    namespace: "shop",
    name: "web-abc-1",
  })
})

it("shows the Added column for taints only when there is a time added", () => {
  const node = (timeAdded?: string) => ({
    apiVersion: "v1",
    kind: "Node",
    spec: {
      taints: [
        { key: "dedicated", value: "gpu", effect: "NoSchedule" },
        { key: "unreachable", effect: "NoExecute", timeAdded },
      ],
    },
  })
  const { unmount } = show(node("2026-12-22T05:09:10Z"))
  expect(tableOf("Taints")).toEqual([
    ["Key", "Value", "Effect", "Added"],
    ["dedicated", "gpu", "NoSchedule", ""],
    ["unreachable", "", "NoExecute", "60s ago2026-12-22 14:09:10"],
  ])
  unmount()
  show(node())
  expect(tableOf("Taints")[0]).toEqual(["Key", "Value", "Effect"])
})

it("does not show reading usage while the overview is hidden (those seconds are not counted as waiting)", () => {
  const resources = (live: boolean) => ({
    lost: false,
    live,
    usage: null,
    error: "",
    notice: null,
    inUse: new Map(),
    refresh: () => {},
  })
  const page = (live: boolean) =>
    panel({}, null, [], { resources: resources(live) })
  const label = "Reading requests, limits, and usage…"
  const { rerender } = render(page(false))
  expect(screen.queryByText(label)).toBeNull()
  rerender(page(true))
  expect(screen.getByText(label)).toBeTruthy()
})

it("distinguishes loading, update time, unreadable reason, and no time for the kubelet Lease", () => {
  const text = () =>
    screen.getByText("Kubelet lease").closest("section")?.textContent
  const readAt: number | null = null
  const lease = { read: true, renewTime: "", readAt, error: "" }
  for (const [state, expected] of [
    [{ ...lease, read: false }, "Reading the kubelet lease…"],
    [
      { ...lease, renewTime: "2026-12-22T05:10:05.123456Z" },
      "Renewed 4s ago2026-12-22 14:10:05",
    ],
    [
      { ...lease, error: "leases is forbidden" },
      "Could not read the kubelet lease: leases is forbidden",
    ],
    [lease, "The lease has no renew time."],
  ] as const) {
    const { unmount } = show({}, state)
    expect(text()).toBe(`Kubelet lease${expected}`)
    unmount()
  }
  // Even for a value read 30 minutes ago, show the elapsed time as of the read, and add the read
  // time while stopped.
  const old = Date.now() - 30 * 60_000
  const { unmount } = show(
    {},
    { ...lease, renewTime: new Date(old - 3000).toISOString(), readAt: old },
    [],
    {},
    true,
  )
  expect(text()).toMatch(/^Kubelet leaseRenewed 3s ago.*As of \d\d:\d\d$/)
  unmount()
  // If not a Node, the whole section is not shown.
  show({})
  expect(screen.queryByText("Kubelet lease")).toBeNull()
})

it("shows notices at the top", () => {
  show({}, null, [{ text: "Showing what was read at 2026-12-22 14:10:00." }])
  expect(
    screen.getByText("Showing what was read at 2026-12-22 14:10:00."),
  ).toBeTruthy()
})

it("shows Managed by after the kind, one entry per line, and says so while examining", () => {
  const managedBy = {
    checking: true,
    value: { owners: [], references: [], managers: [], unknown: [] },
    lines: [
      [{ text: "ReplicaSet web-1" }],
      [{ text: "Deployment web" }, { text: ", which is managed by X" }],
    ],
    summary: null,
    refresh: () => {},
  }
  const object = {
    kind: "Pod",
    apiVersion: "v1",
    status: { phase: "Running" },
  }
  const values = () =>
    [...document.querySelectorAll("dt")].map((term) => [
      term.textContent,
      [...(term.nextElementSibling?.children ?? [])].map(
        (line) => line.textContent,
      ),
    ])
  const { rerender } = show(object, null, [], { managedBy })
  expect(values()).toEqual([
    ["Kind", []],
    ["API version", []],
    [
      "Managed by",
      [
        "ReplicaSet web-1",
        "Deployment web, which is managed by X",
        "Checking what manages this resource…",
      ],
    ],
    ["Phase", []],
  ])
  expect(
    screen.getByText("Checking what manages this resource…").className,
  ).toContain("text-muted-foreground")
  rerender(panel(object, null, [], { managedBy: null }))
  expect(screen.queryByText("Managed by")).toBeNull()
  // If the examined result is empty, do not leave only the heading. An owner that is not the
  // controller goes in a separate item.
  const none = { ...managedBy, checking: false, lines: [] }
  rerender(panel(object, null, [], { managedBy: none }))
  expect(screen.queryByText("Managed by")).toBeNull()
  expect(screen.queryByText("Owner")).toBeNull()
  const seed = { group: "batch", kind: "Job", namespace: "a", name: "seed" }
  const value = { ...none.value, references: [seed] }
  rerender(panel(object, null, [], { managedBy: { ...none, value } }))
  expect(screen.queryByText("Managed by")).toBeNull()
  expect(values()[2]).toEqual(["Owner", ["Job seed"]])
})

it("shows only the count for Field managers when closed, and on opening shows writers, the fields they own, and differences since apply", () => {
  const object = {
    apiVersion: "apps/v1",
    kind: "Deployment",
    metadata: {
      annotations: {
        "kubectl.kubernetes.io/last-applied-configuration": JSON.stringify({
          apiVersion: "apps/v1",
          kind: "Deployment",
          spec: { replicas: 1 },
        }),
      },
    },
    spec: { replicas: 2 },
  }
  const managers = [
    {
      manager: "kubectl",
      operation: "Apply",
      subresource: "",
      apiVersion: "apps/v1",
      time: "2026-12-22T05:00:10Z",
      fields: { "f:spec": { "f:paused": {} } },
    },
    {
      manager: "k3s",
      operation: "Update",
      subresource: "scale",
      apiVersion: "apps/v1",
      time: "",
      fields: { "f:spec": { "f:replicas": {} } },
    },
  ]
  show(object, null, [], {
    fieldManagers: { managers, object, secret: false, refresh: undefined },
  })
  expect(toggle("Field managers").getAttribute("aria-expanded")).toBe("false")
  expect(screen.getByText("2")).toBeTruthy()
  expect(screen.queryByText("Changed since last apply")).toBeNull()

  fireEvent.click(toggle("Field managers"))
  expect(tableOf("Field managers")).toEqual([
    ["Manager", "Operation", "Subresource", "Last write by this manager"],
    ["kubectl", "Apply", "", "10m ago2026-12-22 14:00:10"],
    ["k3s", "Update", "scale", "Not recorded"],
    ["Field", "Applied", "Live", "Manager"],
    ["spec.replicas", "1", "2", "Not recorded"],
  ])
  fireEvent.click(toggle("k3s"))
  expect(screen.getByRole("list", { name: "Fields of k3s" }).textContent).toBe(
    "spec.replicas",
  )
})

it("writes the reason when there are no differences since apply and when they cannot be compared", () => {
  const object = (spec: object | null) => ({
    apiVersion: "apps/v1",
    spec: { replicas: 2 },
    metadata: spec && {
      annotations: {
        "kubectl.kubernetes.io/last-applied-configuration": JSON.stringify({
          apiVersion: "apps/v1",
          spec,
        }),
      },
    },
  })
  const open = (value: object) => {
    show(value, null, [], {
      fieldManagers: {
        managers: [],
        object: value,
        secret: false,
        refresh: undefined,
      },
    })
    fireEvent.click(toggle("Field managers"))
  }
  open(object({ replicas: 2 }))
  expect(
    screen.getByText(/^No applied field differs from the live resource\..*Git/),
  ).toBeTruthy()
  cleanup()
  open(object(null))
  expect(
    screen.getByText(/^Cannot compare: there is no last-applied-configuration/),
  ).toBeTruthy()
})

it("determines Listeners Status by checking Programmed then Accepted, using — if neither", () => {
  const listener = (
    name: string,
    conditions: { type: string; status: string }[],
    problem = false,
  ) => ({
    name,
    port: 443,
    protocol: "HTTPS",
    hostname: "",
    from: "Same",
    kinds: [],
    attached: null,
    reported: false,
    reasons: [],
    problem,
    conditions: conditions.map((entry) => ({
      ...entry,
      reason: "",
      message: "",
      stale: false,
    })),
  })
  const accepted = { type: "Accepted", status: "True" }
  show({}, null, [], {
    gateway: {
      trace: () => {},
      test: () => {},
      parents: null,
      listeners: {
        rows: [
          listener("bad", [{ type: "Programmed", status: "False" }], true),
          listener("up", [accepted, { type: "Programmed", status: "True" }]),
          listener("wait", [
            accepted,
            { type: "Programmed", status: "Unknown" },
          ]),
          listener("only", [accepted]),
          listener("none", []),
        ],
        problem: "1 listener has a problem",
        note: "No controller has reported status",
        refs: [],
      },
      refresh: undefined,
    },
  })
  const [columns, ...rows] = tableOf("Listeners")
  const at = columns.indexOf("Status")
  expect(rows.map((row) => [row[0], row[at]])).toEqual([
    ["bad", "Not ready"],
    ["up", "Programmed"],
    ["wait", "Programmed unknown"],
    ["only", "Accepted"],
    ["none", "—"],
  ])
  // Do not show that there is no status in two places, the heading and below the table.
  expect(screen.getAllByText("No controller has reported status")).toHaveLength(
    1,
  )
})

it("lists in Resources the text of a Resize that is not progressing, and the values in effect while they differ from the spec", () => {
  const entry = {
    cpuRequest: 30,
    cpuLimit: 150,
    memoryRequest: null,
    memoryLimit: null,
    cpu: null,
    memory: null,
  }
  render(
    panel({ kind: "Pod" }, null, [], {
      resources: {
        lost: false,
        live: true,
        usage: {
          containers: [{ name: "app", sidecar: false, ...entry }],
          total: entry,
          usageError: null,
          retryable: true,
        },
        error: "",
        notice: "Resize in progress.",
        inUse: new Map([["app", { "limits.cpu": "100m" }]]),
        refresh: () => {},
      },
    }),
  )
  expect(screen.getByText("Resize in progress.")).toBeTruthy()
  const row = screen.getByText("app").closest("tr") as HTMLTableRowElement
  expect([...row.cells].map((cell) => cell.textContent)).toEqual([
    "app",
    "—",
    "30m",
    "150mIn use: 100m",
    "—",
    "—",
    "—",
  ])
})

it("folds Differs from template, showing only the count of what Kubernetes added", () => {
  const change = (field: string) => ({
    field,
    template: "Not set",
    pod: "x",
    source: "Source can't be determined",
  })
  render(
    panel({ kind: "Pod" }, null, [], {
      templateDiff: {
        owner: "ReplicaSet web",
        current: true,
        diff: { changes: [], added: [change("spec.nodeName")] },
        summary: "no differences",
        error: "",
        readAt: null,
        refresh: () => {},
      },
    }),
  )
  const heading = screen.getByRole("button", { name: "Differs from template" })
  expect(heading.getAttribute("aria-expanded")).toBe("false")
  fireEvent.click(heading)
  expect(
    screen.getByText("Compared with the current template of ReplicaSet web."),
  ).toBeTruthy()
  expect(
    screen.getByText("The only differences are fields that Kubernetes adds."),
  ).toBeTruthy()
  expect(screen.queryByText("spec.nodeName")).toBeNull()
  fireEvent.click(
    screen.getByRole("button", { name: "Show fields added by Kubernetes (1)" }),
  )
  expect(screen.getByText("spec.nodeName")).toBeTruthy()
})
