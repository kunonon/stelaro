import {
  act,
  cleanup,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import {
  fakeApi,
  manifestText,
  openCluster,
  openPod,
} from "@/adapter/in/tests/fake-cluster-api"
import type { ResourceTable } from "@/domain/resource"

// The terminal (xterm.js) and Monaco do not work in jsdom, so they are replaced with the parts in
// fake-ui.tsx.
vi.mock("@/adapter/in/ui/terminal", () => import("@/adapter/in/tests/fake-ui"))
vi.mock(
  "@/adapter/in/ui/code-editor",
  () => import("@/adapter/in/tests/fake-ui"),
)
vi.mock(
  "@/adapter/in/ui/diff-viewer",
  () => import("@/adapter/in/tests/fake-ui"),
)

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
})
afterEach(async () => {
  cleanup()
  await vi.runOnlyPendingTimersAsync()
  vi.useRealTimers()
})

const tab = (name: string) => screen.getByRole("tab", { name })
const press = (name: string) =>
  fireEvent.click(screen.getByRole("button", { name }))

const extraKind = (
  group: string,
  plural: string,
  kind: string,
  namespaced = false,
) => ({
  group,
  version: "v1",
  plural,
  kind,
  namespaced,
  shortNames: [],
})

const table = (
  rows: { name: string; namespace?: string | null; object: unknown }[],
): ResourceTable => ({
  columns: ["Name"],
  rows: rows.map(({ name, namespace = null, object }) => ({
    key: name,
    name,
    namespace,
    cells: [name],
    object,
  })),
  truncated: false,
})

function read<T>(value: T) {
  return { kind: "read" as const, readAt: 0, ...value }
}
const refused = (code: number, error: string) => ({
  kind: "refused" as const,
  code,
  error,
  retryable: false,
})

// A cluster with CRDs, webhook configurations, APIServices and EndpointSlices. readObjects and
// readObject are decided per test.
function withExtensions(
  failed: { groupVersion: string; reason: string }[] = [],
) {
  const fake = fakeApi()
  const { listKinds } = fake.api
  fake.api.listKinds = async (connectionId) => {
    const found = await listKinds(connectionId)
    return {
      kinds: [
        ...found.kinds,
        extraKind(
          "apiextensions.k8s.io",
          "customresourcedefinitions",
          "CustomResourceDefinition",
        ),
        extraKind(
          "admissionregistration.k8s.io",
          "validatingwebhookconfigurations",
          "ValidatingWebhookConfiguration",
        ),
        extraKind("apiregistration.k8s.io", "apiservices", "APIService"),
        extraKind("discovery.k8s.io", "endpointslices", "EndpointSlice", true),
      ],
      failed,
    }
  }
  const sent: string[] = []
  return { ...fake, sent }
}

const openRow = async (name: string) =>
  fireEvent.click(await screen.findByRole("cell", { name }))
const openKind = (name: string) =>
  fireEvent.click(
    within(
      screen.getByRole("navigation", { name: "Resource kinds" }),
    ).getByRole("button", { name }),
  )

it("the Related tab is not read until opened and not re-read when switching back, and unreadable kinds give a reason", async () => {
  const fake = withExtensions()
  fake.api.readObjects = async (_connectionId, kind, { namespace }) => {
    fake.sent.push(`list ${kind.kind} ${namespace ?? ""}`)
    if (kind.kind === "Secret") return refused(403, "secrets is forbidden")
    return read({
      table: table(
        kind.kind === "ConfigMap"
          ? [
              {
                name: "child",
                namespace: "kube-system",
                object: {
                  metadata: {
                    uid: "child-uid",
                    ownerReferences: [{ uid: "uid-of-body" }],
                  },
                },
              },
            ]
          : [],
      ),
    })
  }
  fake.api.readObject = async (_connectionId, target) => {
    fake.sent.push(`get ${target.kind.kind}/${target.name}`)
    return read({
      object: { metadata: { uid: "child-uid" }, status: { phase: "Active" } },
    })
  }
  await openCluster(fake.api)
  await openPod()
  await act(async () => {})
  expect(fake.sent.filter((entry) => entry.includes("ConfigMap"))).toEqual([])

  fireEvent.click(tab("Related"))
  expect(
    await screen.findByRole("button", { name: /ConfigMap\/child/ }),
  ).toBeTruthy()
  const panel = screen.getByRole("dialog")
  expect(panel.textContent).toContain(
    "Only relationships written in owner references are shown.",
  )
  expect(panel.textContent).toContain("Pod/pods-1 (this resource)")
  press("Could not check 1 kind")
  expect(panel.textContent).toContain("secrets is forbidden")
  // It is an owner inside the namespace, so only the namespaced kinds are read, in that namespace.
  expect(fake.sent).toContain("list ConfigMap kube-system")
  expect(fake.sent.some((entry) => entry.startsWith("list Node"))).toBe(false)
  expect(fake.sent).toContain("get ConfigMap/child")

  const count = fake.sent.length
  fireEvent.click(tab("Overview"))
  await act(async () => {})
  fireEvent.click(tab("Related"))
  await act(async () => {})
  expect(fake.sent.length).toBe(count)
})

