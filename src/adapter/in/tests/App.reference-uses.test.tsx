import {
  act,
  cleanup,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react"
import { afterEach, expect, it, vi } from "vitest"
import { fakeApi, openCluster } from "@/adapter/in/tests/fake-cluster-api"
import type { ObjectChange } from "@/domain/change"
import type { ClusterApi } from "@/port/cluster-api"

vi.mock("@/adapter/in/ui/terminal", () => import("@/adapter/in/tests/fake-ui"))
vi.mock(
  "@/adapter/in/ui/code-editor",
  () => import("@/adapter/in/tests/fake-ui"),
)
afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

const button = (name: string | RegExp) => screen.getByRole("button", { name })
const deployment = (name: string, spec: object = {}, status: object = {}) => ({
  apiVersion: "apps/v1",
  kind: "Deployment",
  metadata: {
    name,
    uid: `${name}-uid`,
    namespace: "kube-system",
    generation: 2,
  },
  spec: {
    replicas: 2,
    template: {
      spec: {
        containers: [
          {
            name: "app",
            envFrom: [{ configMapRef: { name: "configmaps-1" } }],
          },
        ],
      },
    },
    ...spec,
  },
  status: {
    observedGeneration: 2,
    replicas: 2,
    updatedReplicas: 2,
    readyReplicas: 2,
    availableReplicas: 2,
    ...status,
  },
})

// Returns lists per kind. Missing kinds have 0 items.
function reading(api: ClusterApi, objects: Record<string, unknown[]>) {
  const calls: string[] = []
  api.readObjects = async (_, { kind }) => {
    calls.push(kind)
    return {
      kind: "read",
      readAt: Date.now(),
      table: {
        columns: ["Name", "Type"],
        truncated: false,
        rows: (objects[kind] ?? []).map((object) => {
          const { name } = (object as { metadata: { name: string } }).metadata
          return {
            key: name,
            name,
            namespace: "kube-system",
            cells: [name, "Opaque"],
            object,
          }
        }),
      },
    }
  }
  return calls
}

it("select from a ConfigMap's Used by and restart; closing the pane continues one by one, results stay on tab", async () => {
  const { api } = fakeApi()
  // api is not complete until the second read.
  let reads = 0
  const objects = [
    deployment("web"),
    deployment("api"),
    deployment("held", { paused: true }),
  ]
  reading(api, { Deployment: objects })
  const readObject = vi.fn<ClusterApi["readObject"]>(
    async (_, { kind, name }) => {
      if (kind.kind !== "Deployment")
        return { kind: "read", readAt: 1, object: {} }
      const restarting = sent.length === 1 && name === "api" && ++reads === 1
      return {
        kind: "read",
        readAt: 1,
        object: restarting
          ? deployment("api", {}, { updatedReplicas: 1 })
          : objects.find(({ metadata }) => metadata.name === name),
      }
    },
  )
  api.readObject = readObject
  const sent: { name: string; change: ObjectChange }[] = []
  api.changeObject = async (_, { name }, change) => {
    sent.push({ name, change })
    return { kind: "done", object: {}, warnings: [] }
  }
  await openCluster(api)
  fireEvent.click(button("ConfigMaps"))
  fireEvent.click(await screen.findByRole("cell", { name: "configmaps-1" }))
  fireEvent.click(
    await screen.findByRole("button", { name: "Restart workloads…" }),
  )

  const held = await screen.findByRole<HTMLInputElement>("checkbox", {
    name: "Deployment held",
  })
  expect(held.disabled).toBe(true)
  screen.getByText("This deployment is paused. Resume it before restarting.")
  expect(button("Restart").getAttribute("aria-disabled")).toBe("true")
  // While re-reading, keep the pressed button and Cancel.
  const again = button("Read again")
  again.focus()
  fireEvent.click(again)
  expect(document.activeElement).toBe(again)
  expect(button("Restart").getAttribute("aria-disabled")).toBe("true")
  screen.getByText("Reading again…")
  screen.getByText("0 of 3")
  expect(again.getAttribute("aria-disabled")).toBe("true")
  const readTimes = readObject.mock.calls.length
  fireEvent.click(again)
  expect(readObject).toHaveBeenCalledTimes(readTimes)
  button("Cancel")
  await act(async () => {})
  expect(document.activeElement).toBe(again)
  fireEvent.click(screen.getByRole("checkbox", { name: "Deployment web" }))
  fireEvent.click(screen.getByRole("checkbox", { name: "Deployment api" }))
  screen.getByText(/^Restart 2 workloads in namespace kube-system on dev/)
  vi.useFakeTimers()
  const tick = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms))
  fireEvent.click(button("Restart 2 workloads"))
  await tick(0)
  screen.getByText(/^Deployment api in kube-system: Restarting: /)
  expect(sent.map(({ name }) => name)).toEqual(["api"])
  fireEvent.click(button("Close"))
  await tick(2_000)
  await tick(0)
  screen.getByText("Restart 2 workloads: 2 of 2 done")
  screen.getByText(/^Deployment web in kube-system: Restarted\./)
  expect(screen.queryByRole("dialog")).toBeNull()
  expect(sent.map(({ name }) => name)).toEqual(["api", "web"])
  expect(sent[0].change.batch).toEqual(sent[1].change.batch)
})

