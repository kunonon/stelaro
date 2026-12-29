import { cleanup, render, screen } from "@testing-library/react"
import { afterEach, expect, it } from "vitest"
import { DeploymentsView } from "@/adapter/in/components/list-views/DeploymentsView"
import { useDeploymentsView } from "@/adapter/in/hooks/useDeploymentsView"
import type { ListViewContext } from "@/adapter/in/hooks/useListViews"
import { APPLICATION_KIND, type ResourceTable } from "@/domain/resource"
import type { ClusterApi } from "@/port/cluster-api"

afterEach(cleanup)

// There is one Application without history
const applications: ResourceTable = {
  columns: ["Name"],
  rows: [
    {
      key: "new",
      name: "new",
      namespace: "argocd",
      cells: ["new"],
      object: { metadata: { name: "new", namespace: "argocd" } },
    },
  ],
  truncated: false,
}

const api = {
  readObjects: async () => ({ kind: "read", readAt: 1, table: applications }),
} as unknown as ClusterApi

const context = (filter: ListViewContext["filter"]): ListViewContext => ({
  api,
  connectionId: "c1",
  kind: APPLICATION_KIND,
  kinds: [],
  kindList: { unread: false, error: "", failed: [] },
  table: null,
  namespace: null,
  scope: [],
  filter,
  live: true,
  reconnects: 0,
  isShown: () => true,
  openDetail: () => {},
  brief: (reason) => reason,
})

function View({ context }: { context: ListViewContext }) {
  const view = useDeploymentsView(context)
  return view && <DeploymentsView {...view} />
}

it("the 0-item text distinguishes being excluded by search from having no history", async () => {
  render(<View context={context((table) => table)} />)
  expect(await screen.findByText("No deployment history")).toBeTruthy()
  cleanup()
  render(<View context={context((table) => ({ ...table, rows: [] }))} />)
  expect(
    await screen.findByText("No deployments match the search"),
  ).toBeTruthy()
})
