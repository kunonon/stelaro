import { expect, it } from "vitest"
import {
  confirmResult,
  lostResult,
} from "@/adapter/in/components/follow-result"
import { RESOURCE_KINDS, type ResourceKind } from "@/domain/resource"

const kindOf = (name: string) =>
  RESOURCE_KINDS.find(({ kind }) => kind === name) as ResourceKind

it.each([
  ["PersistentVolumeClaim", /The data in the volume does not come back/],
  ["Namespace", /The resources that were in it do not come back/],
])(
  "when %s disappears, first says what recreating it will not restore",
  (kind, note) => {
    const result = lostResult({
      kind: kindOf(kind),
      goneAt: 2,
      recreated: false,
      editingOld: false,
      readAt: 1,
      now: 3,
      recreate: { onSelect: () => {} },
      onShowNew: () => {},
    })
    expect(result?.detail).toMatch(note)
    expect(result?.actions?.map(({ label }) => label)).toEqual(["Recreate…"])
  },
)

it.each(["notApplied", "unknown"] as const)(
  "for %s, besides rechecking, a reload that keeps the edit can also be chosen",
  (answer) => {
    const result = confirmResult(
      {
        mode: "update",
        reason: "Timed out",
        checked: { at: 1, object: null, result: { answer, basis: "" } },
        readError: "",
        onCheck: () => {},
        onDismiss: () => {},
      },
      {
        checking: false,
        now: 2,
        reload: { label: "Reload and keep my edits", onSelect: () => {} },
      },
    )
    expect(result?.actions?.map(({ label }) => label)).toEqual([
      "Reload and keep my edits",
      "Check result",
    ])
  },
)

it("while completion cannot be claimed, the configuration behind the missing response can also be opened", () => {
  const actionsOf = (answer: "notApplied" | "unknown" | "applied" | null) =>
    confirmResult(
      {
        mode: "update",
        reason: 'failed calling webhook "check.example.com"',
        checked: answer && {
          at: 1,
          object: null,
          result: { answer, basis: "" },
        },
        readError: "",
        onCheck: () => {},
        onDismiss: () => {},
      },
      {
        checking: false,
        now: 2,
        causes: [{ label: "Open the webhook", onSelect: () => {} }],
      },
    )?.actions?.map(({ label }) => label)
  for (const answer of [null, "notApplied", "unknown"] as const)
    expect(actionsOf(answer)).toEqual(["Check result", "Open the webhook"])
  expect(actionsOf("applied")).toEqual([])
})

it("even when the create result cannot be determined, an object with the same name can be opened", () => {
  const object = { kind: "ConfigMap", metadata: { name: "made" } }
  const result = confirmResult(
    {
      mode: "create",
      reason: "Timed out",
      checked: { at: 1, object, result: { answer: "unknown", basis: "" } },
      readError: "",
      onCheck: () => {},
      onDismiss: () => {},
    },
    {
      checking: false,
      now: 2,
      open: { label: "Open the resource", onSelect: () => {} },
    },
  )
  expect(result?.actions?.map(({ label }) => label)).toEqual([
    "Open the resource",
    "Check result",
  ])
})
