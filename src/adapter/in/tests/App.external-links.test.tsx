import {
  act,
  cleanup,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react"
import { afterEach, expect, it, vi } from "vitest"
import {
  chooseAction,
  fakeApi,
  fakeSettings,
  MAP,
  openCluster,
  openPod,
} from "@/adapter/in/tests/fake-cluster-api"
import { fakeDesktopApi } from "@/adapter/in/tests/fake-desktop-api"
import { APPLICATION_KIND, type ResourceKind } from "@/domain/resource"
import { DEFAULT_SETTINGS } from "@/domain/settings"

// The terminal (xterm.js) and Monaco do not work in jsdom, so they are replaced with the parts in
// fake-ui.tsx.
vi.mock("@/adapter/in/ui/terminal", () => import("@/adapter/in/tests/fake-ui"))
vi.mock(
  "@/adapter/in/ui/code-editor",
  () => import("@/adapter/in/tests/fake-ui"),
)

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

const SHA = "53e28ff20cc530b9ada2173fbbd64d48338583ba"
const REPO = "https://github.com/argoproj/argocd-example-apps.git"

const application = (name: string, namespace = "argocd") => ({
  apiVersion: "argoproj.io/v1alpha1",
  kind: "Application",
  metadata: { name, namespace, uid: `uid-${name}` },
  spec: {
    project: "default",
    source: { repoURL: REPO, path: "guestbook" },
    destination: {
      server: "https://kubernetes.default.svc",
      namespace: "shop",
    },
  },
  status: {
    controllerNamespace: "argocd",
    sync: {
      status: "Synced",
      revision: SHA,
      comparedTo: { source: { repoURL: REPO, path: "guestbook" } },
    },
    history: [
      {
        id: 1,
        revision: SHA,
        deployedAt: "2026-12-01T00:00:05Z",
        deployStartedAt: "2026-12-01T00:00:00Z",
        initiatedBy: { automated: true },
        source: { repoURL: REPO, path: "guestbook" },
      },
    ],
    operationState: {
      phase: "Failed",
      finishedAt: "2026-12-02T00:00:00Z",
      syncResult: {
        revision: SHA,
        source: { repoURL: REPO, path: "guestbook" },
        resources: [
          {
            group: "batch",
            kind: "Job",
            namespace: "shop",
            name: "migrate",
            hookType: "PreSync",
            hookPhase: "Failed",
          },
        ],
      },
    },
  },
})

// An API that can read Applications. The url of argocd-cm is what is passed.
function argoApi(url: string | null) {
  const { api } = fakeApi()
  const baseKinds = api.listKinds
  api.listKinds = async (connectionId) => {
    const found = await baseKinds(connectionId)
    return {
      ...found,
      kinds: [...found.kinds, { ...APPLICATION_KIND, shortNames: [] }],
    }
  }
  const baseGet = api.getResource
  api.getResource = async (connectionId, target) =>
    target.kind.kind === "Application"
      ? application(target.name)
      : target.kind.kind === "Job"
        ? {
            apiVersion: "batch/v1",
            kind: "Job",
            metadata: { name: target.name, namespace: "shop", uid: "uid-job" },
            // The Logs tab appears when there is a container whose logs can be read.
            spec: {
              selector: { matchLabels: { "job-name": target.name } },
              template: { spec: { containers: [{ name: "app" }] } },
            },
          }
        : baseGet(connectionId, target)
  const reads: string[] = []
  api.readObject = async (_id, target, fields) => {
    reads.push(`${target.namespace}/${target.name} ${fields?.join(",")}`)
    return {
      kind: "read",
      object: { data: url === null ? {} : { url } },
    } as Awaited<ReturnType<typeof api.readObject>>
  }
  return { api, reads }
}

async function openApplication() {
  const kinds = screen.getByRole("navigation", { name: "Resource kinds" })
  fireEvent.click(
    await within(kinds).findByRole("button", { name: "Applications" }),
  )
  fireEvent.click(await screen.findByRole("cell", { name: "applications-1" }))
  const pane = await screen.findByRole("dialog")
  await within(pane).findByRole("heading", { name: "Argo CD" })
  return pane
}

const confirmOpen = async () =>
  fireEvent.click(await screen.findByRole("button", { name: "Open link" }))

it("Open in Argo CD reads only the url of argocd-cm and opens after confirming the URL", async () => {
  const { api, reads } = argoApi("https://argo.example.com/argo-cd/")
  const { desktop, opened } = fakeDesktopApi()
  await openCluster(api, undefined, desktop)
  await openApplication()
  // Not read until pressed.
  expect(reads).toEqual([])
  await chooseAction("Open in Argo CD")
  // An Application in a namespace different from the body gets a URL with the namespace.
  const url =
    "https://argo.example.com/argo-cd/applications/kube-system/applications-1"
  expect(
    await screen.findByText(`Open this link in your browser? ${url}`),
  ).toBeTruthy()
  expect(reads).toEqual(["argocd/argocd-cm data/url"])
  expect(opened).toEqual([])
  await confirmOpen()
  await waitFor(() => expect(opened).toEqual([url]))
})

it("if argocd-cm has no url, gives the reason without opening", async () => {
  const { api } = argoApi(null)
  await openCluster(api)
  await openApplication()
  await chooseAction("Open in Argo CD")
  expect(
    await screen.findByText(
      "Can't open Argo CD: the ConfigMap argocd-cm in namespace argocd has no url.",
    ),
  ).toBeTruthy()
  expect(screen.queryByRole("button", { name: "Open link" })).toBeNull()
})

it("Open commit in the overview opens after confirming the URL", async () => {
  const { api } = argoApi(null)
  const { desktop, opened } = fakeDesktopApi()
  await openCluster(api, undefined, desktop)
  const pane = await openApplication()
  const [commit] = within(pane).getAllByRole("button", {
    name: "Open commit 53e28ff",
  })
  fireEvent.click(commit)
  await confirmOpen()
  await waitFor(() =>
    expect(opened).toEqual([
      `https://github.com/argoproj/argocd-example-apps/commit/${SHA}`,
    ]),
  )
})

it("latest sync rows go from name to detail, and from a hook Job's Open logs to the logs", async () => {
  const { api } = argoApi(null)
  await openCluster(api)
  const pane = await openApplication()
  fireEvent.click(
    within(pane).getByRole("button", { name: "Open logs of migrate" }),
  )
  await screen.findByRole("heading", { name: "migrate" })
  const selected = async (name: string) =>
    (await screen.findByRole("tab", { name })).getAttribute("aria-selected")
  expect(await selected("Logs")).toBe("true")
  cleanup()

  await openCluster(argoApi(null).api)
  const again = await openApplication()
  fireEvent.click(
    within(again).getByRole("button", { name: "Open Job/migrate" }),
  )
  await screen.findByRole("heading", { name: "migrate" })
  expect(await selected("Overview")).toBe("true")
})

// Opens the map with an Application selected.
async function openMap(
  api: ReturnType<typeof argoApi>["api"],
  desktop: ReturnType<typeof fakeDesktopApi>["desktop"],
) {
  api.clusterMap = async () => ({
    ...MAP,
    argoCd: {
      applications: [application("applications-1", "kube-system")],
      applicationSets: [],
      appProjects: [],
    },
  })
  await openCluster(api, undefined, desktop)
  await openApplication()
  await chooseAction("Show on map")
  return screen.findByRole("region", { name: "Cluster Map" })
}

it("Open in Argo CD in the map panel opens after confirming in the bar above the map", async () => {
  const { api } = argoApi("https://argo.example.com")
  const { desktop, opened } = fakeDesktopApi()
  const map = await openMap(api, desktop)
  fireEvent.click(
    await within(map).findByRole("button", { name: "Open in Argo CD" }),
  )
  await confirmOpen()
  await waitFor(() =>
    expect(opened).toEqual([
      "https://argo.example.com/applications/kube-system/applications-1",
    ]),
  )
})

it("pressing another link while reading the Argo CD URL on the map is not overridden by it; failures give a reason", async () => {
  const { api } = argoApi("https://argo.example.com")
  const readNow = api.readObject
  let answer = () => {}
  const waiting = new Promise<void>((resolve) => {
    answer = resolve
  })
  api.readObject = async (...args) => {
    await waiting
    return readNow(...args)
  }
  const { desktop } = fakeDesktopApi()
  desktop.openUrl = async () => {
    throw new Error("no browser")
  }
  const map = await openMap(api, desktop)
  const panel = within(map)
  fireEvent.click(await panel.findByRole("button", { name: "Open in Argo CD" }))
  expect(await panel.findByText("Reading argocd-cm…")).toBeTruthy()
  const [commit] = panel.getAllByRole("button", { name: "Open commit 53e28ff" })
  fireEvent.click(commit)
  const question = `Open this link in your browser? https://github.com/argoproj/argocd-example-apps/commit/${SHA}`
  expect(await screen.findByText(question)).toBeTruthy()
  await act(async () => answer())
  expect(screen.getByText(question)).toBeTruthy()
  expect(panel.queryByText("Reading argocd-cm…")).toBeNull()
  await confirmOpen()
  expect((await panel.findByRole("alert")).textContent).toContain("no browser")
})

it("links registered in settings appear under Links in Actions and open after confirming the filled-in URL", async () => {
  const { store } = fakeSettings(async () => ({
    ...DEFAULT_SETTINGS,
    links: [
      {
        label: "Dashboards",
        kinds: ["/Pod"],
        contexts: [],
        url: "https://grafana.example.com/d?ns={namespace}&pod={name}",
      },
      {
        label: "Runbook",
        kinds: [],
        contexts: [],
        url: "https://wiki.example.com/{label:team}",
      },
      {
        label: "Other cluster",
        kinds: [],
        contexts: ["not-this-one"],
        url: "https://wiki.example.com/",
      },
    ],
  }))
  const { api } = fakeApi()
  const { desktop, opened } = fakeDesktopApi()
  await openCluster(api, store, desktop)
  await openPod()
  const actions = screen.getByRole("button", { name: "Actions" })
  actions.focus()
  fireEvent.click(actions)
  const submenu = await screen.findByRole("menuitem", { name: "Links" })
  fireEvent.click(submenu)
  const link = await screen.findByRole("menuitem", { name: "Dashboards" })
  // A link using a label with no value is disabled and shows what is missing. Links of other
  // contexts are not shown.
  expect(
    screen
      .getByRole("menuitem", { name: /^Runbook/ })
      .getAttribute("aria-disabled"),
  ).toBe("true")
  expect(screen.getByText("No label team")).toBeTruthy()
  expect(screen.queryByText("Other cluster")).toBeNull()
  fireEvent.click(link)
  await confirmOpen()
  await waitFor(() =>
    expect(opened).toEqual([
      "https://grafana.example.com/d?ns=kube-system&pod=pods-1",
    ]),
  )
})

it("Deployments in Applications lists all Application histories and latest failures newest first", async () => {
  const { api } = argoApi(null)
  const read: string[] = []
  api.readObjects = async (_id, kind: ResourceKind, options) => {
    if (kind.kind !== "Application")
      return {
        kind: "refused",
        code: 404,
        error: "not found",
        retryable: false,
      }
    read.push(String(options.fields?.includes("status/history/revision")))
    return {
      kind: "read",
      readAt: Date.parse("2026-12-03T00:00:00Z"),
      table: {
        columns: ["Name"],
        rows: ["shop", "blog"].map((name) => ({
          key: name,
          name,
          namespace: "argocd",
          cells: [name],
          object: application(name),
        })),
        truncated: false,
      },
    }
  }
  await openCluster(api)
  const kinds = screen.getByRole("navigation", { name: "Resource kinds" })
  fireEvent.click(
    await within(kinds).findByRole("button", { name: "Applications" }),
  )
  await screen.findByRole("cell", { name: "applications-1" })
  expect(read).toEqual([])
  fireEvent.click(await screen.findByRole("button", { name: "View" }))
  fireEvent.click(
    await screen.findByRole("menuitemradio", { name: "Deployments" }),
  )
  const table = await screen.findByRole("region", { name: "Deployments" })
  expect(read).toEqual(["true"])
  const results = within(table)
    .getAllByRole("row")
    .slice(1)
    .map((row) => within(row).getAllByRole("cell").slice(-1)[0].textContent)
  expect(results).toEqual(["Failed", "Failed", "Synced", "Synced"])
  expect(screen.getByText(/Only successful full syncs/)).toBeTruthy()
})

it("the submenu under Links opens and returns by key, and cancelling after choosing returns to the Actions button", async () => {
  const { store } = fakeSettings(async () => ({
    ...DEFAULT_SETTINGS,
    links: [
      { label: "Wiki", kinds: [], contexts: [], url: "https://w.example/" },
    ],
  }))
  const { api } = fakeApi()
  await openCluster(api, store)
  await openPod()
  const actions = screen.getByRole("button", { name: "Actions" })
  actions.focus()
  fireEvent.click(actions)
  const submenu = await screen.findByRole("menuitem", { name: "Links" })
  // jsdom's focus() does not call React's onFocus, so send focusin too.
  submenu.focus()
  fireEvent.focusIn(submenu)
  fireEvent.keyDown(submenu, { key: "ArrowRight" })
  const item = await screen.findByRole("menuitem", { name: "Wiki" })
  await waitFor(() => expect(document.activeElement).toBe(item))
  fireEvent.keyDown(item, { key: "ArrowLeft" })
  await waitFor(() =>
    expect(screen.queryByRole("menuitem", { name: "Wiki" })).toBeNull(),
  )
  expect(document.activeElement).toBe(submenu)
  fireEvent.keyDown(submenu, { key: "ArrowRight" })
  fireEvent.click(await screen.findByRole("menuitem", { name: "Wiki" }))
  fireEvent.click(await screen.findByRole("button", { name: "Cancel" }))
  await waitFor(() => expect(document.activeElement).toBe(actions))
})
