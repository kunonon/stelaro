import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { BottomPanel } from "@/adapter/in/components/BottomPanel"
import { OperationLog as Rows } from "@/adapter/in/components/OperationLog"
import { OperationLogControls } from "@/adapter/in/components/OperationLogControls"
import { useOperationView } from "@/adapter/in/hooks/useOperationView"
import { kubectlCommand } from "@/domain/kubectl"
import type { Operation, RequestInfo } from "@/domain/operation"

afterEach(() => {
  cleanup()
  // jsdom does not have it, so remove what the test injected.
  Reflect.deleteProperty(HTMLElement.prototype, "getAnimations")
})

type LogProps = Pick<
  Parameters<typeof BottomPanel>[0],
  "id" | "height" | "onHeightChange" | "open" | "onClosed" | "onClose"
> & {
  operations: Operation[]
  error: string
  onCopy: (text: string) => Promise<void>
}

// The same combination as App's OperationLogDock. Renders frame, heading, and content together.
function OperationLog({ operations, error, onCopy, ...panel }: LogProps) {
  const view = useOperationView(operations, new Map())
  return (
    <BottomPanel
      {...panel}
      selected="operations"
      onSelect={() => {}}
      tabs={[
        {
          id: "operations",
          label: "Operation Log",
          actions: (
            <OperationLogControls
              filter={view.filter}
              onFilterChange={view.setFilter}
              cluster={view.cluster}
              clusters={view.clusters}
              onClusterChange={view.setCluster}
              rowCount={view.rows.length}
              markdown={() => view.markdown((at) => `t${at}`)}
              onCopy={onCopy}
              missing={{ count: 0, disabled: null, onOpen: () => {} }}
            />
          ),
          body: (
            <Rows
              rows={view.rows}
              filtered={view.filtered}
              error={error}
              selectedKey={view.selectedKey}
              onSelect={view.select}
              onToggle={view.toggle}
              reveal={view.reveal}
              onRevealed={view.revealed}
              commandOf={(entry) => kubectlCommand(entry, null, "posix")}
              onCopy={onCopy}
            />
          ),
        },
      ]}
    />
  )
}

function props(overrides: Partial<LogProps> = {}): LogProps {
  return {
    id: "log",
    onCopy: vi.fn(async () => {}),
    operations: [],
    error: "",
    height: null,
    onHeightChange: vi.fn(),
    open: false,
    onClosed: vi.fn(),
    onClose: vi.fn(),
    ...overrides,
  }
}

// Animation whose end timing the test decides.
function stubAnimation() {
  let finish = () => {}
  const finished = new Promise<void>((resolve) => {
    finish = resolve
  })
  Object.defineProperty(HTMLElement.prototype, "getAnimations", {
    configurable: true,
    value: () => [{ finished }],
  })
  return finish
}

it("calls onClosed only once, after the closing animation finishes", async () => {
  const finish = stubAnimation()
  const shared = props()
  render(<OperationLog {...shared} />)
  await Promise.resolve()
  expect(shared.onClosed).not.toHaveBeenCalled()

  finish()
  await vi.waitFor(() => expect(shared.onClosed).toHaveBeenCalledTimes(1))
})

it("does not call onClosed after the animation finishes if reopened while closing", async () => {
  const finish = stubAnimation()
  const shared = props()
  const { rerender } = render(<OperationLog {...shared} />)
  rerender(<OperationLog {...shared} open />)

  finish()
  // So as not to depend on the number of microtask stages, wait one macrotask before checking.
  await new Promise((resolve) => setTimeout(resolve, 0))
  expect(shared.onClosed).not.toHaveBeenCalled()
})

it("does not call onClosed while open", async () => {
  const shared = props({ open: true })
  render(<OperationLog {...shared} />)
  await Promise.resolve()
  expect(shared.onClosed).not.toHaveBeenCalled()
})