it("leaving the tab while Related is loading sends nothing more", async () => {
  const fake = withExtensions()
  const waiting: (() => void)[] = []
  fake.api.readObjects = (_connectionId, kind, { fields }) => {
    if (!fields.includes("metadata/ownerReferences"))
      return Promise.resolve(read({ table: table([]) }))
    fake.sent.push(kind.kind)
    return new Promise((resolve) => {
      waiting.push(() => resolve(read({ table: table([]) })))
    })
  }
  await openCluster(fake.api)
  await openPod()
  fireEvent.click(tab("Related"))
  await waitFor(() => expect(fake.sent.length).toBe(6))
  fireEvent.click(tab("Overview"))
  await act(async () => {
    for (const resolve of waiting.splice(0)) resolve()
  })
  await act(async () => {})
  expect(fake.sent.length).toBe(6)
})

const webhookConfig = {
  webhooks: [
    {
      name: "policy.example.com",
      clientConfig: { service: { namespace: "policy", name: "server" } },
      rules: [
        {
          operations: ["CREATE"],
          apiGroups: [""],
          apiVersions: ["v1"],
          resources: ["pods"],
        },
      ],
    },
  ],
}

it("webhook configurations show the number of Ready targets and warnings", async () => {
  const fake = withExtensions()
  const { getResource } = fake.api
  fake.api.getResource = async (connectionId, target) =>
    target.kind.kind === "ValidatingWebhookConfiguration"
      ? { metadata: { name: target.name, uid: "w1" }, ...webhookConfig }
      : getResource(connectionId, target)
  fake.api.readObject = async () =>
    read({
      object: {
        metadata: { name: "server", namespace: "policy" },
        spec: { ports: [{ port: 443, targetPort: 8443 }] },
      },
    })
  fake.api.readObjects = async () => read({ table: table([]) })
  await openCluster(fake.api)
  openKind("ValidatingWebhookConfiguration")
  await openRow("validatingwebhookconfigurations-1")
  expect(await screen.findByText("No ready backend")).toBeTruthy()
  expect(screen.getByText("Can block its own recovery")).toBeTruthy()
  expect(screen.getByRole("cell", { name: "0 ready" })).toBeTruthy()
})

it("when a webhook rejects a save, the configuration can be opened, with no button if it cannot be read", async () => {
  for (const readable of [true, false]) {
    const fake = withExtensions()
    fake.api.applyManifest = async () => ({
      kind: "rejected",
      code: 400,
      replaced: false,
      changed: false,
      causes: [],
      error: 'admission webhook "policy.example.com" denied the request: no',
      conflict: false,
    })
    fake.api.readObjects = async (_connectionId, kind) =>
      !readable
        ? refused(403, "forbidden")
        : read({
            table: table(
              kind.kind === "ValidatingWebhookConfiguration"
                ? [{ name: "policy", object: webhookConfig }]
                : [],
            ),
          })
    await openCluster(fake.api)
    await openPod()
    fireEvent.click(tab("YAML"))
    fireEvent.change(screen.getByRole("textbox", { name: "Manifest" }), {
      target: {
        value: manifestText().replace("nginx:latest", "nginx:1.27"),
      },
    })
    fireEvent.click(screen.getByRole("button", { name: "Review and save" }))
    await screen.findByText(/denied the request/)
    await act(async () => {})
    const button = screen.queryByRole("button", {
      name: "Open ValidatingWebhookConfiguration/policy",
    })
    expect(button !== null).toBe(readable)
    cleanup()
  }
})

it("when the webhook call fails during apply and the result is unknown, the configuration can be opened", async () => {
  const fake = withExtensions()
  fake.api.applyManifest = async (_connectionId, manifest, _mode, dryRun) =>
    dryRun
      ? { kind: "done", object: manifest, warnings: [] }
      : {
          kind: "rejected",
          code: 500,
          replaced: false,
          changed: false,
          causes: [],
          error:
            'Internal error occurred: failed calling webhook "policy.example.com": context deadline exceeded',
          conflict: false,
        }
  fake.api.readObjects = async (_connectionId, kind) =>
    read({
      table: table(
        kind.kind === "ValidatingWebhookConfiguration"
          ? [{ name: "policy", object: webhookConfig }]
          : [],
      ),
    })
  await openCluster(fake.api)
  await openPod()
  fireEvent.click(tab("YAML"))
  fireEvent.change(screen.getByRole("textbox", { name: "Manifest" }), {
    target: { value: manifestText().replace("nginx:latest", "nginx:1.27") },
  })
  fireEvent.click(screen.getByRole("button", { name: "Review and save" }))
  fireEvent.click(await screen.findByRole("button", { name: "Save" }))
  await screen.findByText(/^Could not confirm the result of the save/)
  fireEvent.click(
    await screen.findByRole("button", {
      name: "Open ValidatingWebhookConfiguration/policy",
    }),
  )
})

