import { expect, it } from "vitest"
import { changeQuestion } from "@/domain/change-question"

const POD = {
  action: "Delete",
  kind: "pod",
  name: "web-1",
  connection: "stelaro-dev",
}

it("puts kind, name, namespace and target in one sentence", () => {
  expect(changeQuestion({ ...POD, namespace: "prod" })).toBe(
    "Delete pod web-1 in namespace prod on stelaro-dev?",
  )
})

it("omits the namespace phrase when namespace is missing or empty", () => {
  for (const namespace of [null, ""]) {
    expect(changeQuestion({ ...POD, namespace })).toBe(
      "Delete pod web-1 on stelaro-dev?",
    )
  }
})
