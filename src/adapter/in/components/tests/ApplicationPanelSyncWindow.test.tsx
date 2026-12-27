import { cleanup, render, screen } from "@testing-library/react"
import { afterEach, expect, it } from "vitest"
import { ApplicationPanel } from "@/adapter/in/components/MapPanel"
import {
  buildClusterMap,
  type ClusterMapData,
  type MapObject,
} from "@/domain/cluster-map"

afterEach(cleanup)

const object = (
  kind: string,
  name: string,
  spec: unknown,
  status?: unknown,
): MapObject => ({
  kind,
  metadata: { name, namespace: "argocd", uid: `${kind}/${name}` },
  spec,
  status,
})

function renderPanel(syncWindows: unknown[]) {
  const data: ClusterMapData = {
    namespaces: [],
    pods: [],
    workloads: [],
    services: [],
    ingresses: [],
    networkPolicies: [],
    failed: [],
    truncated: [],
    otherPolicyApis: [],
    argoCd: {
      applications: [
        object(
          "Application",
          "shop",
          {
            project: "platform",
            destination: { server: "https://kubernetes.default.svc" },
          },
          { resources: [] },
        ),
      ],
      applicationSets: [],
      appProjects: [object("AppProject", "platform", { syncWindows })],
    },
  }
  const model = buildClusterMap(data)
  const application = model.argoCd?.applications[0]
  if (!application) throw new Error("the Application is not in the model")
  render(
    <ApplicationPanel
      model={model}
      application={application}
      onSelect={() => {}}
      onOpen={() => {}}
      onClose={() => {}}
    />,
  )
}

it("shows the time zone and targets of the sync windows in the Application panel", () => {
  renderPanel([
    {
      kind: "allow",
      schedule: "0 22 * * *",
      duration: "1h",
      timeZone: "Asia/Tokyo",
      applications: ["shop-*"],
      namespaces: ["shop"],
      clusters: [],
    },
  ])
  expect(
    screen.getByText(
      "Time zone: Asia/Tokyo. Applies to Applications shop-*; Namespaces shop",
    ),
  ).toBeTruthy()
})

it("shows only UTC for a sync window with no timeZone or targets", () => {
  renderPanel([{ kind: "deny", schedule: "0 22 * * *", duration: "1h" }])
  expect(screen.getByText("Time zone: UTC")).toBeTruthy()
  expect(screen.queryByText(/Applies to/)).toBeNull()
})