it("shows the reason as an alert when records could not be received", () => {
  render(<OperationLog {...props({ open: true, error: "channel closed" })} />)
  expect(screen.getByRole("alert").textContent).toBe(
    "Could not receive the Operation Log: channel closed",
  )
})

const operation = (id: number, extra: Partial<Operation> = {}): Operation => ({
  id,
  kind: "api",
  context: "dev",
  action: "GET",
  target: `https://k3s:6443/api/v1/pods?limit=${id}`,
  startedAt: 0,
  durationMs: 41,
  status: 200,
  bytes: 10,
  error: null,
  cancelled: false,
  expected: null,
  warnings: [],
  stream: false,
  connectionId: "c1",
  purpose: null,
  request: null,
  batch: null,
  auditId: null,
  answeredAt: null,
  unsent: false,
  ...extra,
})

// Lists ids 1 to count from oldest (the screen shows newest first).
const operationsUpTo = (count: number) =>
  Array.from({ length: count }, (_, index) => operation(index + 1))

const panel = () => screen.getByRole("region", { name: "Selected operation" })
const rowOf = (id: number) =>
  screen
    .getAllByRole("row")
    .find((row) => row.textContent?.includes(`limit=${id}`)) as HTMLElement

it("truncates failed rows to one line too, and shows the full Target and Result in the box below the table when a row is selected", () => {
  const reason = "no response from the cluster within 30 seconds"
  render(
    <OperationLog
      {...props({
        open: true,
        operations: [
          operation(1, {
            durationMs: 30_000,
            status: null,
            bytes: null,
            error: reason,
          }),
          operation(2),
        ],
      })}
    />,
  )
  // To keep row heights even, the Result of failed rows is truncated too. Hovering shows the full
  // text.
  const failed = screen.getByText(reason).closest("td")
  expect(failed?.className).toContain("truncate")
  expect(failed?.getAttribute("title")).toBe(reason)
  expect(rowOf(1).getAttribute("data-state")).toBe("failed")

  expect(panel().textContent).toMatch(
    /^Select an operation to see its full target and result\./,
  )
  // Pressing puts focus on the row (jsdom's click does not move focus, so move it directly).
  act(() => rowOf(1).focus())
  expect(rowOf(1).hasAttribute("data-selected")).toBe(true)
  expect(within(panel()).getByText(reason)).toBeTruthy()
  expect(
    within(panel()).getByText("https://k3s:6443/api/v1/pods?limit=1"),
  ).toBeTruthy()
  expect(within(panel()).getByText(/ dev GET$/)).toBeTruthy()
})

it("shows only the cluster name for long cloud context names in the table, with the full name in title and the box below", () => {
  const context = "arn:aws:eks:ap-northeast-1:123456789012:cluster/prod"
  render(
    <OperationLog
      {...props({ open: true, operations: [operation(1, { context })] })}
    />,
  )
  const cell = within(rowOf(1)).getByText("prod")
  expect(cell.getAttribute("title")).toBe(context)
  expect(cell.className).toContain("truncate")
  act(() => rowOf(1).focus())
  expect(panel().textContent).toContain(context)
})

it("gives the selected row the selection background with a variant matching valueless data-selected, without stacking the hover overlay, and returns only faint canceled text to foreground", () => {
  render(
    <OperationLog
      {...props({
        open: true,
        operations: [
          operation(1, { status: null, error: "refused" }),
          operation(2, { status: null, cancelled: true }),
        ],
      })}
    />,
  )
  for (const id of [1, 2]) {
    act(() => rowOf(id).focus())
    const row = rowOf(id)
    // The data-selected: variant matches only [data-selected="true"], so this valueless attribute
    // got no fill.
    expect(row.getAttribute("data-selected")).toBe("")
    const classes = row.className.split(" ")
    expect(classes).toContain("data-[selected]:bg-selected")
    // The hover overlay of table rows is not stacked on the selected row.
    expect(classes).toContain("data-[selected]:bg-none")
  }
  expect(rowOf(1).getAttribute("data-state")).toBe("failed")
  expect(rowOf(2).getAttribute("data-state")).toBe("cancelled")
  // Only the faint canceled text is returned to foreground. The failure red meets 4.5:1 even on the
  // selected row fill, so keep it.
  expect(rowOf(2).className).toContain(
    "data-[selected]:data-[state=cancelled]:text-foreground",
  )
  expect(rowOf(1).className).not.toContain(
    "data-[selected]:data-[state=failed]:text-foreground",
  )
})