it("a missing ConfigMap written in the New body is listed in Problems without blocking creation", async () => {
  const { api } = fakeApi()
  const refusals = vi.fn()
  api.readObject = async (_, { kind, name }) => {
    refusals(`${kind.kind}/${name}`)
    return { kind: "refused", code: 404, error: "not found", retryable: false }
  }
  await openCluster(api)
  fireEvent.click(button("New"))
  const editor = await screen.findByRole("textbox", { name: "Manifest" })
  vi.useFakeTimers()
  fireEvent.change(editor, {
    target: {
      value: `apiVersion: v1
kind: Pod
metadata:
  name: web
  namespace: kube-system
spec:
  containers:
    - name: app
      image: nginx:1.27
      envFrom:
        - configMapRef:
            name: gone`,
    },
  })
  await act(() => vi.advanceTimersByTimeAsync(1_000))
  expect(refusals.mock.calls).toEqual([["ConfigMap/gone"]])
  screen.getByRole("button", {
    name: 'Warning at Ln 12, Col 13: ConfigMap "gone" was not found in namespace kube-system.',
  })
  expect(button("Create").getAttribute("aria-disabled")).not.toBe("true")
})

it("a ConfigMap list narrowed to one namespace offers Unused check and splits by whether referenced", async () => {
  const { api, listed } = fakeApi()
  const calls = reading(api, {
    ConfigMap: [
      { kind: "ConfigMap", metadata: { name: "configmaps-1" } },
      { kind: "ConfigMap", metadata: { name: "free" } },
    ],
    Deployment: [deployment("web")],
  })
  await openCluster(api)
  fireEvent.click(button("ConfigMaps"))
  await screen.findByRole("cell", { name: "configmaps-1" })
  fireEvent.click(button("View"))
  expect(
    (
      await screen.findByRole("menuitemradio", { name: /Unused check/ })
    ).getAttribute("aria-disabled"),
  ).toBe("true")
  fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" })
  await waitFor(() => expect(screen.queryByRole("menu")).toBeNull())

  // After the candidates are read, the list is narrowed to the namespace whose name matches.
  const search = screen.getByRole("combobox", { name: "Search resources" })
  fireEvent.focus(search)
  await screen.findByRole("listbox")
  fireEvent.change(search, {
    target: { value: "kind=ConfigMap namespace=kube-system " },
  })
  // Choose after the filter has reached the list.
  await waitFor(() => expect(listed).toContain("c1:kube-system/configmaps"))
  await act(async () => {})
  calls.length = 0
  fireEvent.click(button("View"))
  fireEvent.click(
    await screen.findByRole("menuitemradio", { name: /Unused check/ }),
  )
  const free = await screen.findByRole("region", { name: "No reference found" })
  within(free).getByRole("button", { name: /free/ })
  within(screen.getByRole("region", { name: "Used" })).getByText(
    "Deployment/web",
  )
  // Each referrer once.
  expect(calls).toHaveLength(new Set(calls).size)

  // Keep Refresh in progress and the previous result until the views' own reads finish too.
  const { readObjects } = api
  let release = () => {}
  const waiting = new Promise<void>((resolve) => {
    release = resolve
  })
  api.readObjects = async (...args) => {
    await waiting
    return readObjects(...args)
  }
  const list = listed.length
  fireEvent.click(button("Refresh"))
  await waitFor(() => expect(listed.length).toBeGreaterThan(list))
  await act(async () => {})
  screen.getByText("Loading…")
  screen.getByRole("region", { name: "No reference found" })
  expect(button("Refresh").getAttribute("aria-disabled")).toBe("true")
  await act(async () => release())
  await waitFor(() => expect(screen.queryByText("Loading…")).toBeNull())
  expect(button("Refresh").getAttribute("aria-disabled")).not.toBe("true")
})

it("checks Restartability from More on the map and shows results and unchecked items in the right panel", async () => {
  const { api } = fakeApi()
  const calls = reading(api, {
    Deployment: [deployment("web")],
    ServiceAccount: [{ metadata: { name: "default" } }],
  })
  await openCluster(api)
  fireEvent.click(button("Cluster Map"))
  await screen.findByRole("button", { name: /^deploy ?web$/ })
  expect(calls).toEqual([])
  const map = within(screen.getByRole("region", { name: "Cluster Map" }))
  fireEvent.click(map.getByRole("button", { name: "More" }))
  fireEvent.click(
    await screen.findByRole("menuitem", { name: "Check restartability" }),
  )
  const failing = await screen.findByRole("region", {
    name: "Would fail to start",
  })
  within(failing).getByText("ConfigMap configmaps-1 was not found (envFrom)")
  screen.getByRole("region", { name: "Not checked" })
})

it("the PVC list shows a Used by column", async () => {
  const { api } = fakeApi()
  reading(api, {
    Pod: [
      {
        apiVersion: "v1",
        kind: "Pod",
        metadata: { name: "db-0", uid: "p" },
        spec: {
          containers: [{ name: "app" }],
          volumes: [
            {
              name: "data",
              persistentVolumeClaim: { claimName: "persistentvolumeclaims-1" },
            },
          ],
        },
      },
    ],
  })
  await openCluster(api)
  fireEvent.click(button("PersistentVolumeClaims"))
  await screen.findByRole("columnheader", { name: /^Used by/ })
  await screen.findByRole("cell", { name: "db-0" })
})

it("if nothing can be checked for lack of permission, does not say there are no problems", async () => {
  const { api } = fakeApi()
  api.readObjects = async (_, { kind }) => ({
    kind: "refused",
    code: 403,
    error: `${kind} is forbidden`,
    retryable: false,
  })
  await openCluster(api)
  fireEvent.click(button("Cluster Map"))
  const map = within(await screen.findByRole("region", { name: "Cluster Map" }))
  fireEvent.click(map.getByRole("button", { name: "More" }))
  fireEvent.click(
    await screen.findByRole("menuitem", { name: "Check restartability" }),
  )
  await screen.findByText(/^Nothing was checked in /)
  screen.getByText("StatefulSet is forbidden")
  expect(screen.queryByText(/^No problems found/)).toBeNull()
})
