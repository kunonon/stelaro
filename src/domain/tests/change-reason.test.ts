import { expect, it } from "vitest"
import {
  changeCauseOf,
  makesRevision,
  withChangeCause,
} from "@/domain/change-reason"

const workload = (image: string, kind = "Deployment") => ({
  apiVersion: "apps/v1",
  kind,
  metadata: { name: "web", annotations: { a: "b" } },
  spec: { replicas: 1, template: { spec: { image } } },
})

it("only a workload whose template changed creates a new revision", () => {
  expect(makesRevision(workload("1"), workload("2"))).toBe(true)
  const scaled = {
    ...workload("1"),
    spec: { ...workload("1").spec, replicas: 2 },
  }
  expect(makesRevision(workload("1"), scaled)).toBe(false)
  expect(
    makesRevision(workload("1", "ReplicaSet"), workload("2", "ReplicaSet")),
  ).toBe(false)
})

it("adds or removes only the reason annotation, keeping other annotations", () => {
  const given = withChangeCause(workload("1"), "INC-1")
  expect(changeCauseOf(given)).toBe("INC-1")
  expect(given).toMatchObject({ metadata: { annotations: { a: "b" } } })
  expect(withChangeCause(given, "")).toEqual(workload("1"))
})