it("selects the next row with ↓ and changes the box content", () => {
  render(
    <OperationLog {...props({ open: true, operations: operationsUpTo(3) })} />,
  )
  // Newest first, so the top is id 3.
  act(() => rowOf(3).focus())
  expect(within(panel()).getByText(/limit=3$/)).toBeTruthy()
  fireEvent.keyDown(rowOf(3), { key: "ArrowDown" })
  expect(document.activeElement).toBe(rowOf(2))
  expect(within(panel()).getByText(/limit=2$/)).toBeTruthy()
  expect(rowOf(3).hasAttribute("data-selected")).toBe(false)
})

it("is exposed as a grid, with aria-selected only on the row of the record whose full text is in the box below. No row has it at first", () => {
  render(
    <OperationLog {...props({ open: true, operations: operationsUpTo(3) })} />,
  )
  expect(screen.getByRole("grid")).toBeTruthy()
  // The first row is a Tab stop but is not yet selected.
  expect(screen.queryAllByRole("row", { selected: true })).toHaveLength(0)
  act(() => rowOf(2).focus())
  expect(screen.getAllByRole("row", { selected: true })).toEqual([rowOf(2)])
  // Keys such as Page Down and End also work, and select the row moved to.
  fireEvent.keyDown(rowOf(2), { key: "End" })
  expect(document.activeElement).toBe(rowOf(1))
  expect(screen.getAllByRole("row", { selected: true })).toEqual([rowOf(1)])
})

it("does not change the selected record when new records arrive on top. When it is pushed out of the list, nothing is selected", () => {
  const shared = props({ open: true, operations: operationsUpTo(3) })
  const { rerender } = render(<OperationLog {...shared} />)
  act(() => rowOf(2).focus())

  rerender(
    <OperationLog
      {...shared}
      operations={[...operationsUpTo(3), operation(4), operation(5)]}
    />,
  )
  expect(within(panel()).getByText(/limit=2$/)).toBeTruthy()
  expect(rowOf(2).hasAttribute("data-selected")).toBe(true)

  // The limit pushed out the old ones (ids 1 and 2).
  act(() => (document.activeElement as HTMLElement | null)?.blur())
  rerender(
    <OperationLog
      {...shared}
      operations={[operation(3), operation(4), operation(5)]}
    />,
  )
  expect(panel().textContent).toMatch(
    /^Select an operation to see its full target and result\./,
  )
})

it("does not stop on the outer frame of the table, and has only one row that is a Tab stop", () => {
  render(
    <OperationLog {...props({ open: true, operations: operationsUpTo(3) })} />,
  )
  expect(screen.queryByRole("region", { name: "Operations" })).toBeNull()
  const rows = screen.getAllByRole("row").slice(1)
  expect(rows.map((row) => row.getAttribute("tabindex"))).toEqual([
    "0",
    "-1",
    "-1",
  ])
})

