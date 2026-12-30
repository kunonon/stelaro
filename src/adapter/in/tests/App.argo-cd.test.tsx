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
  openCluster,
  openPod,
} from "@/adapter/in/tests/fake-cluster-api"

// The terminal (xterm.js) and Monaco do not work in jsdom, so they are replaced with the parts in
// fake-ui.tsx.
vi.mock("@/adapter/in/ui/terminal", () => import("@/adapter/in/tests/fake-ui"))
vi.mock(
  "@/adapter/in/ui/code-editor",
  () => import("@/adapter/in/tests/fake-ui"),
)

afterEach(() => {
  cleanup()
  // Do not carry replacements such as matchMedia over to later tests.
  vi.unstubAllGlobals()
})

it("on a cluster with Argo CD, an Argo CD category appears on the left with the Application list and overview", async () => {
  const { api } = fakeApi()
  // A connection that has read kind discovery. Returns the fixed kinds plus three Argo CD kinds.
  const discovered: string[] = []
  const baseKinds = api.listKinds
  api.listKinds = async (connectionId) => {
    discovered.push(connectionId)
    const found = await baseKinds(connectionId)
    return {
      ...found,
      kinds: [
        ...found.kinds,
        ...[
          ["applications", "Application"],
          ["applicationsets", "ApplicationSet"],
          ["appprojects", "AppProject"],
        ].map(([plural, kind]) => ({
          group: "argoproj.io",
          version: "v1alpha1",
          plural,
          kind,
          namespaced: true,
          shortNames: [],
        })),
      ],
    }
  }
  // Records the kinds whose lists were read, down to the version.
  const versions: string[] = []
  const baseList = api.listResources
  api.listResources = async (connectionId, kind, ...selectors) => {
    versions.push(`${kind.group}/${kind.version}/${kind.plural}`)
    return baseList(connectionId, kind, ...selectors)
  }
  // The kinds whose details were read are also recorded down to the version. If the version drops,
  // a real cluster returns 404.
  const fetched: string[] = []
  const baseGet = api.getResource
  api.getResource = async (connectionId, target) => {
    fetched.push(
      `${target.kind.group}/${target.kind.version}/${target.kind.plural}`,
    )
    return target.kind.kind === "Application"
      ? {
          apiVersion: "argoproj.io/v1alpha1",
          kind: "Application",
          metadata: {
            name: target.name,
            namespace: target.namespace,
            uid: "a1",
            resourceVersion: "7",
          },
          spec: {
            project: "default",
            source: {
              repoURL: "https://github.com/argoproj/argocd-example-apps.git",
              path: "guestbook",
              targetRevision: "HEAD",
            },
            destination: {
              server: "https://kubernetes.default.svc",
              namespace: "guestbook",
            },
          },
          status: {
            sync: { status: "Synced", revision: "abc123" },
            health: { status: "Healthy" },
            resources: [
              {
                version: "v1",
                kind: "Service",
                namespace: "guestbook",
                name: "guestbook-ui",
                status: "Synced",
              },
            ],
            // Application conditions have no status or reason, and the same type can appear more
            // than once.
            conditions: [
              { type: "SharedResourceWarning", message: "shared with app-a" },
              { type: "SharedResourceWarning", message: "shared with app-b" },
            ],
          },
        }
      : baseGet(connectionId, target)
  }
  await openCluster(api)

  const kinds = screen.getByRole("navigation", { name: "Resource kinds" })
  await within(kinds).findByRole("heading", { name: "Argo CD" })
  expect(discovered).toEqual(["c1"])
  for (const label of ["Applications", "ApplicationSets", "AppProjects"]) {
    expect(within(kinds).getByRole("button", { name: label })).toBeTruthy()
  }

  // Reads the list with the CRD version (v1alpha1).
  fireEvent.click(within(kinds).getByRole("button", { name: "Applications" }))
  await screen.findByRole("cell", { name: "applications-1" })
  // kind= in the search box also becomes Application.
  const box = screen.getByRole<HTMLInputElement>("combobox", {
    name: "Search resources",
  })
  expect(box.value).toBe("kind=Application ")
  fireEvent.click(screen.getByRole("cell", { name: "applications-1" }))
  expect(versions).toContain("argoproj.io/v1alpha1/applications")

  // The overview shows the Argo CD fields and the table of managed resources.
  const pane = await screen.findByRole("dialog")
  await within(pane).findByRole("heading", { name: "Argo CD" })
  expect(pane.textContent).toContain(
    "https://kubernetes.default.svc (namespace guestbook)",
  )
  expect(fetched).toContain("argoproj.io/v1alpha1/applications")
  // Headings and values are read as adjacent dt and dd.
  const field = (label: string) =>
    within(pane).getByText(label, { selector: "dt" }).nextElementSibling
      ?.textContent
  expect(field("Compared revision")).toBe("abc123")
  expect(field("Automated sync")).toBe("Off")
  const managed = within(pane)
    .getByRole("heading", { name: "Managed resources" })
    .closest("section")
  if (!managed) throw new Error("no Managed resources")
  expect(
    within(managed).getByRole("cell", { name: "guestbook-ui" }),
  ).toBeTruthy()
  // There is a warning condition, so it is open from the start with a count. Status and Reason
  // columns that no condition has are not shown.
  expect(within(pane).getByText("2 of 2 conditions not normal")).toBeTruthy()
  const conditions = within(pane)
    .getByRole("heading", { name: "Conditions" })
    .closest("section")
  if (!conditions) throw new Error("no Conditions")
  expect(
    within(conditions)
      .getAllByRole("columnheader")
      .map((header) => header.textContent),
  ).toEqual(["Type", "Message"])
  expect(
    within(conditions).getByRole("cell", { name: "shared with app-a" }),
  ).toBeTruthy()
  expect(
    within(conditions).getByRole("cell", { name: "shared with app-b" }),
  ).toBeTruthy()
  // Long text and URLs wrap within the width of the detail pane. jsdom does not compute layout, so
  // check the added classes.
  const message = within(conditions).getByRole("cell", {
    name: "shared with app-b",
  })
  expect(message.className).toContain("whitespace-normal")
  expect(message.className).not.toContain("whitespace-nowrap")
})