it("the Why? of unreadable groups and usage shows the APIService, Service and Pods", async () => {
  const fake = withExtensions([
    { groupVersion: "example.com/v1", reason: "service unavailable" },
  ])
  fake.api.podMetrics = async () => ({
    pods: [],
    usageError: "the server is currently unable to handle the request",
    retryable: false,
  })
  fake.api.readObject = async (_connectionId, target) => {
    fake.sent.push(`${target.kind.kind}/${target.name}`)
    if (target.kind.kind === "Service")
      return read({
        object: {
          metadata: { name: "api", namespace: "kube-system" },
          spec: {
            selector: { app: "api" },
            ports: [{ port: 443, targetPort: 8443 }],
          },
        },
      })
    return read({
      object: {
        spec: {
          service: { namespace: "kube-system", name: "api", port: 443 },
        },
        status: {
          conditions: [
            {
              type: "Available",
              status: "False",
              reason: "FailedDiscoveryCheck",
              message: "no response from https://10.0.0.1",
            },
          ],
        },
      },
    })
  }
  fake.api.readObjects = async (_connectionId, kind) =>
    read({
      table: table(
        kind.kind === "EndpointSlice"
          ? [
              {
                name: "api-1",
                namespace: "kube-system",
                object: {
                  ports: [{ port: 8443 }],
                  endpoints: [
                    {
                      addresses: ["10.0.0.2"],
                      targetRef: { kind: "Pod", name: "api-0", uid: "p" },
                    },
                  ],
                },
              },
            ]
          : [],
      ),
    })
  await openCluster(fake.api)
  press("Why? example.com/v1")
  expect(
    await screen.findByText("Available: False (FailedDiscoveryCheck)"),
  ).toBeTruthy()
  expect(fake.sent).toContain("APIService/v1.example.com")
  const pane = screen.getByRole("dialog")
  expect(pane.textContent).toContain("no response from https://10.0.0.1")
  expect(pane.textContent).toContain("Ready endpoints: 1")
  expect(pane.textContent).toContain(
    "The pods are ready, but the API server does not reach them.",
  )
  expect(within(pane).getByRole("button", { name: /api-0/ })).toBeTruthy()

  // Close the tool pane and open it from the list's usage notice.
  press("Close")
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1000)
  })
  fireEvent.click(await screen.findByRole("button", { name: "Why?" }))
  await waitFor(() =>
    expect(fake.sent).toContain("APIService/v1beta1.metrics.k8s.io"),
  )
})

it("a CRD shows its version table and Find writers reads only when pressed", async () => {
  const fake = withExtensions()
  const { getResource } = fake.api
  fake.api.getResource = async (connectionId, target) =>
    target.kind.kind === "CustomResourceDefinition"
      ? {
          metadata: { name: target.name, uid: "crd" },
          spec: {
            group: "example.com",
            scope: "Namespaced",
            names: { plural: "widgets", kind: "Widget" },
            versions: [
              { name: "v1beta1", served: true, deprecated: true },
              { name: "v1", served: true, storage: true },
            ],
          },
          status: { storedVersions: ["v1"] },
        }
      : getResource(connectionId, target)
  fake.api.readObjects = async (_connectionId, kind) => {
    fake.sent.push(`${kind.plural}.${kind.version}`)
    return read({
      table: table([
        {
          name: "one",
          namespace: "shop",
          object: {
            metadata: {
              managedFields: [
                {
                  manager: "ci",
                  apiVersion: "example.com/v1beta1",
                  time: "2026-12-01T00:00:00Z",
                },
              ],
            },
          },
        },
      ]),
    })
  }
  await openCluster(fake.api)
  openKind("CustomResourceDefinition")
  await openRow("customresourcedefinitions-1")
  await screen.findByRole("button", { name: "Find writers" })
  expect(fake.sent).not.toContain("widgets.v1")
  press("Find writers")
  expect(await screen.findByRole("cell", { name: "ci" })).toBeTruthy()
  expect(fake.sent).toContain("widgets.v1")
  expect(screen.getByRole("dialog").textContent).toContain(
    "clients that only read are not shown",
  )
})