describe("renders only visible rows", () => {
  const ROW = 24
  const originalClientHeight = Object.getOwnPropertyDescriptor(
    HTMLElement.prototype,
    "clientHeight",
  )
  const originalRect = Element.prototype.getBoundingClientRect
  const rect = (top: number) => ({ top, bottom: top }) as DOMRect

  // jsdom does not compute layout, so replace the height of the scroll frame and the row tops. Take
  // the frame top as 0; tbody starts below the one heading row, and rows go down by ROW.
  beforeEach(() => {
    Object.defineProperty(HTMLElement.prototype, "clientHeight", {
      configurable: true,
      get(this: HTMLElement) {
        return this.matches('[data-slot="table-container"]') ? 240 : 0
      },
    })
    Element.prototype.getBoundingClientRect = function (this: Element) {
      const body = this.closest("tbody")
      if (!body) return rect(0)
      const scroller = this.closest('[data-slot="table-container"]')
      const top = ROW - (scroller?.scrollTop ?? 0)
      const index = this.getAttribute("data-row-index")
      return rect(index === null ? top : top + Number(index) * ROW)
    }
  })
  afterEach(() => {
    if (originalClientHeight)
      Object.defineProperty(
        HTMLElement.prototype,
        "clientHeight",
        originalClientHeight,
      )
    Element.prototype.getBoundingClientRect = originalRect
  })

  // Inject a writable scrollTop and notify that it scrolled.
  function scrollTo(top: number) {
    const scroller = document.querySelector(
      '[data-slot="table-container"]',
    ) as HTMLElement
    let current = top
    Object.defineProperty(scroller, "scrollTop", {
      configurable: true,
      get: () => current,
      set: (value: number) => {
        current = value
      },
    })
    fireEvent.scroll(scroller)
    return scroller
  }

  it("renders only the visible range and around it, with the total row count in aria-rowcount", () => {
    render(
      <OperationLog
        {...props({ open: true, operations: operationsUpTo(1000) })}
      />,
    )
    scrollTo(0)
    expect(screen.getByRole("grid").getAttribute("aria-rowcount")).toBe("1001")
    const shown = document.querySelectorAll("tbody tr[data-row-index]")
    expect(shown.length).toBeGreaterThan(0)
    expect(shown.length).toBeLessThan(40)
  })

  it("increases scrollTop by 3 rows when 3 arrive above while not at the top, so the viewed rows do not move", () => {
    const shared = props({ open: true, operations: operationsUpTo(100) })
    const { rerender } = render(<OperationLog {...shared} />)
    const scroller = scrollTo(10 * ROW)
    rerender(<OperationLog {...shared} operations={operationsUpTo(103)} />)
    expect(scroller.scrollTop).toBe(13 * ROW)
  })

  it("does not change scrollTop when records arrive above while viewing the top (newest row)", () => {
    const shared = props({ open: true, operations: operationsUpTo(100) })
    const { rerender } = render(<OperationLog {...shared} />)
    const scroller = scrollTo(0)
    rerender(<OperationLog {...shared} operations={operationsUpTo(103)} />)
    expect(scroller.scrollTop).toBe(0)
  })
})

it("adds the warning count to Result and shows the full text when the row is selected, without making it a failed row", () => {
  render(
    <OperationLog
      {...props({
        open: true,
        operations: [
          operation(1, { warnings: ["spec.a is deprecated", "second"] }),
          operation(2),
        ],
      })}
    />,
  )
  expect(screen.getByText("200, 2 warnings")).toBeTruthy()
  expect(rowOf(1).getAttribute("data-state")).toBe("ok")
  act(() => rowOf(1).focus())
  expect(panel().textContent).toContain("spec.a is deprecated\nsecond")
  act(() => rowOf(2).focus())
  expect(panel().textContent).not.toContain("Warnings")
})

const change = (id: number, extra: Partial<Operation> = {}) =>
  operation(id, { action: "DELETE", purpose: "delete", ...extra })
const batched = (id: number, index: number, extra: Partial<Operation> = {}) =>
  change(id, {
    batch: { id: "b1", label: "Delete finished pods", index },
    ...extra,
  })

