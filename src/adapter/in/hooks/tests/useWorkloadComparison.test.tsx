import { act, renderHook } from "@testing-library/react"
import type { ReactNode } from "react"
import { expect, it, vi } from "vitest"
import {
  type ConnectedCluster,
  ConnectedTabsContext,
} from "@/adapter/in/hooks/useConnectedTabs"
import { useWorkloadComparison } from "@/adapter/in/hooks/useWorkloadComparison"
import type { ResourceKind, ResourceRow } from "@/domain/resource"
import { READ_ONLY } from "@/domain/write-access"

const tab = (id: string, signIn = false): ConnectedCluster => ({
  id,
  name: id,
  access: READ_ONLY,
  connectionId: `c-${id}`,
  signIn,
})
const digest = (char: string) => `sha256:${char.repeat(64)}`
const row = (name: string, object: unknown): ResourceRow => ({
  key: name,
  name,
  namespace: "shop",
  cells: [],
  object,
})
const deployment = (name: string, image: string, replicas = 1) =>
  row(name, {
    metadata: { uid: `uid-${name}` },
    spec: {
      replicas,
      selector: { matchLabels: { app: name } },
      template: { spec: { containers: [{ name: "app", image }] } },
    },
  })
const pod = (name: string, image: string, id: string, phase = "Running") =>
  row(name, {
    spec: { containers: [{ name: "app", image }] },
    status: { phase, containerStatuses: [{ name: "app", imageID: id }] },
  })

interface Query {
  namespace?: string
  labelSelector?: string
}
type Answer = ResourceRow[] | number
function setup(
  answer: (id: string, kind: string, query: Query) => Answer,
  {
    tabs = [tab("dev"), tab("staging")],
    namespace = (_id: string, _name: string): number => 200,
    truncated = (_id: string, _kind: string): boolean => false,
  } = {},
) {
  const refused = (code: number) => ({
    kind: "refused" as const,
    code,
    error: `refused ${code}`,
    retryable: false,
  })
  const readObjects = vi.fn(
    async (id: string, kind: ResourceKind, query: Query) => {
      const found = answer(id, kind.kind, query)
      return typeof found === "number"
        ? refused(found)
        : {
            kind: "read" as const,
            readAt: 1,
            table: {
              columns: [],
              rows: found,
              truncated: truncated(id, kind.kind),
            },
          }
    },
  )
  const readObject = vi.fn(async (id: string, { name }: { name: string }) => {
    const code = namespace(id, name)
    return code === 200
      ? { kind: "read" as const, readAt: 1, object: {} }
      : refused(code)
  })
  const wrapper = ({ children }: { children: ReactNode }) => (
    <ConnectedTabsContext value={tabs}>{children}</ConnectedTabsContext>
  )
  const view = renderHook(
    () => useWorkloadComparison({ readObject, readObjects }, "c-dev", "shop"),
    { wrapper },
  )
  return {
    now: () => view.result.current,
    readObjects,
    compare: () => act(async () => view.result.current.onCompare()),
  }
}

it("does not read until Compare is pressed, then reads 4 kinds on both sides and lists differing rows", async () => {
  const { now, compare, readObjects } = setup((id, kind) =>
    kind !== "Deployment"
      ? []
      : id === "c-dev"
        ? [deployment("web", "web:1"), deployment("db", "db:1")]
        : [deployment("web", "web:2"), deployment("db", "db:1")],
  )
  expect(readObjects).not.toHaveBeenCalled()
  await compare()
  expect(readObjects).toHaveBeenCalledTimes(8)
  expect(now().result?.names).toEqual({ left: "dev", right: "staging" })
  expect(now().result?.rows).toHaveLength(2)
  expect(now().differing.map(({ key }) => key)).toEqual(["Deployment/web"])
})

it("shows no table and says the namespace does not exist when it is missing", async () => {
  const { now, compare } = setup(() => [], {
    namespace: (id) => (id === "c-staging" ? 404 : 200),
  })
  await compare()
  expect(now().result).toMatchObject({
    problems: ["There is no namespace shop in staging."],
    rows: [],
  })
})

it("can compare even for a user who cannot read Namespaces, adding it was unchecked only when there are 0", async () => {
  const { now, compare } = setup(
    (id, kind) =>
      id === "c-dev" && kind === "Deployment"
        ? [deployment("web", "web:1")]
        : [],
    { namespace: () => 403 },
  )
  await compare()
  expect(now().result?.problems).toEqual([])
  expect(now().result?.notes).toEqual([
    "Could not check whether the namespace shop exists in staging: refused 403",
  ])
  expect(now().result?.rows[0].state).toBe("only-left")
})

