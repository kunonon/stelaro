import { cleanup, render, screen } from "@testing-library/react"
import { afterEach, expect, it, vi } from "vitest"
import { localTime } from "@/adapter/in/components/date-time"
import { ApplicationPanel } from "@/adapter/in/components/MapPanel"
import { IN_CLUSTER_SERVER } from "@/domain/argo-cd"
import { buildClusterMap, type MapObject } from "@/domain/cluster-map"

afterEach(cleanup)

const object = (
  kind: string,
  name: string,
  extra: { spec?: unknown; status?: unknown; appSet?: string } = {},
): MapObject => ({
  kind,
  metadata: {
    name,
    namespace: "argocd",
    uid: `${kind}/${name}`,
    ownerReferences: extra.appSet
      ? [{ kind: "ApplicationSet", name: extra.appSet, uid: "set" }]
      : undefined,
  },
  spec: extra.spec,
  status: extra.status,
})

it("shows the ref source, local time, and ApplicationSet failure in the Application panel", () => {
  const model = buildClusterMap({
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
        object("Application", "app", {
          appSet: "set",
          spec: {
            destination: { server: IN_CLUSTER_SERVER },
            sources: [
              { repoURL: "https://charts.example", chart: "redis" },
              { repoURL: "https://values.example", ref: "values" },
            ],
          },
          status: {
            sync: { revisions: ["1.0.0", "b".repeat(40)] },
            operationState: {
              phase: "Succeeded",
              finishedAt: "2026-12-06T10:00:00Z",
            },
          },
        }),
      ],
      applicationSets: [
        object("ApplicationSet", "set", {
          status: {
            conditions: [
              { type: "ErrorOccurred", status: "True", message: "bad" },
              { type: "ResourcesUpToDate", status: "True", message: "ok" },
            ],
          },
        }),
      ],
      appProjects: [],
    },
  })
  const application = model.argoCd?.applications[0]
  if (!application) throw new Error("application is missing")
  render(
    <ApplicationPanel
      model={model}
      application={application}
      onSelect={vi.fn()}
      onOpen={vi.fn()}
      onClose={vi.fn()}
    />,
  )

  expect(screen.getByText("Ref values")).toBeTruthy()
  // With multiple sources, the synced revisions are not joined on the Sync line but shown per
  // source.
  expect(screen.getByText("Sync: Unknown")).toBeTruthy()
  expect(screen.getByText("Compared revision: 1.0.0")).toBeTruthy()
  expect(screen.getByText(`Compared revision: ${"b".repeat(7)}`)).toBeTruthy()
  expect(
    screen.getByText(
      `Last operation: Succeeded at ${localTime("2026-12-06T10:00:00Z")}`,
    ),
  ).toBeTruthy()
  // Show only conditions that express failure in a color different from those that express health.
  expect(
    screen
      .getByText("ErrorOccurred: bad")
      .classList.contains("text-destructive"),
  ).toBe(true)
  expect(
    screen
      .getByText("ResourcesUpToDate: ok")
      .classList.contains("text-destructive"),
  ).toBe(false)
})

it("shows Unknown in Destination when the Application destination is empty", () => {
  const model = buildClusterMap({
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
        object("Application", "app", { spec: { destination: {} } }),
      ],
      applicationSets: [],
      appProjects: [],
    },
  })
  const application = model.argoCd?.applications[0]
  if (!application) throw new Error("application is missing")
  render(
    <ApplicationPanel
      model={model}
      application={application}
      onSelect={vi.fn()}
      onOpen={vi.fn()}
      onClose={vi.fn()}
    />,
  )

  expect(screen.getByText("Unknown")).toBeTruthy()
})

it("words a failed sync revision so that it is clear it was not applied, shows no repository credentials, and notifies when something else is selected", () => {
  const model = buildClusterMap({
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
        object("Application", "app", {
          spec: {
            destination: {},
            source: { repoURL: "https://token@git.example/r.git" },
          },
          status: {
            operationState: {
              phase: "Failed",
              syncResult: { revision: "1.2.3" },
            },
          },
        }),
      ],
      applicationSets: [],
      appProjects: [],
    },
  })
  const application = model.argoCd?.applications[0]
  if (!application) throw new Error("application is missing")
  const onLeave = vi.fn()
  const { container, unmount } = render(
    <ApplicationPanel
      model={model}
      application={application}
      onSelect={vi.fn()}
      onOpen={vi.fn()}
      onClose={vi.fn()}
      onLeave={onLeave}
    />,
  )

  expect(screen.getByText("Attempted revision: 1.2.3 (Failed)")).toBeTruthy()
  expect(container.textContent).toContain("https://git.example/r.git")
  expect(container.textContent).not.toContain("token")
  unmount()
  expect(onLeave).toHaveBeenCalledTimes(1)
})

it("adds the source name to synced revisions with multiple sources, and shows no commit link on rows whose source differs from the compared one", () => {
  const sha = (letter: string) => letter.repeat(40)
  const old = { repoURL: "https://github.com/example/old.git", path: "a" }
  const web = { repoURL: "https://github.com/example/web.git", path: "b" }
  const model = buildClusterMap({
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
        object("Application", "app", {
          spec: {
            destination: {},
            sources: [
              { repoURL: "https://github.com/example/new.git", path: "a" },
              web,
            ],
          },
          status: {
            sync: {
              revisions: [sha("a"), sha("b")],
              comparedTo: { sources: [old, web] },
            },
            operationState: {
              phase: "Succeeded",
              operation: { sync: { dryRun: true } },
              syncResult: {
                revisions: [sha("c"), sha("d")],
                sources: [old, web],
              },
            },
          },
        }),
      ],
      applicationSets: [],
      appProjects: [],
    },
  })
  const application = model.argoCd?.applications[0]
  if (!application) throw new Error("application is missing")
  const { container } = render(
    <ApplicationPanel
      model={model}
      application={application}
      onSelect={vi.fn()}
      onOpen={vi.fn()}
      onClose={vi.fn()}
      onOpenUrl={vi.fn()}
      onCopy={vi.fn()}
      onOpenArgoCd={vi.fn()}
      readingArgoCd
    />,
  )

  expect(container.textContent).toContain(
    "Attempted revision: ccccccc (old) (Succeeded, dry run)",
  )
  expect(container.textContent).toContain(
    "Attempted revision: ddddddd (web) (Succeeded, dry run)",
  )
  const named = (name: string) => screen.queryByRole("button", { name })
  expect(named("Open commit bbbbbbb")).toBeTruthy()
  expect(named("Open commit aaaaaaa")).toBeNull()
  expect(named("Copy revision aaaaaaa")).toBeTruthy()
  // While the Argo CD URL is being read, show why it cannot be pressed.
  expect(named("Open in Argo CD")?.getAttribute("aria-disabled")).toBe("true")
  expect(screen.getByText("Reading argocd-cm…")).toBeTruthy()
})
