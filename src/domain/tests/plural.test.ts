import { expect, it } from "vitest"
import { plural } from "@/domain/plural"

it("uses the singular only for 1", () => {
  expect(plural(1, "namespace")).toBe("1 namespace")
  expect(plural(0, "namespace")).toBe("0 namespaces")
  expect(plural(2, "workload")).toBe("2 workloads")
  expect(plural(11, "Argo CD application")).toBe("11 Argo CD applications")
})

it("separates digits from 4 digits up", () => {
  expect(plural(5000, "value")).toBe("5,000 values")
})
