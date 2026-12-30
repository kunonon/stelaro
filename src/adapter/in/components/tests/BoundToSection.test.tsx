import { cleanup, render, screen } from "@testing-library/react"
import { afterEach, expect, it, vi } from "vitest"
import { BoundToSection } from "@/adapter/in/components/overview/BoundToSection"
import type { BoundToValue } from "@/adapter/in/hooks/useRbac"
import { bindingOf } from "@/domain/rbac"

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

const NONE = "No bindings in the range that was read refer to this role."
const binding = bindingOf({
  kind: "RoleBinding",
  metadata: { name: "read", namespace: "ns" },
  roleRef: { kind: "ClusterRole", name: "reader" },
  // The same subject, only written differently.
  subjects: [
    { kind: "ServiceAccount", name: "app" },
    { kind: "User", name: "system:serviceaccount:ns:app" },
  ],
})

const show = (
  found: Partial<NonNullable<BoundToValue["found"]>>,
  gaps: string[] = [],
) =>
  render(
    <BoundToSection
      found={{ bindings: [], aggregated: [], partial: false, ...found }}
      gaps={gaps}
      loading={false}
      readAt={1}
      openRelated={() => null}
      openPermissions={() => null}
    />,
  )

it("does not say no Binding refers to it when the Bindings could not be read and none were found", () => {
  show({ partial: true }, ["Could not read RoleBindings: forbidden"])
  screen.getByText("Could not read bindings")
  screen.getByText(/it is not known whether this role is used/)
  screen.getByText("Could not read RoleBindings: forbidden")
  expect(screen.queryByText(NONE)).toBeNull()
})

it("says it is not in the range read when all Bindings were read and there are none", () => {
  show({})
  screen.getByText(NONE)
  expect(screen.queryByText(/ncomplete|Could not read/)).toBeNull()
})

it("marks the heading as incomplete when only the aggregation targets could not be read", () => {
  show({}, ["Could not read ClusterRoles: forbidden"])
  screen.getByText("incomplete")
  screen.getByText(NONE)
})

it("shows what was read with an incomplete mark when only some Bindings could be read, with no duplicate keys for repeated subjects", () => {
  const error = vi.spyOn(console, "error").mockImplementation(() => {})
  show({ bindings: [binding], partial: true }, ["Could not read some"])
  screen.getByText("1, incomplete")
  expect(screen.getAllByText("ServiceAccount ns/app")).toHaveLength(2)
  expect(error).not.toHaveBeenCalled()
})

it.each([
  [["admin"], "that ClusterRole"],
  [["admin", "edit"], "those ClusterRoles"],
])("aggregation targets %j give the sentence %s", (aggregated, words) => {
  const { container } = show({ aggregated })
  expect(container.textContent).toContain(
    `Subjects bound to ${words} also get these rules.`,
  )
})
