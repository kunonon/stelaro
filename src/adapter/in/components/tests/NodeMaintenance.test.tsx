import { cleanup, fireEvent, render, screen } from "@testing-library/react"
import { afterEach, expect, it, vi } from "vitest"
import { UpgradeView } from "@/adapter/in/components/list-views/UpgradeView"
import { NodeStuckSection } from "@/adapter/in/components/overview/NodeStuckSection"
import { DrainWork } from "@/adapter/in/components/works/DrainWork"
import { nodeOf, podOf } from "@/adapter/in/hooks/tests/node-drain-world"
import type { DrainWork as Work } from "@/adapter/in/hooks/useDrainWork"
import type { NodeStuck } from "@/adapter/in/hooks/useNodeStuck"
import type { UpgradeViewValue } from "@/adapter/in/hooks/useUpgradeView"
import { type DrainPod, drainPlan, inGroup } from "@/domain/drain-plan"
import type { StuckLine } from "@/domain/node-stuck"
import { upgradeNode } from "@/domain/node-upgrade"

afterEach(cleanup)

const podTable = {
  columns: ["Name", "Status", "Age"],
  rows: [],
  truncated: false,
}
const rowOf = (name: string, object: unknown) => ({
  key: name,
  name,
  namespace: "shop",
  cells: [name, "Running", "1d"],
  object,
})

it("Upgrade writes Can't count, not 0, for the unreadable Pod count, and lists all facts for readable Pods", () => {
  const openPod = vi.fn()
  const node = {
    ...upgradeNode(nodeOf("n1", { unschedulable: true })),
    daemons: 0,
  }
  const view = (more: Partial<UpgradeViewValue>) =>
    ({
      groups: [{ version: "v1.33.1", nodes: ["n1"], skew: null }],
      cordoned: [{ ...node, left: null }],
      total: 1,
      podTable: null,
      server: "v1.33",
      error: "",
      podsNote: "Could not read pods: forbidden",
      notes: [],
      readAt: null,
      openNode: () => {},
      openPod,
      ...more,
    }) as unknown as UpgradeViewValue
  const { rerender } = render(<UpgradeView {...view({})} />)
  expect(screen.getAllByRole("cell", { name: "Can't count" })).toHaveLength(2)
  expect(screen.queryByRole("cell", { name: "0" })).toBeNull()

  // While still reading, do not make values look absent.
  rerender(<UpgradeView {...view({ podsNote: "" })} />)
  expect(screen.getAllByRole("cell", { name: "…" })).toHaveLength(2)
  fireEvent.click(screen.getAllByRole("button", { expanded: false })[0])
  expect(screen.getByText("Reading pods…")).toBeTruthy()
  fireEvent.click(screen.getAllByRole("button", { expanded: true })[0])

  const facts = ["Terminating for 10m", "Finalizers left: example.com/hold"]
  rerender(
    <UpgradeView
      {...view({
        podsNote: "",
        podTable,
        cordoned: [{ ...node, left: [{ row: rowOf("a", {}), facts }] }],
      })}
    />,
  )
  screen.getByRole("cell", { name: "0" })
  fireEvent.click(screen.getByRole("button", { name: "n1" }))
  for (const fact of facts) screen.getByText(fact)
  fireEvent.click(screen.getByRole("button", { name: "Open Pod/a" }))
  expect(openPod).toHaveBeenCalledTimes(1)
})

it("Stuck on this node counts only the leftovers of cleanup, and does not write that nothing remains when only part could be read", () => {
  const line = (key: string, left: boolean, fact: string): StuckLine => ({
    key,
    pod: null,
    left,
    facts: [fact],
    volumes: [],
  })
  const show = (more: Partial<NodeStuck>) => (
    <NodeStuckSection
      ready="Not ready"
      marked={false}
      lines={[]}
      partial={false}
      others={0}
      loading={false}
      notes={[]}
      readAt={null}
      refresh={() => {}}
      openRelated={() => null}
      {...more}
    />
  )
  const { rerender } = render(
    show({
      lines: [
        line("a", true, "No pod"),
        line("b", false, "Used by web"),
        line("c", false, "Can't tell"),
      ],
    }),
  )
  screen.getByText(/1 not cleaned up/)
  screen.getByText("Used by web")
  rerender(show({ lines: [line("b", false, "Used by web")] }))
  expect(screen.queryByText(/not cleaned up/)).toBeNull()
  rerender(show({}))
  screen.getByText("No pod is waiting to be deleted here.")
  rerender(show({ partial: true, notes: ["Only the first 1 pods"] }))
  expect(screen.queryByText(/No pod is waiting/)).toBeNull()
})

it("the Drain screen does not count Pods that cannot be evicted, and conveys consent per category with checkboxes", () => {
  const all = (items: unknown[]) => ({ items, error: "", truncated: false })
  const budget = (name: string) => ({
    metadata: { name, namespace: "shop" },
    spec: { selector: { matchLabels: { app: "web" } } },
    status: { disruptionsAllowed: 1 },
  })
  const plan = drainPlan("n1", {
    pods: all([
      podOf("held", "web"),
      podOf("free", "db", {
        spec: { volumes: [{ name: "cache", emptyDir: {} }] },
      }),
    ]),
    budgets: all([budget("one"), budget("two")]),
    volumes: all([]),
    nodes: all([nodeOf("n1"), nodeOf("n2")]),
  })
  if (!plan) throw new Error("no plan")
  const onConsent = vi.fn()
  const work = {
    question: "Drain node n1?",
    table: podTable,
    plan,
    rowsOf: (group: Parameters<typeof inGroup>[1]) =>
      inGroup(plan, group).map(({ name, object, facts }: DrainPod) => ({
        row: rowOf(name, object),
        facts,
      })),
    readAt: null,
    loading: false,
    error: "",
    cordoned: false,
    consents: [{ group: "emptyDir", count: 1, agreed: false }],
    onConsent,
    until: null,
    blocked: "Confirm what is lost first",
    readOnly: false,
  } as unknown as Work
  render(<DrainWork work={work} busy={null} denied={null} />)
  screen.getByText(/Then 1 pod is evicted .* 1 pod can't be evicted and stays/)
  screen.getByRole("region", { name: "Can't be evicted" })
  expect(screen.queryByText(/These wait until/)).toBeNull()
  screen.getByText(/so the API server refuses to evict it/)
  fireEvent.click(
    screen.getByRole("checkbox", { name: "Lose the emptyDir data of 1 pod" }),
  )
  expect(onConsent).toHaveBeenCalledWith("emptyDir", true)
})