describe("requests sent together", () => {
  const operations = [
    operation(1),
    batched(2, 1),
    batched(3, 2, { status: 409 }),
    operation(4),
  ]
  const header = () =>
    within(screen.getByRole("treegrid"))
      .getByText("Delete finished pods")
      .closest("tr") as HTMLElement

  it("collapses into one row, opens and closes with Enter, Space, →, ←, and row press, and the inner requests read in the same box as ordinary requests", () => {
    render(<OperationLog {...props({ open: true, operations })} />)
    expect(screen.getByRole("treegrid")).toBeTruthy()
    const rows = () => screen.getAllByRole("row").slice(1)
    expect(rows()).toHaveLength(3)
    expect(header().getAttribute("aria-expanded")).toBe("false")
    expect(header().getAttribute("data-state")).toBe("failed")
    expect(within(header()).getByText("2 requests, 1 failed")).toBeTruthy()

    act(() => header().focus())
    expect(panel().textContent).toContain("Press Enter to show its requests.")
    fireEvent.keyDown(header(), { key: "ArrowRight" })
    expect(header().getAttribute("aria-expanded")).toBe("true")
    expect(rows()).toHaveLength(5)
    // → while open does not close it.
    fireEvent.keyDown(header(), { key: "ArrowRight" })
    expect(rows()).toHaveLength(5)

    fireEvent.keyDown(header(), { key: "ArrowDown" })
    expect(document.activeElement).toBe(rowOf(3))
    expect(rowOf(3).getAttribute("aria-level")).toBe("2")
    expect(within(panel()).getByText("409")).toBeTruthy()
    // ← on an inner row returns to the heading.
    fireEvent.keyDown(rowOf(3), { key: "ArrowLeft" })
    expect(document.activeElement).toBe(header())
    fireEvent.keyDown(header(), { key: "ArrowLeft" })
    expect(rows()).toHaveLength(3)

    fireEvent.keyDown(header(), { key: "Enter" })
    expect(rows()).toHaveLength(5)
    fireEvent.keyDown(header(), { key: " " })
    expect(rows()).toHaveLength(3)
    fireEvent.click(header())
    expect(rows()).toHaveLength(5)
  })

  it("← on an inner row still returns to the heading after new records arrive on top", () => {
    const shared = props({ open: true, operations })
    const { rerender } = render(<OperationLog {...shared} />)
    fireEvent.click(header())
    act(() => rowOf(2).focus())
    rerender(
      <OperationLog
        {...shared}
        operations={[...operations, operation(5), operation(6)]}
      />,
    )
    fireEvent.keyDown(rowOf(2), { key: "ArrowLeft" })
    expect(document.activeElement).toBe(header())
  })

  it("keeps only failed content when filtering by Failed, writing the total and shown counts separately", () => {
    render(<OperationLog {...props({ open: true, operations })} />)
    fireEvent.click(header())
    fireEvent.change(screen.getByLabelText("Show operations"), {
      target: { value: "failed" },
    })
    expect(screen.getAllByRole("row").slice(1)).toHaveLength(2)
    expect(
      within(header()).getByText("2 requests, 1 failed, 1 shown"),
    ).toBeTruthy()
  })
})

it("says so when filtering and cluster selection leave nothing that matches", () => {
  render(
    <OperationLog
      {...props({
        open: true,
        operations: [
          operation(1),
          change(2, { purpose: "kill" }),
          operation(3, { connectionId: "c2", context: "stage" }),
        ],
      })}
    />,
  )
  const rows = () => screen.getAllByRole("row").slice(1)
  const show = screen.getByLabelText("Show operations")
  fireEvent.change(show, { target: { value: "changes" } })
  expect(rows()).toHaveLength(1)
  // Distinguishable from Delete, although both send the same DELETE.
  expect(within(rows()[0]).getByText("Kill")).toBeTruthy()
  fireEvent.change(show, { target: { value: "failed" } })
  expect(screen.getByText("No operations match the filter")).toBeTruthy()

  fireEvent.change(show, { target: { value: "all" } })
  const cluster = screen.getByLabelText("Cluster") as HTMLSelectElement
  expect([...cluster.options].map(({ text }) => text)).toEqual([
    "All clusters",
    "dev",
    "stage",
  ])
  fireEvent.change(cluster, { target: { value: cluster.options[2].value } })
  expect(rows()).toHaveLength(1)
  expect(rows()[0].textContent).toContain("limit=3")
})

