import { expect, it } from "vitest"
import {
  followNote,
  isCovered,
  type LogCandidate,
  type LogGroup,
  type LogPod,
  logContainerNames,
  logGroup,
  logPods,
  logWorkloadOf,
  MAX_FOLLOWED,
  pickSources,
  sourceKey,
  workloadLabels,
} from "@/domain/log-sources"
import { POD_KIND } from "@/domain/resource"
import { logSource } from "@/domain/tests/log-source"

const candidate = (
  pod: string,
  overrides: Partial<LogCandidate> = {},
): LogCandidate => ({
  ...logSource(pod),
  isNew: false,
  finished: false,
  ...overrides,
})
const many = (
  name: string,
  count: number,
  overrides: Partial<LogCandidate> = {},
) =>
  Array.from({ length: count }, (_, at) =>
    candidate(`${name}-${at}`, overrides),
  )
const group = (
  label: string,
  candidates: LogCandidate[],
  overrides: Partial<LogGroup> = {},
): LogGroup => ({
  key: label,
  label,
  candidates: candidates.map((entry) => ({ ...entry, group: label })),
  total: candidates.length,
  unit: "pods",
  truncated: false,
  overlap: 0,
  ...overrides,
})
const podsOf = (picked: LogCandidate[]) => picked.map(({ pod }) => pod)
const countOf = (picked: LogCandidate[], prefix: string) =>
  picked.filter(({ pod }) => pod.startsWith(prefix)).length

const pod = (
  name: string,
  containers: string[],
  { spec = {}, status = {}, previous = [] as string[] } = {},
): LogPod => ({
  name,
  uid: `${name}-uid`,
  namespace: "shop",
  object: {
    spec: { containers: containers.map((name) => ({ name })), ...spec },
    status: { phase: "Running", ...status },
  },
  previous,
})

it("divides the slots evenly among workloads, passing leftovers to workloads with remaining candidates", () => {
  const picked = pickSources([
    group("web", many("web", 30)),
    group("api", many("api", 30)),
    group("db", many("db", 2)),
  ])
  expect(picked).toHaveLength(MAX_FOLLOWED)
  expect(["web", "api", "db"].map((name) => countOf(picked, name))).toEqual([
    9, 9, 2,
  ])
})

it("always includes new-version Pods even if old Pods alone would fill the slots, and keeps some on the old side", () => {
  const old = many("old", 20)
  const following = new Map(old.map((source) => [sourceKey(source), true]))
  const one = pickSources(
    [group("web", [...old, candidate("new-0", { isNew: true })])],
    following,
  )
  expect(countOf(one, "new")).toBe(1)
  expect(countOf(one, "old")).toBe(19)

  const both = pickSources(
    [group("web", [...old, ...many("new", 20, { isNew: true })])],
    following,
  )
  expect(countOf(both, "new")).toBe(10)
  expect(countOf(both, "old")).toBe(10)
})

it("does not swap ongoing follows when readiness changes reorder them", () => {
  const pods = many("web", 30)
  const first = pickSources([group("web", pods)])
  const again = pickSources(
    [group("web", [...pods].reverse())],
    new Map(first.map((source) => [sourceKey(source), true])),
  )
  expect(podsOf(again).sort()).toEqual(podsOf(first).sort())
})

it("moves ended follows and then finished Pods to the back, giving slots to Pods that will still write", () => {
  const ended = many("ended", 10)
  const picked = pickSources(
    [
      group("job", [
        ...ended,
        ...many("done", 30, { finished: true }),
        ...many("live", 8),
      ]),
    ],
    new Map(ended.map((source) => [sourceKey(source), false])),
  )
  expect(
    ["live", "ended", "done"].map((name) => countOf(picked, name)),
  ).toEqual([8, 10, 2])
})

it("merges the Pod definitions for containers, listing injected and Debug-added ones after the template order", () => {
  const pods = [
    pod("web-1", ["istio-proxy", "app"], {
      spec: {
        containers: [{ name: "istio-proxy" }, { name: "app" }],
        initContainers: [{ name: "setup" }],
        ephemeralContainers: [{ name: "debugger" }],
      },
    }),
    pod("web-2", ["app", "old-sidecar"]),
  ]
  expect(logContainerNames(["app", "removed", "setup"], pods)).toEqual({
    names: ["app", "setup", "istio-proxy", "debugger", "old-sidecar"],
    ephemeral: ["debugger"],
  })
  // While not yet read, taken from the template.
  expect(logContainerNames(["app"], [])).toEqual({
    names: ["app"],
    ephemeral: [],
  })
})

it("builds pairs only from containers the Pod actually has, marking finished init containers", () => {
  const made = logGroup({
    key: "web",
    label: "web",
    pods: [
      pod("web-1", ["app", "proxy"], {
        spec: {
          containers: [{ name: "app" }, { name: "proxy" }],
          initContainers: [
            { name: "setup" },
            { name: "sidecar", restartPolicy: "Always" },
          ],
        },
        status: {
          initContainerStatuses: ["setup", "sidecar"].map((name) => ({
            name,
            state: { terminated: { exitCode: 0 } },
          })),
        },
      }),
      pod("web-2", ["app"]),
      pod("web-3", ["app"], { status: { phase: "Succeeded" } }),
    ],
    containers: null,
    isNew: (uid) => uid === "web-2-uid",
    previous: false,
    truncated: false,
  })
  expect(
    made.candidates.map(
      ({ pod, container, isNew, finished }) =>
        `${pod} ${container}${isNew ? " new" : ""}${finished ? " finished" : ""}`,
    ),
  ).toEqual([
    "web-1 app",
    "web-1 proxy",
    "web-1 setup finished",
    "web-1 sidecar",
    "web-2 app new",
    "web-3 app finished",
  ])
})

