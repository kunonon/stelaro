import { expect, it } from "vitest"
import { paneResult } from "@/adapter/in/components/pane-result-order"
import type { ResultLine } from "@/domain/change"

const entry = (id: string, tone?: ResultLine["tone"]) => ({
  id,
  result: tone && { tone, text: id },
})

it.each<[string, ReturnType<typeof entry>[], string, string | undefined]>([
  ["nothing", [entry("a")], "a", undefined],
  [
    "among finished ones, the last started",
    [entry("a", "done"), entry("save", "done")],
    "save",
    "save",
  ],
  [
    "one in progress before finished ones",
    [entry("a", "done"), entry("save", "progress")],
    "a",
    "save",
  ],
  [
    "a failure of the last started one before one in progress",
    [entry("a", "failed"), entry("save", "progress")],
    "a",
    "a",
  ],
  [
    "a failure of an earlier started one does not hide one in progress",
    [entry("a", "failed"), entry("save", "progress")],
    "save",
    "save",
  ],
  [
    "with no row for the last started one, list order",
    [entry("a"), entry("created", "done")],
    "a",
    "created",
  ],
])("picks one result row: %s", (_, entries, last, shown) => {
  expect(paneResult(entries, last)?.text).toBe(shown)
})

const line = (text: string, tone: ResultLine["tone"] = "note") => ({
  tone,
  text,
})
const FOLLOW = {
  lost: line("lost"),
  confirm: line("confirm"),
  drift: line("drift"),
  status: line("status"),
}

it.each<[string, ReturnType<typeof entry>[], (keyof typeof FOLLOW)[], string]>([
  [
    "an operation in progress before being gone",
    [entry("a", "progress")],
    ["lost"],
    "a",
  ],
  [
    "being gone before the save confirmation",
    [entry("a", "failed")],
    ["lost", "confirm"],
    "lost",
  ],
  [
    "the save confirmation before a failed operation",
    [entry("a", "failed")],
    ["confirm", "drift"],
    "confirm",
  ],
  [
    "a failed operation before a change made elsewhere",
    [entry("a", "failed")],
    ["drift"],
    "a",
  ],
  [
    "a change made elsewhere before a save being applied",
    [entry("save", "progress")],
    ["drift"],
    "drift",
  ],
  [
    "a status-only change after a save being applied",
    [entry("save", "progress")],
    ["status"],
    "save",
  ],
  [
    "a status-only change before a finished save",
    [entry("save", "done")],
    ["status"],
    "status",
  ],
])(
  "picks one alongside the current cluster state: %s",
  (_, entries, follow, shown) => {
    const last = entries[0].id
    expect(
      paneResult(
        entries,
        last,
        Object.fromEntries(follow.map((key) => [key, FOLLOW[key]])),
      )?.text,
    ).toBe(shown)
  },
)

it("an operation rejected due to recreation adds to the gone row that nothing was changed", () => {
  const refused = {
    tone: "failed" as const,
    text: "Nothing was changed: this resource was deleted and created again",
  }
  const shown = paneResult([{ id: "restart", result: refused }], "restart", {
    lost: { ...line("New resource"), detail: "The old one is still shown." },
  })
  expect(shown).toMatchObject({
    text: "New resource",
    detail: `${refused.text}\nThe old one is still shown.`,
  })
})

it("the gone row also keeps a finished operation's follow-up (open destination) and close buttons", () => {
  const onDismiss = () => {}
  const saved = {
    ...line("Evidence saved to /tmp/x"),
    tone: "done" as const,
    actions: [{ label: "Show in folder", onSelect: () => {} }],
    onDismiss,
  }
  const lost = {
    ...line("Gone"),
    actions: [{ label: "Recreate…", onSelect: () => {} }],
  }
  const shown = paneResult([{ id: "evidence", result: saved }], "evidence", {
    lost,
  })
  expect(shown).toMatchObject({ text: "Gone", detail: saved.text, onDismiss })
  expect(shown?.actions?.map(({ label }) => label)).toEqual([
    "Show in folder",
    "Recreate…",
  ])
})

it("if it vanished due to the last operation, reports completion first", () => {
  const evicted = { tone: "done" as const, text: "Evicted web", removed: true }
  const lost = { ...line("This resource no longer exists"), actions: [] }
  const entries = [{ id: "evict", result: evicted }]
  expect(paneResult(entries, "evict", { lost })).toMatchObject({
    tone: "done",
    text: "Evicted web",
    detail: "This resource no longer exists",
    actions: [],
  })
  // If another operation was started later, show only that it is gone
  expect(paneResult(entries, "restart", { lost })?.text).toBe(lost.text)
})

it("a long-running wait (background) does not hide results of other operations", () => {
  const waiting = {
    tone: "progress" as const,
    text: "Waiting",
    background: true,
  }
  const entries = [
    { id: "wait", result: waiting },
    { id: "restart", result: line("Restarted web") },
  ]
  expect(paneResult(entries, "restart")?.text).toBe("Restarted web")
  expect(paneResult(entries, "wait")?.text).toBe("Waiting")
  expect(
    paneResult(
      [entries[0], { id: "scale", result: { tone: "failed", text: "No" } }],
      "scale",
    )?.text,
  ).toBe("No")
})
