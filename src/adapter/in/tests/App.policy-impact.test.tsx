import {
  cleanup,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react"
import { afterEach, expect, it, vi } from "vitest"
import {
  fakeApi,
  manifestText,
  openCluster,
} from "@/adapter/in/tests/fake-cluster-api"
import { data, mapPod } from "@/domain/tests/cluster-map-data"

vi.mock("@/adapter/in/ui/terminal", () => import("@/adapter/in/tests/fake-ui"))
vi.mock(
  "@/adapter/in/ui/code-editor",
  () => import("@/adapter/in/tests/fake-ui"),
)
vi.mock(
  "@/adapter/in/ui/diff-viewer",
  () => import("@/adapter/in/tests/fake-ui"),
)
afterEach(cleanup)

const NAME = "kubernetes.io/metadata.name"
const SPEC = {
  podSelector: { matchLabels: { app: "api" } },
  policyTypes: ["Ingress"],
  ingress: [{ from: [{ podSelector: { matchLabels: { app: "web" } } }] }],
}
const mapWith = (name: string) =>
  data({
    namespaces: ["default", "kube-system"].map((own) => ({
      kind: "Namespace",
      metadata: { name: own, uid: own, labels: { [NAME]: own } },
    })),
    pods: ["default", "kube-system"].flatMap((own) =>
      ["api", "web", "db"].map((app) =>
        mapPod(own, app, {
          labels: { app },
          ports: [{ name: "http", port: 8080, protocol: "TCP" }],
        }),
      ),
    ),
    networkPolicies: [
      {
        kind: "NetworkPolicy",
        metadata: { name, namespace: "kube-system", uid: "uid-of-body" },
        spec: SPEC,
      },
    ],
  })

function setup() {
  const fake = fakeApi()
  const clusterMap = vi.fn(async () => mapWith("networkpolicies-1"))
  fake.api.clusterMap = clusterMap
  const base = fake.api.getResource
  fake.api.getResource = async (connectionId, target) => ({
    ...((await base(connectionId, target)) as object),
    ...(target.kind.kind === "NetworkPolicy" ? { spec: SPEC } : {}),
  })
  return { ...fake, clusterMap }
}
const edit = (from: string, to: string) =>
  fireEvent.change(screen.getByRole("textbox", { name: "Manifest" }), {
    target: { value: manifestText().replace(from, to) },
  })
const preview = async () => {
  fireEvent.click(screen.getByRole("button", { name: "More" }))
  fireEvent.click(
    await screen.findByRole("menuitem", { name: /^Preview reachability/ }),
  )
}

it("from the NetworkPolicy YAML ⋯, previews how traffic changes on save; the map is not read until pressed", async () => {
  const { api, clusterMap } = setup()
  await openCluster(api)
  fireEvent.click(screen.getByRole("button", { name: "NetworkPolicies" }))
  fireEvent.click(
    await screen.findByRole("cell", { name: "networkpolicies-1" }),
  )
  fireEvent.click(await screen.findByRole("tab", { name: "YAML" }))
  await screen.findByRole("textbox", { name: "Manifest" })
  edit("app: web", "app: db")
  expect(screen.queryByRole("button", { name: /^If you save/ })).toBeNull()
  expect(clusterMap).not.toHaveBeenCalled()

  await preview()
  await screen.findByText("Warning: Newly blocked (1 workload pair)")
  expect(clusterMap).toHaveBeenCalledTimes(1)
  const effects = screen.getByRole("region", { name: "If you save" })
  expect(effects.textContent).toContain("Selects 1 pod now, 1 after saving")
  expect(effects.textContent).toContain(
    "kube-system/web to kube-system/api: all ports",
  )
  expect(effects.textContent).toContain(
    "kube-system/db to kube-system/api: all ports",
  )

  // Editing recomputes only, and reverting says there are no changes.
  edit("app: db", "app: gone")
  await screen.findByText("Warning: Newly blocked (1 workload pair)")
  await waitFor(() => expect(screen.queryByText(/^Newly allowed/)).toBeNull())
  fireEvent.click(screen.getByRole("button", { name: "Revert" }))
  expect(
    screen.getByRole("button", { name: "If you save: no changes" }),
  ).toBeTruthy()
  expect(clusterMap).toHaveBeenCalledTimes(1)
})

it("after a successful save, closes the preview of values read before saving", async () => {
  const { api, applied } = setup()
  await openCluster(api)
  fireEvent.click(screen.getByRole("button", { name: "NetworkPolicies" }))
  fireEvent.click(
    await screen.findByRole("cell", { name: "networkpolicies-1" }),
  )
  fireEvent.click(await screen.findByRole("tab", { name: "YAML" }))
  await screen.findByRole("textbox", { name: "Manifest" })
  edit("app: web", "app: db")
  await preview()
  await screen.findByText("Warning: Newly blocked (1 workload pair)")
  fireEvent.click(screen.getByRole("button", { name: "Review and save" }))
  fireEvent.click(await screen.findByRole("button", { name: "Save" }))
  await waitFor(() => expect(applied).toHaveLength(1))
  await waitFor(() =>
    expect(screen.queryByText(/^Warning: Newly blocked/)).toBeNull(),
  )
  // Further edits are not shown until re-read.
  edit("app: db", "app: gone")
  expect(screen.queryByText(/Newly blocked/)).toBeNull()
})

it("in New NetworkPolicy, a body with only a name is also shown to block all ingress before creation", async () => {
  const { api, applied } = setup()
  await openCluster(api)
  fireEvent.click(screen.getByRole("button", { name: "NetworkPolicies" }))
  await screen.findByRole("cell", { name: "networkpolicies-1" })
  fireEvent.click(screen.getByRole("button", { name: "New" }))
  await screen.findByRole("dialog")
  edit('name: ""', "name: all")
  await preview()
  expect(
    await screen.findByText(
      "Warning: No policy restricts inbound traffic of 3 pods now. After creating, no other pod that was read can reach them.",
    ),
  ).toBeTruthy()
  expect(screen.getByRole("button", { name: /^If you create: / })).toBeTruthy()
  expect(applied).toEqual([])
})

it("opens the draft made from a Blocked peer on the map in the add pane; it is created when Create is pressed", async () => {
  const { api, applied } = setup()
  await openCluster(api)
  fireEvent.click(screen.getByRole("button", { name: "Cluster Map" }))
  const group = await screen.findByRole("group", {
    name: "Namespace kube-system",
  })
  fireEvent.click(within(group).getByRole("button", { name: /^Pod api/ }))
  const panel = screen.getByRole("complementary", { name: "Selection" })
  const press = (name: string) =>
    fireEvent.click(within(panel).getByRole("button", { name }))
  press("Show blocked (inbound)")
  press("Why: kube-system/db (inbound)")
  press("Draft a policy: kube-system/db (inbound)")
  press("Open ingress draft: kube-system/db (inbound)")

  const pane = await screen.findByRole("dialog")
  expect(pane.textContent).toContain("New NetworkPolicy")
  expect(pane.textContent).toContain(
    "This policy allows TCP 8080 from kube-system/db to kube-system/api on the ingress side, in namespace kube-system.",
  )
  expect(manifestText()).toContain("name: allow-db-to-api-8080-ingress")
  expect(applied).toEqual([])
  fireEvent.click(screen.getByRole("button", { name: "Create" }))
  await waitFor(() =>
    expect(applied).toMatchObject([
      {
        mode: "create",
        manifest: { spec: { policyTypes: ["Ingress"] } },
      },
    ]),
  )
})