it("when reading the previous run, keeps only pairs that have one, along with the counted total", () => {
  const pods = [
    pod("web-1", ["app", "proxy"], { previous: ["app"] }),
    pod("web-2", ["app", "proxy"]),
  ]
  const make = (containers: string[] | null) =>
    logGroup({
      key: "web",
      label: "web",
      pods,
      containers,
      previous: true,
      truncated: false,
    })
  const all = make(null)
  expect(all.candidates.map(({ container }) => container)).toEqual(["app"])
  expect(followNote([all], pickSources([all]), true)).toBe(
    "Previous run of 1 of 4 containers. The others have not restarted.",
  )
  expect(make(["proxy"]).candidates).toEqual([])
})

it("shows the number being read and the total when only part is being read", () => {
  const note = (groups: LogGroup[], previous = false) =>
    followNote(groups, pickSources(groups), previous)
  expect(note([group("web", many("web", 3))])).toBe("")
  expect(note([group("web", many("web", 36))])).toBe("Following 20 of 36 pods")
  expect(note([group("web", many("web", 5000), { truncated: true })])).toBe(
    "Following 20 of 5,000+ pods",
  )
  // When reading two or more from one Pod, containers are counted.
  const pairs = many("web", 18).flatMap((source) => [
    source,
    { ...source, container: "proxy" },
  ])
  expect(note([group("web", pairs, { unit: "containers" })])).toBe(
    "Following 20 of 36 containers",
  )
  expect(
    note([group("web", many("web", 36)), group("api", many("api", 12))]),
  ).toBe("Following 10 of 36 pods of web and 10 of 12 pods of api")
  // Previous run.
  expect(note([group("web", many("web", 2))], true)).toBe(
    "Previous run of 2 of 2 pods.",
  )
  expect(
    note(
      [group("web", many("web", 25), { total: 500, truncated: true })],
      true,
    ),
  ).toBe(
    "Previous run of 20 of 25+ pods that restarted. The others in the part of the list that was read have not restarted.",
  )
})

it("adds kind and namespace to workload names only when they collide", () => {
  const of = (kind: string, namespace: string, name: string) => ({
    kind,
    namespace,
    name,
  })
  expect(
    workloadLabels([
      of("Deployment", "a", "web"),
      of("StatefulSet", "a", "web"),
      of("Deployment", "a", "api"),
      of("Deployment", "b", "api"),
    ]),
  ).toEqual([
    "Deployment/web",
    "StatefulSet/web",
    "a/Deployment/api",
    "b/Deployment/api",
  ])
})

it("places finished Pods, including failed ones, after running Pods", () => {
  const row = (name: string, status: string, phase: string) => ({
    key: name,
    name,
    namespace: "shop",
    cells: [status, status === "Running" ? "1/1" : "0/1"],
    object: { status: { phase } },
  })
  const table = {
    columns: ["Status", "Ready"],
    rows: [
      row("failed", "Error", "Failed"),
      row("done", "Completed", "Succeeded"),
      row("crash", "CrashLoopBackOff", "Running"),
      row("ok", "Running", "Running"),
    ],
    truncated: false,
  }
  expect(logPods(table).map(({ name }) => name)).toEqual([
    "ok",
    "crash",
    "failed",
    "done",
  ])
})

it("an added workload first selects the annotated container, and one without a Pod selection cannot be chosen", () => {
  const row = (spec: object) => ({
    key: "u",
    name: "api",
    namespace: "team-b",
    cells: [],
    object: { spec },
  })
  const kind = { ...POD_KIND, kind: "Deployment" }
  const template = {
    metadata: {
      annotations: { "kubectl.kubernetes.io/default-container": "main" },
    },
    spec: { containers: [{ name: "proxy" }, { name: "main" }] },
  }
  expect(
    logWorkloadOf(
      kind,
      row({ selector: { matchLabels: { app: "api" } }, template }),
    ),
  ).toEqual({
    key: "Deployment/team-b/api",
    kind: "Deployment",
    namespace: "team-b",
    name: "api",
    selector: "app=api",
    template: ["proxy", "main"],
    container: "main",
  })
  expect(logWorkloadOf(kind, row({}))).toBeNull()
})

it("when workloads with overlapping Pods are listed, puts each pair only in the earlier one and does not count it as unread in the later one", () => {
  const taken = new Set<string>()
  const groupOf = (
    key: string,
    pods: LogPod[],
    containers: string[] | null = null,
  ) =>
    logGroup({
      key,
      label: key,
      pods,
      containers,
      previous: false,
      truncated: false,
      taken,
    })
  const web = pod("web-0", ["app", "proxy"])
  const groups = [
    groupOf("web", [web], ["app"]),
    groupOf("parent", [web, pod("web-1", ["app"])]),
    groupOf("canary", [web]),
  ]
  expect(
    groups.map(({ candidates }) =>
      candidates.map(({ pod, container }) => `${pod} ${container}`),
    ),
  ).toEqual([["web-0 app"], ["web-0 proxy", "web-1 app"], []])
  expect(groups.map(({ overlap }) => overlap)).toEqual([0, 1, 2])
  expect(groups.map(isCovered)).toEqual([false, false, true])
  expect(followNote(groups, pickSources(groups))).toBe("")
  // When only one is being read. Fully overlapping ones are not counted.
  expect(followNote(groups, pickSources(groups).slice(0, 1))).toBe(
    "Following 1 of 1 pods of web and 0 of 2 pods of parent",
  )
})