const REQUEST: RequestInfo = {
  verb: "get",
  group: "",
  version: "v1",
  resource: "pods",
  namespace: "shop",
  name: "web-0",
  subresource: null,
}

it("shows and can copy the kubectl command and Audit ID on the selected row, explaining why when there is none", async () => {
  const onCopy = vi.fn(async () => {})
  render(
    <OperationLog
      {...props({
        open: true,
        onCopy,
        operations: [
          operation(1, { request: REQUEST, auditId: "0a1b-2c" }),
          operation(2),
          // No response arrived.
          operation(3, { status: null, error: "refused" }),
          operation(4, { kind: "file", status: null, target: "/x?limit=4" }),
        ],
      })}
    />,
  )
  act(() => rowOf(1).focus())
  const command = "kubectl --context dev get pods web-0 -n shop -o yaml"
  expect(within(panel()).getByText(command)).toBeTruthy()
  fireEvent.click(
    within(panel()).getByRole("button", { name: "Copy kubectl command" }),
  )
  expect(onCopy).toHaveBeenLastCalledWith(command)
  fireEvent.click(
    within(panel()).getByRole("button", { name: "Copy audit ID" }),
  )
  expect(onCopy).toHaveBeenLastCalledWith("0a1b-2c")
  await act(async () => {})

  act(() => rowOf(2).focus())
  expect(panel().textContent).toContain("No single kubectl equivalent")
  expect(panel().textContent).toContain("Not returned by the server")
  act(() => rowOf(3).focus())
  expect(panel().textContent).not.toContain("Audit ID")
  act(() => rowOf(4).focus())
  expect(panel().textContent).not.toContain("Audit ID")
  expect(panel().textContent).not.toContain("kubectl")
})

it("copies the visible rows with Copy as Markdown under ⋯", async () => {
  const onCopy = vi.fn(async (_: string) => {})
  render(
    <OperationLog
      {...props({
        open: true,
        onCopy,
        operations: [operation(1), change(2, { request: REQUEST })],
      })}
    />,
  )
  fireEvent.change(screen.getByLabelText("Show operations"), {
    target: { value: "changes" },
  })
  fireEvent.click(
    screen.getByRole("button", { name: "More operation log actions" }),
  )
  fireEvent.click(
    await screen.findByRole("menuitem", { name: "Copy as Markdown" }),
  )
  await vi.waitFor(() => expect(onCopy).toHaveBeenCalled())
  expect(onCopy.mock.calls[0][0].split("\n").slice(2)).toEqual([
    "| t0 | dev | Delete | pods shop/web-0 | 200 |",
  ])
  expect(await screen.findByText("Copied 1 row")).toBeTruthy()
})

it("shows the count in the heading only while there are 403s, and can also open from ⋯", async () => {
  const onOpen = vi.fn()
  const controls = (count: number, disabled: string | null = null) => (
    <OperationLogControls
      filter="all"
      onFilterChange={() => {}}
      cluster=""
      clusters={[]}
      onClusterChange={() => {}}
      rowCount={0}
      markdown={() => ""}
      onCopy={async () => {}}
      missing={{ count, disabled, onOpen }}
    />
  )
  const { rerender } = render(controls(0))
  expect(screen.queryByRole("button", { name: /missing permission/ })).toBe(
    null,
  )
  rerender(controls(3))
  fireEvent.click(screen.getByRole("button", { name: "3 missing permissions" }))
  expect(onOpen).toHaveBeenCalledOnce()
  // If there is no tab to open in, show why it cannot be pressed.
  rerender(controls(1, "Connect to a cluster to check them."))
  const button = screen.getByRole("button", { name: "1 missing permission" })
  expect(button.getAttribute("aria-disabled")).toBe("true")
  fireEvent.click(
    screen.getByRole("button", { name: "More operation log actions" }),
  )
  const item = await screen.findByRole("menuitem", {
    name: /^Missing Permissions…/,
  })
  expect(item.textContent).toContain("Connect to a cluster to check them.")
})
