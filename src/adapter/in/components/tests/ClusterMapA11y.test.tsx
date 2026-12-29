import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react"
import { afterEach, expect, it } from "vitest"
import { StatefulClusterMap as ClusterMap } from "@/adapter/in/components/tests/StatefulClusterMap"
import type { ClusterMapData, MapObject, MapPod } from "@/domain/cluster-map"
import { mapPod } from "@/domain/tests/cluster-map-data"

afterEach(cleanup)

const object = (
  kind: string,
  namespace: string,
  name: string,
  extra: { spec?: unknown; status?: unknown } = {},
): MapObject => ({
  kind,
  metadata: { name, namespace, uid: `${kind}/${namespace}/${name}` },
  spec: extra.spec,
  status: extra.status,
})

const pod = (name: string, owner: string): MapPod =>
  mapPod("shop", name, {
    labels: { app: owner },
    owner: {
      kind: "Deployment",
      name: owner,
      uid: `Deployment/shop/${owner}`,
      controller: true,
    },
    node: null,
  })

const deployment = (name: string) =>
  object("Deployment", "shop", name, {
    spec: { replicas: 1 },
    status: { readyReplicas: 1 },
  })

// web is managed by the Application and batch is not. Only batch is selected by deny-all.
const DATA: ClusterMapData = {
  namespaces: [],
  pods: [pod("web-1", "web"), pod("batch-1", "batch")],
  workloads: [deployment("web"), deployment("batch")],
  services: [],
  ingresses: [],
  networkPolicies: [
    object("NetworkPolicy", "shop", "deny-batch", {
      spec: {
        podSelector: { matchLabels: { app: "batch" } },
        policyTypes: ["Ingress"],
      },
    }),
  ],
  failed: [],
  truncated: [],
  otherPolicyApis: [],
  argoCd: {
    applications: [
      object("Application", "argocd", "shop-web", {
        spec: {
          destination: {
            server: "https://kubernetes.default.svc",
            namespace: "shop",
          },
        },
        status: {
          sync: { status: "Synced" },
          health: { status: "Healthy" },
          resources: [
            {
              group: "apps",
              kind: "Deployment",
              namespace: "shop",
              name: "web",
            },
          ],
        },
      }),
    ],
    applicationSets: [],
    appProjects: [],
  },
}

it("exposes the health in the card heading and the policy names and isolation details as text that is read out", () => {
  render(
    <ClusterMap
      data={DATA}
      loading={false}
      progress={null}
      reading={false}
      error=""
      onRefresh={() => {}}
      onOpen={() => {}}
      onShowNamespace={() => {}}
    />,
  )
  fireEvent.click(screen.getByRole("button", { name: "By application" }))

  // The health is present as sr-only text, not as the aria-hidden dot.
  const app = screen.getByRole("group", { name: "Application shop-web" })
  expect(within(app).getByText("Health: Healthy")).toBeTruthy()
  expect(
    within(app).getByTitle("Health: Healthy").closest("[aria-hidden]"),
  ).toBeNull()

  const shop = screen.getByRole("group", { name: "Namespace shop" })
  expect(
    within(shop).getByRole("button", {
      name: "Show NetworkPolicies in shop: deny-batch",
    }),
  ).toBeTruthy()
  expect(within(shop).getByText(/Ingress: shop\/deny-batch/)).toBeTruthy()
})