it("the Containers table in the overview omits State, Restarts and Last exit columns that have no values", async () => {
  const { api } = fakeApi()
  const baseGet = api.getResource
  let status: object = {}
  api.getResource = async (connectionId, target) => {
    const object = (await baseGet(connectionId, target)) as object
    return target.kind.kind === "Pod" ? { ...object, status } : object
  }
  await openCluster(api)
  const headers = async () => {
    const section = (
      await screen.findByRole("heading", { name: "Containers" })
    ).closest("section") as HTMLElement
    return within(section)
      .getAllByRole("columnheader")
      .map((header) => header.textContent)
  }

  // Containers in a Deployment template have no state or restart count.
  fireEvent.click(screen.getByRole("button", { name: "Deployments" }))
  fireEvent.click(await screen.findByRole("cell", { name: "deployments-1" }))
  expect(await headers()).toEqual(["Name", "Image"])
  fireEvent.click(screen.getByRole("button", { name: "Close" }))

  // A Pod that kept crashing shows the last state in addition to state and restart count.
  status = {
    phase: "Running",
    containerStatuses: [
      {
        name: "app",
        restartCount: 2,
        state: { waiting: { reason: "CrashLoopBackOff" } },
        lastState: { terminated: { reason: "OOMKilled", exitCode: 137 } },
      },
    ],
  }
  fireEvent.click(screen.getByRole("button", { name: "Pods" }))
  fireEvent.click(await screen.findByRole("cell", { name: "pods-1" }))
  expect(await headers()).toEqual([
    "Name",
    "Image",
    "State",
    "Restarts",
    "Last exit",
  ])
  expect(
    screen.getByRole("cell", { name: "terminated (OOMKilled), exit code 137" }),
  ).toBeTruthy()
})

it("overview field keys do not collide even for resources with both spec.type and type", async () => {
  const { api } = fakeApi()
  const baseGet = api.getResource
  api.getResource = async (connectionId, target) => {
    const pod = (await baseGet(connectionId, target)) as { spec: object }
    return { ...pod, type: "Custom", spec: { ...pod.spec, type: "ClusterIP" } }
  }
  const error = vi.spyOn(console, "error").mockImplementation(() => {})
  try {
    await openCluster(api)
    await openPod()
    // The Conditions table header also has Type, so count only the field names.
    expect(screen.getAllByText("Type", { selector: "dt" })).toHaveLength(2)
    expect(error).not.toHaveBeenCalled()
  } finally {
    error.mockRestore()
  }
})

it("on a cluster without Argo CD, no Argo CD category is shown and all-kinds search does not read it", async () => {
  const { api, listed } = fakeApi()
  let discovered = 0
  const baseKinds = api.listKinds
  api.listKinds = async (connectionId) => {
    discovered += 1
    return baseKinds(connectionId)
  }
  await openCluster(api)
  await waitFor(() => expect(discovered).toBe(1))

  const kinds = screen.getByRole("navigation", { name: "Resource kinds" })
  expect(within(kinds).queryByRole("heading", { name: "Argo CD" })).toBeNull()
  expect(
    within(kinds).queryByRole("button", { name: "Applications" }),
  ).toBeNull()

  fireEvent.change(screen.getByRole("combobox", { name: "Search resources" }), {
    target: { value: "web" },
  })
  await waitFor(() => expect(listed).toContain("c1:secrets"))
  expect(listed).not.toContain("c1:applications")
})

it("unreadable Argo CD and other groups both show at the end of the left list; groups not listed or searched do not", async () => {
  const { api } = fakeApi()
  const baseKinds = api.listKinds
  api.listKinds = async (connectionId) => ({
    ...(await baseKinds(connectionId)),
    failed: [
      { groupVersion: "argoproj.io/v1alpha1", reason: "forbidden" },
      { groupVersion: "example.com/v1", reason: "service unavailable" },
      { groupVersion: "metrics.k8s.io/v1beta1", reason: "service unavailable" },
    ],
  })
  await openCluster(api)

  const kinds = screen.getByRole("navigation", { name: "Resource kinds" })
  const alert = await within(kinds).findByRole("alert")
  expect(alert.textContent).toContain("Could not check for Argo CD: forbidden")
  // The Argo CD group also gets an entry for tracing the reason, like other groups.
  expect(
    within(alert).getByRole("button", { name: "Why? argoproj.io/v1alpha1" }),
  ).toBeTruthy()
  expect(alert.textContent).toContain("These API groups could not be read:")
  expect(alert.textContent).toContain("example.com/v1 (service unavailable)")
  expect(
    within(alert).getByRole("button", { name: "Why? example.com/v1" }),
  ).toBeTruthy()
  expect(alert.textContent).not.toContain("metrics.k8s.io")
  expect(within(alert).getByRole("button", { name: "Retry" })).toBeTruthy()
})

// Selects a Pod row and proceeds until the overview of the detail pane appears.
