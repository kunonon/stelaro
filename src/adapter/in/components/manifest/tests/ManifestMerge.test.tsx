import { cleanup, render, screen, within } from "@testing-library/react"
import { afterEach, expect, it, vi } from "vitest"
import { ManifestMerge } from "@/adapter/in/components/manifest/ManifestMerge"
import type { MergeView } from "@/adapter/in/hooks/useManifestEditor"
import { LAST_APPLIED } from "@/domain/manifest"
import { compareThree, groupItems } from "@/domain/three-way"

afterEach(cleanup)

const view = (
  [base, mine, theirs]: [unknown, unknown, unknown],
  changes: Partial<MergeView> = {},
): MergeView => ({
  ...groupItems(compareThree(base, mine, theirs)),
  choices: new Map(),
  onChoose: vi.fn(),
  refused: true,
  blocked: "",
  onMerge: vi.fn(),
  onReveal: null,
  onHide: null,
  secret: false,
  onKeepText: vi.fn(),
  onClose: vi.fn(),
  ...changes,
})
const spec = (value: Record<string, unknown>, status = 1) => ({
  spec: value,
  status,
})
const button = (name: string | RegExp) => screen.getByRole("button", { name })
const isDisabled = (element: HTMLElement) =>
  element.getAttribute("aria-disabled") === "true"

it("conflicting fields show the values of the 3 versions, and merging is disabled until all are chosen", () => {
  const versions = [
    spec({ a: 1, b: 1, c: 1 }),
    spec({ a: 2, b: 1, c: 2 }),
    spec({ a: 3, b: 2, c: 1 }),
  ] as [unknown, unknown, unknown]
  const merge = view(versions)
  const { rerender } = render(<ManifestMerge merge={merge} />)
  const heading = screen.getByRole("heading", {
    name: "1 conflict, 1 change on the server",
  })
  expect(document.activeElement).toBe(heading)
  const groups = ["Both changed", "Changed on the server", "Your edits"].map(
    (name) => screen.getByRole("region", { name }).textContent,
  )
  expect(groups[0]).toContain("spec.aWhen opened1Mine2Latest3")
  expect(groups[1]).toContain("spec.bWhen opened1Latest2")
  expect(groups[2]).toContain("spec.cWhen opened1Mine2")
  expect(isDisabled(button("Merge into editor"))).toBe(true)
  expect(
    screen.getByText("Choose a version for each conflict first"),
  ).toBeTruthy()

  button("Take theirs: spec.a").click()
  expect(merge.onChoose).toHaveBeenCalledWith(merge.both[0], "theirs")
  rerender(
    <ManifestMerge
      merge={view(versions, {
        choices: new Map([[merge.both[0].key, "theirs"]]),
        onMerge: merge.onMerge,
      })}
    />,
  )
  expect(button("Take theirs: spec.a").getAttribute("aria-pressed")).toBe(
    "true",
  )
  expect(button("Keep mine: spec.a").getAttribute("aria-pressed")).toBe("false")
  button("Merge into editor").click()
  expect(merge.onMerge).toHaveBeenCalledTimes(1)
})

it("differences only in controller fields are reported in text instead of being listed", () => {
  render(
    <ManifestMerge
      merge={view([spec({ a: 1 }), spec({ a: 2 }), spec({ a: 1 }, 2)])}
    />,
  )
  expect(screen.getByRole("heading", { name: "No conflicts" })).toBeTruthy()
  expect(screen.getByText(/^Not saved\./).textContent).toContain(
    "Only status and other fields that controllers write changed",
  )
  expect(screen.queryByText("status")).toBeNull()
  expect(isDisabled(button("Merge into editor"))).toBe(false)
})

it("for the last-applied annotation, shows only that it changed, not its value", () => {
  const of = (value: string) => ({
    metadata: { annotations: { [LAST_APPLIED]: value } },
  })
  render(
    <ManifestMerge
      merge={view([of("plain-old"), of("plain-old"), of("plain-new")])}
    />,
  )
  expect(screen.getByText(new RegExp(LAST_APPLIED))).toBeTruthy()
  expect(document.body.textContent).not.toContain("plain-")
})

it("shows missing values, long values, names of removed elements and order checks in readable form", () => {
  const long = Array.from({ length: 6 }, (_, at) => `line ${at}`).join("\n")
  const names = (...items: string[]) => items.map((name) => ({ name }))
  render(
    <ManifestMerge
      merge={view([
        { list: names("A", "B"), added: names("A") },
        { list: names("B", "A", "MINE"), added: names("A", "M"), text: long },
        { list: names("A", "B", "THEIRS"), added: names("A", "T") },
      ])}
    />,
  )
  expect(screen.getByText("Keep mine removes: THEIRS")).toBeTruthy()
  expect(screen.getByText("Take theirs removes: MINE")).toBeTruthy()
  expect(
    screen.getAllByText("Both sides added items here. Check the order."),
  ).toHaveLength(2)
  const mine = within(screen.getByRole("region", { name: "Your edits" }))
  expect(mine.getAllByText("(not set)")).toHaveLength(2)
  const more = mine.getByRole("button", { name: "Show all: text, Mine" })
  expect(more.getAttribute("aria-expanded")).toBe("false")
})

it("shows why it cannot auto-merge and the way forward keeping the body, and reports that deletion has started", () => {
  const merge = view(
    [
      { metadata: { name: "a" } },
      { metadata: { name: "a" } },
      { metadata: { name: "a", deletionTimestamp: "2026-12-23T00:00:00Z" } },
    ],
    { blocked: "This text uses YAML anchors." },
  )
  render(<ManifestMerge merge={merge} />)
  expect(screen.getAllByRole("alert").map((node) => node.textContent)).toEqual([
    "Warning: deletion of this resource has started.",
    "This text uses YAML anchors.",
  ])
  expect(isDisabled(button("Merge into editor"))).toBe(true)
  button("Keep my text as it is").click()
  expect(merge.onKeepText).toHaveBeenCalledTimes(1)
  button("Back to editing").click()
  expect(merge.onClose).toHaveBeenCalledTimes(1)
})

it("while Secret values are masked, shows only the names of changed keys", () => {
  const versions = [
    { data: { a: "bWFyay0x", b: "bWFyay0x" }, type: "x" },
    { data: { a: "bWFyay0y", b: "bWFyay0x" }, type: "x" },
    { data: { a: "bWFyay0z", b: "bWFyay00" }, type: "y" },
  ] as [unknown, unknown, unknown]
  const onReveal = vi.fn()
  const { container, rerender } = render(
    <ManifestMerge merge={view(versions, { onReveal })} />,
  )
  expect(container.innerHTML).not.toContain("bWFyay")
  expect(
    screen.getByRole("region", { name: "Both changed" }).textContent,
  ).toContain("data.aValue hidden")
  expect(
    screen.getByRole("region", { name: "Changed on the server" }).textContent,
  ).toContain("typeWhen openedxLatest")
  button("Reveal").click()
  expect(onReveal).toHaveBeenCalledTimes(1)
  // After showing, decodes values readable as text, and the same button masks them again
  const onHide = vi.fn()
  rerender(<ManifestMerge merge={view(versions, { onHide, secret: true })} />)
  expect(
    screen.getByRole("region", { name: "Both changed" }).textContent,
  ).toContain("data.aWhen openedmark-1Minemark-2Latestmark-3")
  button("Hide values").click()
  expect(onHide).toHaveBeenCalledTimes(1)
})
