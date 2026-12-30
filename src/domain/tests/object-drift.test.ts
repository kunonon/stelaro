import { expect, it } from "vitest"
import { contentChanges, writersSince } from "@/domain/object-drift"

const LAST_APPLIED = "kubectl.kubernetes.io/last-applied-configuration"

it("does not treat differences only in status, version, controller annotations or the applied-body annotation as content changes", () => {
  const object = (version: string, more = {}) => ({
    metadata: {
      name: "web",
      resourceVersion: version,
      annotations: {
        "deployment.kubernetes.io/revision": version,
        [LAST_APPLIED]: version,
      },
      ...more,
    },
    spec: { replicas: 1 },
    status: { observedGeneration: Number(version) },
  })
  expect(contentChanges(object("1"), object("2"))).toEqual([])
  // Deletion having started is counted.
  expect(
    contentChanges(
      object("1"),
      object("2", { deletionTimestamp: "2026-12-23T00:00:00Z" }),
    ).map(({ label }) => label),
  ).toEqual(["metadata.deletionTimestamp"])
})

it("lists only writers with new or newer records, newest first, excluding status writes", () => {
  const entry = (manager: string, time: string, subresource?: string) => ({
    manager,
    operation: "Update",
    apiVersion: "apps/v1",
    time: `2026-12-23T00:00:0${time}Z`,
    ...(subresource ? { subresource } : {}),
  })
  const object = (...managedFields: unknown[]) => ({
    metadata: { managedFields },
  })
  const before = object(entry("helm", "1"), entry("stelaro", "2"))
  expect(
    writersSince(
      before,
      object(
        entry("helm", "1"),
        entry("stelaro", "5"),
        entry("kubectl-edit", "6"),
        entry("k3s", "7", "status"),
      ),
    ),
  ).toEqual(["kubectl-edit", "stelaro"])
  expect(writersSince(before, before)).toEqual([])
})