it("does not claim only-on-one-side for cut-off or unreadable kinds. 401 is not compared", async () => {
  const mine = (id: string, kind: string) =>
    id === "c-dev" && kind === "Deployment" ? [deployment("web", "web:1")] : []
  const capped = setup(mine, { truncated: (id) => id === "c-staging" })
  await capped.compare()
  expect(capped.now().result?.rows[0].state).toBe("unknown")
  expect(capped.now().result?.notes).toHaveLength(4)

  const refused = setup((id, kind) =>
    id === "c-staging" ? 403 : mine(id, kind),
  )
  await refused.compare()
  expect(refused.now().result?.rows[0].state).toBe("unknown")
  expect(refused.now().result?.notes[0]).toBe(
    "Not allowed to read Deployments in namespace shop in staging: refused 403",
  )

  const expired = setup((id, kind) =>
    id === "c-staging" ? 401 : mine(id, kind),
  )
  await expired.compare()
  expect(expired.now().result?.problems).toEqual([
    "Sign in and reconnect in the tab staging.",
  ])
})

it("reads only that row's Pods once on opening, and marks different digests under the same tag", async () => {
  const { now, compare, readObjects } = setup((id, kind) => {
    if (kind === "Deployment") return [deployment("web", "web:1")]
    if (kind !== "Pod") return []
    const char = id === "c-dev" ? "a" : "b"
    return [
      pod("web-1", "web:1", `r/web@${digest(char)}`),
      pod("web-0", "web:1", `r/web@${digest("c")}`, "Failed"),
    ]
  })
  await compare()
  expect(now().differing).toEqual([])
  const [web] = now().result?.rows ?? []
  readObjects.mockClear()
  await act(async () => now().onOpenRow(web))
  await act(async () => now().onOpenRow(web))
  expect(
    readObjects.mock.calls.map(([id, kind, { labelSelector }]) => [
      id,
      kind.kind,
      labelSelector,
    ]),
  ).toEqual([
    ["c-dev", "Pod", "app=web"],
    ["c-staging", "Pod", "app=web"],
  ])
  expect(now().running[web.key]).toMatchObject({
    state: "read",
    retagged: ["app"],
    left: { images: [{ digests: [digest("a")] }] },
  })
  expect(now().differing).toHaveLength(1)
})

it("reads the Pods of Jobs filtered by owner uid for a CronJob. Reads nothing when there is no Job", async () => {
  const cron = row("report", {
    metadata: { uid: "uid-cron" },
    spec: {
      jobTemplate: {
        spec: {
          template: {
            spec: { containers: [{ name: "app", image: "job:1" }] },
          },
        },
      },
    },
  })
  const job = (name: string, uid: string) =>
    row(name, {
      metadata: {
        ownerReferences: [{ kind: "CronJob", uid, controller: true }],
      },
    })
  const { now, compare, readObjects } = setup((id, kind) => {
    if (kind === "CronJob") return [cron]
    if (kind === "Job")
      return id === "c-dev"
        ? [job("report-1", "uid-cron"), job("report-2", "uid-other")]
        : []
    if (kind === "Pod")
      return [pod("report-1-x", "job:1", `r/job@${digest("a")}`, "Succeeded")]
    return []
  })
  await compare()
  const [report] = now().result?.rows ?? []
  await act(async () => now().onOpenRow(report))
  const pods = readObjects.mock.calls.filter(([, kind]) => kind.kind === "Pod")
  expect(pods.map(([id, , { labelSelector }]) => [id, labelSelector])).toEqual([
    ["c-dev", "job-name in (report-1)"],
  ])
  expect(now().running[report.key].left?.images[0].digests).toEqual([
    digest("a"),
  ])
  expect(now().running[report.key].right?.images).toEqual([])
})

it("compares different namespaces in the same tab, and uses the namespace in the names too", async () => {
  const { now, compare } = setup(() => [], { tabs: [tab("dev")] })
  expect(now().blocked).toBe(
    "Select another cluster or another namespace first",
  )
  act(() => now().onRightNamespace("shop-2"))
  await compare()
  expect(now().result?.names).toEqual({ left: "shop", right: "shop-2" })
  // After reselecting, do not show the previous result.
  act(() => now().onRightNamespace("shop-3"))
  expect(now().result).toBeNull()
})
