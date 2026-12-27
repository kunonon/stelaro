import {
  cleanup,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react"
import { afterEach, expect, it, vi } from "vitest"
import { fakeApi, openCluster } from "@/adapter/in/tests/fake-cluster-api"
import type { HelmContent, HelmResource } from "@/domain/helm-release"

// The terminal (xterm.js) and Monaco do not work in jsdom, so they are replaced with the parts in
// fake-ui.tsx.
vi.mock("@/adapter/in/ui/terminal", () => import("@/adapter/in/tests/fake-ui"))
vi.mock(
  "@/adapter/in/ui/code-editor",
  () => import("@/adapter/in/tests/fake-ui"),
)
vi.mock("@/adapter/in/ui/diff-viewer", () => ({
  default: (props: { original: string; modified: string }) => (
    <pre data-testid="diff">{`${props.original}=>${props.modified}`}</pre>
  ),
}))

afterEach(cleanup)

const revision = (version: number, status: string) => ({
  metadata: {
    name: `sh.helm.release.v1.web.v${version}`,
    namespace: "shop",
    uid: `web-${version}`,
    creationTimestamp: "2026-12-01T00:00:00Z",
    labels: { owner: "helm", name: "web", version: String(version), status },
  },
})
const resource = (
  kind: string,
  name: string,
  rest: Partial<HelmResource> = {},
): HelmResource => ({
  apiVersion: "v1",
  kind,
  namespace: null,
  name,
  hook: null,
  ...rest,
})
const label = (chart: string) => ({
  metadata: { labels: { "helm.sh/chart": chart } },
})

function helmApi() {
  const { api } = fakeApi()
  const { readObjects, readObject } = api
  const reveals: boolean[] = []
  const revisions = [
    revision(3, "failed"),
    revision(2, "deployed"),
    revision(1, "superseded"),
  ]
  api.readObjects = async (id, kind, options) =>
    options.labelSelector?.startsWith("owner=helm")
      ? {
          kind: "read",
          readAt: Date.now(),
          table: {
            columns: [],
            truncated: false,
            rows: revisions.map((object) => ({
              key: object.metadata.uid,
              name: object.metadata.name,
              namespace: "shop",
              cells: [],
              object,
            })),
          },
        }
      : readObjects(id, kind, options)
  api.readObject = async (id, target, fields) =>
    target.name === "web-gone"
      ? { kind: "refused", code: 404, error: "not found", retryable: false }
      : target.name === "web-conf"
        ? { kind: "read", readAt: 1, object: {} }
        : readObject(id, target, fields)
  const chart = { name: "web", version: "1.3.0", appVersion: "7.1" }
  api.helmChart = async () => ({
    kind: "read",
    readAt: 1,
    content: chart,
    problem: null,
  })
  api.helmRelease = async (_id, _namespace, secret, reveal) => {
    reveals.push(reveal)
    const content: HelmContent = {
      namespace: "shop",
      chart,
      description: `Description of ${secret}`,
      values: { password: reveal ? "hunter-22" : "<hidden>" },
      resources: [
        resource("ConfigMap", "web-conf"),
        resource("ConfigMap", "web-gone"),
        resource("Thing", "web-thing", { apiVersion: "example.com/v1" }),
        resource("Job", "web-hook", {
          apiVersion: "batch/v1",
          hook: ["pre-upgrade"],
        }),
      ],
      unparsed: 0,
    }
    return secret.endsWith("v1")
      ? {
          kind: "read",
          readAt: 1,
          content: null,
          problem: "the release data could not be decompressed",
        }
      : { kind: "read", readAt: 1, content, problem: null }
  }
  api.helmCompare = async (_id, _namespace, _from, _to, reveal) => ({
    kind: "read",
    readAt: 1,
    problem: null,
    content: {
      values: [
        { password: reveal ? "old-11" : "<hidden>" },
        { password: reveal ? "hunter-22" : "<hidden, changed>" },
      ],
      changes: [
        {
          resource: resource("ConfigMap", "web-conf"),
          before: { data: { a: "1" } },
          after: { data: { a: "2" } },
        },
        {
          resource: resource("Service", "web-new"),
          before: null,
          after: { spec: {} },
        },
        {
          resource: resource("Service", "web"),
          before: label("web-1"),
          after: label("web-2"),
        },
      ],
      unchanged: 4,
      unparsed: [0, 1],
    },
  })
  return { api, reveals, revisions }
}
const button = (name: string | RegExp) => screen.getByRole("button", { name })
const tab = (name: string) => screen.getByRole("tab", { name })

it("opens Helm Releases from the left list, reads history, resource existence and masked values, goes to details", async () => {
  const { api, reveals } = helmApi()
  await openCluster(api)
  fireEvent.click(button("Helm Releases"))
  const pane = await screen.findByRole("region", { name: "Helm Releases" })
  const open = await within(pane).findByRole("button", {
    name: "Open release shop/web",
  })
  await within(pane).findByText("web 1.3.0")
  within(pane).getByText("7.1")
  within(pane).getByText("Failed, revision 2 is still deployed")

  fireEvent.click(open)
  const sheet = await screen.findByRole("dialog", { name: "web" })
  await within(sheet).findByText("Description of sh.helm.release.v1.web.v3")
  expect(
    within(within(sheet).getByRole("table"))
      .getAllByRole("row")
      .slice(1)
      .map((row) => within(row).getAllByRole("cell")[0].textContent),
  ).toEqual(["3 (latest)", "2", "1"])

  fireEvent.click(tab("Values"))
  await within(sheet).findByText("password: <hidden>")
  // Until it arrives, shows that it is waiting and cannot be pressed twice.
  let arrive = () => {}
  const read = api.helmRelease
  api.helmRelease = async (...args) => {
    await new Promise<void>((resolve) => {
      arrive = resolve
    })
    return read(...args)
  }
  fireEvent.click(button("Reveal values"))
  await within(sheet).findByText("Revealing values…")
  expect(button("Reveal values").getAttribute("aria-disabled")).toBe("true")
  api.helmRelease = read
  arrive()
  await within(sheet).findByText("password: hunter-22")
  fireEvent.click(button("Hide values"))
  within(sheet).getByText("password: <hidden>")
  expect(reveals).toEqual([false, true])

  fireEvent.click(tab("Resources"))
  await within(sheet).findByText(
    "1 resource of this revision is missing from the cluster. 1 resource could not be checked.",
  )
  const cells = within(within(sheet).getByRole("table"))
    .getAllByRole("row")
    .slice(1)
    .map((row) => within(row).getAllByRole("cell").slice(1))
    .map((cells) => cells.map((cell) => cell.textContent))
  expect(cells).toEqual([
    ["web-conf", "shop", "Exists"],
    ["web-gone", "shop", "Missing"],
    ["web-thing", "—", "Can't check: the cluster does not list this kind"],
    ["web-hook", "shop", "Hook: pre-upgrade"],
  ])

  // A revision that cannot be decoded shows the reason.
  fireEvent.change(within(sheet).getByRole("combobox", { name: "Revision" }), {
    target: { value: "web-1" },
  })
  await within(sheet).findByText(
    "Could not read what is in revision 1: the release data could not be decompressed.",
  )
  fireEvent.change(within(sheet).getByRole("combobox", { name: "Revision" }), {
    target: { value: "web-3" },
  })
  fireEvent.click(
    await within(sheet).findByRole("button", {
      name: "Open ConfigMap/web-conf",
    }),
  )
  await screen.findByRole("dialog", { name: /web-conf/ })
  await waitFor(() =>
    expect(screen.queryByRole("dialog", { name: "web" })).toBeNull(),
  )
})

it("compares two revisions, folds version-label-only changes and shows masked values that changed", async () => {
  const { api } = helmApi()
  await openCluster(api)
  fireEvent.click(button("Helm Releases"))
  fireEvent.click(
    await screen.findByRole("button", { name: "Open release shop/web" }),
  )
  const region = await screen.findByRole("region", {
    name: "Compare revisions",
  })
  within(region).getByText(
    "Compares what Helm rendered, not what is in the cluster now.",
  )
  expect(within(region).queryByText(/unchanged/)).toBeNull()
  fireEvent.click(within(region).getByRole("button", { name: "Compare" }))
  await within(region).findByText(
    "1 value changed, 1 resource changed, 1 resource added, 0 resources removed, 4 unchanged",
  )
  within(region).getByText(/1 document in the manifests could not be read/)
  fireEvent.click(
    within(region).getByRole("button", { name: "Values set for the release" }),
  )
  const diff = await within(region).findByTestId("diff")
  expect(diff.textContent).toContain("<hidden, changed>")
  fireEvent.click(within(region).getByRole("button", { name: "Reveal values" }))
  // The opened row stays as is.
  await waitFor(() =>
    expect(within(region).getByTestId("diff").textContent).toContain(
      "hunter-22",
    ),
  )
  expect(within(region).queryByText("Service web")).toBeNull()
  fireEvent.click(
    within(region).getByRole("button", {
      name: "1 resource changed only in version labels",
    }),
  )
  within(region).getByRole("button", { name: "Service web" })
  // After choosing again, the previous result is not left shown.
  fireEvent.change(
    within(region).getByRole("combobox", { name: "Compare revision" }),
    { target: { value: "web-1" } },
  )
  expect(within(region).queryByText(/unchanged/)).toBeNull()
})

const openRelease = async (api: ReturnType<typeof helmApi>["api"]) => {
  await openCluster(api)
  fireEvent.click(button("Helm Releases"))
  fireEvent.click(
    await screen.findByRole("button", { name: "Open release shop/web" }),
  )
  return screen.findByRole("dialog", { name: "web" })
}

it("the heading of the compared pair does not change on tab switch or as history grows", async () => {
  const { api, revisions } = helmApi()
  const sheet = await openRelease(api)
  const region = () =>
    within(sheet).findByRole("region", { name: "Compare revisions" })
  const picked = async () =>
    within(await region())
      .getAllByRole<HTMLSelectElement>("combobox")
      .map(({ value }) => value)
  const pick = async (name: string, value: string) =>
    fireEvent.change(within(await region()).getByRole("combobox", { name }), {
      target: { value },
    })
  const compare = async () => {
    fireEvent.click(
      within(await region()).getByRole("button", { name: "Compare" }),
    )
    fireEvent.click(
      await within(await region()).findByRole("button", {
        name: "ConfigMap web-conf",
      }),
    )
  }
  await pick("Compare revision", "web-1")
  await pick("with revision", "web-2")
  await compare()
  await within(sheet).findByText(/Revision 1$/)

  fireEvent.click(tab("Values"))
  fireEvent.click(tab("History"))
  expect(await picked()).toEqual(["web-1", "web-2"])
  fireEvent.click(
    await within(await region()).findByRole("button", {
      name: "ConfigMap web-conf",
    }),
  )
  within(sheet).getByText(/Revision 1$/)
  within(sheet).getByText(/Revision 2$/)

  // After comparing with the default pair (latest and the one before), a new revision is added.
  await pick("Compare revision", "web-2")
  await pick("with revision", "web-3")
  await compare()
  within(sheet).getByText(/Revision 3 \(latest\)$/)
  revisions.unshift(revision(4, "deployed"))
  fireEvent.click(within(sheet).getByRole("button", { name: "Refresh" }))
  await within(sheet).findByRole("cell", { name: "4 (latest)" })
  within(sheet).getByText(/Revision 2$/)
  within(sheet).getByText(/Revision 3$/)
  expect(await picked()).toEqual(["web-2", "web-3"])
})

it("if nothing could be checked, does not say nothing is missing", async () => {
  const { api } = helmApi()
  api.readObject = async () => ({
    kind: "refused",
    code: 403,
    error: "forbidden",
    retryable: false,
  })
  const sheet = await openRelease(api)
  await within(sheet).findByText("Description of sh.helm.release.v1.web.v3")
  fireEvent.click(tab("Resources"))
  await within(sheet).findByText("3 resources could not be checked.")
  expect(within(sheet).queryByText(/No checked resource/)).toBeNull()
})

it("the HelmRelease overview marks all sources that are stuck and goes to the Helm release", async () => {
  const { api } = helmApi()
  const { listKinds, getResource } = api
  api.listKinds = async (id) => {
    const found = await listKinds(id)
    return {
      ...found,
      kinds: [
        ...found.kinds,
        {
          group: "helm.toolkit.fluxcd.io",
          version: "v2",
          plural: "helmreleases",
          kind: "HelmRelease",
          namespaced: true,
          shortNames: [],
        },
      ],
    }
  }
  const made = (reason: string, spec: object = {}) => ({
    apiVersion: "helm.toolkit.fluxcd.io/v2",
    kind: "HelmRelease",
    metadata: {
      name: "web",
      namespace: "shop",
      uid: "hr",
      resourceVersion: "7",
      generation: 1,
    },
    spec,
    status: {
      observedGeneration: 1,
      conditions: [
        { type: "Ready", status: "False", reason, lastTransitionTime: "1" },
      ],
    },
  })
  api.getResource = async (id, target) =>
    target.kind.kind === "HelmRelease"
      ? made("DependencyNotReady", {
          releaseName: "web",
          dependsOn: [
            { name: "redis", namespace: "infra" },
            { name: "redis", namespace: "apps" },
          ],
        })
      : getResource(id, target)
  api.readObject = async () => ({
    kind: "read",
    readAt: 1,
    object: made("InstallFailed"),
  })
  await openCluster(api)
  fireEvent.click(await screen.findByRole("button", { name: "HelmRelease" }))
  fireEvent.click(await screen.findByRole("cell", { name: "helmreleases-1" }))
  const pane = await screen.findByRole("dialog")
  expect(await within(pane).findAllByText("Blocked here")).toHaveLength(2)
  // Dependencies with the same name can be told apart by their announced names.
  within(pane).getByRole("button", { name: "Open HelmRelease/infra/redis" })
  within(pane).getByRole("button", { name: "Open HelmRelease/apps/redis" })
  fireEvent.click(
    within(pane).getByRole("button", { name: "Open Helm release" }),
  )
  await screen.findByText("Helm release in shop")
})
