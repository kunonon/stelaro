import { cleanup, render, screen } from "@testing-library/react"
import { afterEach, expect, it, vi } from "vitest"
import { HelmComparisonView } from "@/adapter/in/components/tools/HelmComparisonView"
import type { HelmComparison } from "@/domain/helm-release"

vi.mock(
  "@/adapter/in/ui/diff-viewer",
  () => import("@/adapter/in/tests/fake-ui"),
)

afterEach(cleanup)

const show = (value: Partial<HelmComparison>) =>
  render(
    <HelmComparisonView
      value={{
        values: [null, null],
        changes: [],
        unchanged: 2,
        unparsed: [0, 0],
        ...value,
      }}
      problem=""
      error=""
      loading={false}
      revealed={false}
      revealing={false}
      onReveal={() => {}}
      onHide={() => {}}
      beforeLabel="Revision 1"
      afterLabel="Revision 2"
      colorScheme="dark"
    />,
  )

it("treats a null field of a resource the same as a missing field and counts it as unchanged", () => {
  show({
    changes: [
      {
        resource: {
          apiVersion: "v1",
          kind: "Service",
          namespace: null,
          name: "web",
          hook: null,
        },
        before: { metadata: { annotations: null } },
        after: { metadata: {} },
      },
    ],
  })
  expect(screen.getByRole("status").textContent).toBe(
    "0 values changed, 0 resources changed, 0 resources added, 0 resources removed, 3 unchanged",
  )
  expect(screen.queryByText(/only in version labels/)).toBeNull()
})

it("distinguishes null in values from a missing item, because it means removing the default", () => {
  show({ values: [{ a: "<hidden>", b: null }, { a: "<hidden>" }] })
  expect(screen.getByRole("status").textContent).toMatch(/^1 value changed/)
  expect(screen.queryByText("The values are the same.")).toBeNull()
})
