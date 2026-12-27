import { cleanup, render, screen, within } from "@testing-library/react"
import { afterEach, expect, it } from "vitest"
import { IpOwnerTool } from "@/adapter/in/components/tools/IpOwnerTool"
import type { IpSearch } from "@/adapter/in/hooks/useIpOwner"
import type { IpOwner } from "@/domain/ip-owner"
import { POD_KIND } from "@/domain/resource"

afterEach(cleanup)

const owner = (name: string, finished = false): IpOwner => ({
  kind: POD_KIND,
  namespace: "shop",
  name,
  matched: ["Pod IP"],
  finished,
})

const show = (found: Partial<IpSearch>) =>
  render(
    <IpOwnerTool
      found={{
        owners: [],
        finished: [],
        checked: [],
        partly: [],
        unchecked: [],
        ...found,
      }}
      error=""
      loading={false}
      openRelated={() => null}
      onRefresh={() => {}}
    />,
  )

it("when only some namespaces could be read, says only that it is not in that range", () => {
  show({
    checked: [
      { kind: "Pod", only: ["shop"] },
      { kind: "Service", only: ["shop"] },
      { kind: "Node", only: [] },
    ],
  })
  screen.getByText(
    "No Pod or Service in namespace shop has this IP now. No Node has this IP now.",
  )
})

it("claims absence only for the kinds checked, adding the unread kinds and range", () => {
  show({
    checked: ["Pod", "Service", "Node"].map((kind) => ({ kind, only: [] })),
    partly: ["Only the first 5,000 Pods were checked."],
  })
  screen.getByText("No Pod, Service or Node has this IP now.")
  screen.getByText("Only the first 5,000 Pods were checked.")
  cleanup()

  show({
    checked: [{ kind: "Service", only: [] }],
    unchecked: [{ what: "Nodes", reason: "forbidden" }],
  })
  screen.getByText("No Service has this IP now.")
  screen.getByText("Could not check Nodes: forbidden")
  cleanup()

  show({
    unchecked: ["Pods", "Services", "Nodes"].map((what) => ({
      what,
      reason: "forbidden",
    })),
  })
  expect(screen.queryByText(/has this IP now/)).toBeNull()
  expect(screen.getAllByText(/^Could not check/)).toHaveLength(3)
})

it("shows finished Pods in a section separate from the current owner", () => {
  show({ owners: [owner("web")], finished: [owner("job", true)] })
  const owners = within(screen.getByRole("region", { name: "Owners" }))
  const finished = within(screen.getByRole("region", { name: "Finished Pods" }))
  owners.getByText("web")
  expect(owners.queryByText("job")).toBeNull()
  finished.getByText("job")
  expect(screen.queryByText(/has this IP now/)).toBeNull()
})
