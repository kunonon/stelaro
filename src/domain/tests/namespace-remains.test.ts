import { describe, expect, it } from "vitest"
import { remainingContent, remainingObjects } from "@/domain/namespace-remains"

// A sentence k3s 1.37 actually writes.
const namespace = (conditions: object[]) => ({ status: { conditions } })
const content = (message: string) => ({
  type: "NamespaceContentRemaining",
  status: "True",
  message,
})

describe("what remains in a Namespace being deleted", () => {
  it("reads core and CRD kinds and counts from Conditions sentences", () => {
    const found = remainingContent(
      namespace([
        {
          type: "NamespaceDeletionContentFailure",
          status: "False",
          message: "All content successfully deleted",
        },
        content(
          "Some resources are remaining: configmaps. has 1 resource instances, widgets.example.com has 2 resource instances",
        ),
      ]),
    )
    expect(found?.kinds).toEqual([
      { resource: "configmaps", group: "", count: 1 },
      { resource: "widgets", group: "example.com", count: 2 },
    ])
    expect(found?.messages).toHaveLength(1)
  })

  it("does not turn unreadable sentences into kinds but keeps the sentence, and is null without Conditions", () => {
    expect(remainingContent(namespace([content("Something else")]))).toEqual({
      messages: ["Something else"],
      kinds: [],
    })
    expect(remainingContent(namespace([]))).toBeNull()
  })

  it("shows the manager that wrote the finalizer, Unknown if not known, and counts time minus the grace period", () => {
    const [object] = remainingObjects({
      columns: [],
      truncated: false,
      rows: [
        {
          key: "a",
          name: "a",
          namespace: "n",
          cells: [],
          object: {
            metadata: {
              finalizers: ["example.com/a", "example.com/b"],
              deletionTimestamp: "2026-01-01T00:00:30Z",
              deletionGracePeriodSeconds: 30,
              managedFields: [
                {
                  manager: "kubectl",
                  fieldsV1: {
                    "f:metadata": {
                      "f:finalizers": { 'v:"example.com/a"': {} },
                    },
                  },
                },
              ],
            },
          },
        },
      ],
    })
    expect(object.writtenBy).toEqual(["kubectl", "Unknown"])
    expect(object.since).toBe(Date.parse("2026-01-01T00:00:00Z"))
  })
})
