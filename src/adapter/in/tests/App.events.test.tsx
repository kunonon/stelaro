import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react"
import { afterEach, expect, it, vi } from "vitest"
import { fakeApi, openCluster } from "@/adapter/in/tests/fake-cluster-api"
import type { ResourceKind } from "@/domain/resource"

// The terminal (xterm.js) and Monaco do not work in jsdom, so they are replaced with the parts in
// fake-ui.tsx.
vi.mock("@/adapter/in/ui/terminal", () => import("@/adapter/in/tests/fake-ui"))
vi.mock(
  "@/adapter/in/ui/code-editor",
  () => import("@/adapter/in/tests/fake-ui"),
)

afterEach(cleanup)

const button = (name: string) => screen.getByRole("button", { name })

const event = (name: string, kind: string, uid: string, reason: string) => ({
  key: `${name}/${reason}`,
  name,
  namespace: "kube-system",
  cells: [
    "5m",
    "Warning",
    reason,
    `${kind.toLowerCase()}/${name}`,
    `${reason} happened`,
  ],
  object: {
    reason,
    message: `${reason} happened`,
    involvedObject: {
      apiVersion: kind === "Pod" ? "v1" : "apps/v1",
      kind,
      namespace: "kube-system",
      name,
      uid,
    },
    lastTimestamp: "2026-01-01T00:00:00Z",
  },
})

const owned = (uid: string, name: string, kind: string, owner: string) => ({
  key: uid,
  name,
  namespace: "kube-system",
  cells: [name],
  object: {
    metadata: {
      uid,
      name,
      ownerReferences: [
        {
          apiVersion: "apps/v1",
          kind,
          name: owner,
          uid: owner,
          controller: true,
        },
      ],
    },
  },
})

// A fake port returning a Deployment with things under it and their events.
function api() {
  const fake = fakeApi().api
  const getResource = fake.getResource
  fake.getResource = async (connectionId, target) => {
    const object = (await getResource(connectionId, target)) as object
    return target.kind.kind === "Deployment"
      ? {
          ...object,
          spec: {
            selector: { matchLabels: { app: "web" } },
            template: { spec: { containers: [{ name: "app" }] } },
          },
        }
      : object
  }
  const events = [
    event("web-1-a", "Pod", "pod-a", "BackOff"),
    event("deployments-1", "Deployment", "uid-of-body", "Scaled"),
  ]
  const columns = ["Last Seen", "Type", "Reason", "Object", "Message"]
  const listResources = fake.listResources
  fake.listResources = async (connectionId, kind, ...rest) =>
    kind.kind === "Event" && !rest[0]
      ? { columns, rows: events, truncated: false }
      : listResources(connectionId, kind, ...rest)
  const selectors: string[] = []
  fake.readObjects = async (_id, kind: ResourceKind, options) => {
    const rows = () => {
      if (kind.kind === "ReplicaSet")
        return [owned("rs-1", "web-1", "Deployment", "uid-of-body")]
      if (kind.kind === "Pod")
        return [owned("pod-a", "web-1-a", "ReplicaSet", "rs-1")]
      if (kind.kind !== "Event") return []
      selectors.push(String(options.fieldSelector))
      return options.fieldSelector === "type=Warning"
        ? events
        : events.filter((row) =>
            String(options.fieldSelector).endsWith(
              `involvedObject.name=${row.name}`,
            ),
          )
    }
    return {
      kind: "read",
      readAt: Date.parse("2026-01-01T00:05:00Z"),
      table: {
        columns,
        rows: rows(),
        truncated: false,
      },
    }
  }
  return { fake, selectors }
}

it("Deployment Events list those of what is under it, only its own when unchecked, and Object opens what is under", async () => {
  const { fake } = api()
  await openCluster(fake)
  fireEvent.click(button("Deployments"))
  fireEvent.click(await screen.findByRole("cell", { name: "deployments-1" }))
  fireEvent.click(await screen.findByRole("tab", { name: "Events" }))
  expect(await screen.findByRole("cell", { name: "BackOff" })).toBeTruthy()
  expect(screen.getByRole("cell", { name: "Scaled" })).toBeTruthy()

  const include = screen.getByRole("checkbox", {
    name: "Include events from objects it owns now",
  })
  fireEvent.click(include)
  expect(screen.queryByRole("cell", { name: "BackOff" })).toBeNull()
  expect(screen.getByRole("cell", { name: "Scaled" })).toBeTruthy()
  // The Object of its own row cannot be pressed.
  expect(
    screen.queryByRole("button", { name: "Open Deployment/deployments-1" }),
  ).toBeNull()
  fireEvent.click(include)

  fireEvent.click(button("Open Pod/web-1-a"))
  await waitFor(() => expect(screen.getByTitle("web-1-a").tagName).toBe("H2"))
  // The fake body's uid differs from the event target (pod-a). It is not written as an owner
  // reference.
  expect(
    await screen.findByText(
      "This Pod has a different UID from the one listed in the events of Deployment/deployments-1.",
    ),
  ).toBeTruthy()
  fireEvent.click(button("Back to Deployment/deployments-1"))
  await waitFor(() =>
    expect(screen.getByTitle("deployments-1").tagName).toBe("H2"),
  )
})

it("Warnings by reason in the Events list reads and groups only Warnings, and returning to List keeps the search", async () => {
  const { fake, selectors } = api()
  await openCluster(fake)
  fireEvent.click(button("Events"))
  await screen.findByRole("region", { name: "Events" })
  const box = () =>
    screen.getByRole<HTMLInputElement>("combobox", { name: "Search resources" })
  fireEvent.change(box(), { target: { value: "kind=Event reason=BackOff" } })
  await waitFor(() =>
    expect(screen.queryByRole("cell", { name: "Scaled" })).toBeNull(),
  )
  fireEvent.click(await screen.findByRole("button", { name: "View" }))
  fireEvent.click(
    await screen.findByRole("menuitemradio", { name: "Warnings by reason" }),
  )
  const table = await screen.findByRole("region", {
    name: "Warnings by reason",
  })
  expect(table.textContent).toContain("BackOff")
  expect(table.textContent).not.toContain("Scaled")
  expect(selectors).toEqual(["type=Warning"])
  // It is a view that does not refresh, so it shows the read time and not the count and row display
  // of the list behind.
  expect(screen.getByText(/^As of /)).toBeTruthy()
  expect(screen.queryByText(/\d items?$/, { selector: "span" })).toBeNull()
  expect(screen.queryByRole("button", { name: "Display" })).toBeNull()
  expect(screen.queryByText(/part of deployment/)).toBeNull()

  // Opening a row shows the message and target, and remaining Pods get the workload name.
  fireEvent.click(screen.getByRole("button", { name: "BackOff" }))
  expect(screen.getByText("BackOff happened")).toBeTruthy()
  expect(
    await screen.findByText(/part of deployment\/uid-of-body/),
  ).toBeTruthy()

  fireEvent.click(button("View"))
  fireEvent.click(await screen.findByRole("menuitemradio", { name: "List" }))
  await waitFor(() =>
    expect(
      screen.queryByRole("region", { name: "Warnings by reason" }),
    ).toBeNull(),
  )
  expect(box().value).toBe("kind=Event reason=BackOff")
  expect(screen.getByRole("cell", { name: "BackOff" })).toBeTruthy()
  expect(screen.queryByRole("cell", { name: "Scaled" })).toBeNull()
})

it("reports when the uid of an object opened from Warnings by reason differs from the event target", async () => {
  const { fake } = api()
  await openCluster(fake)
  fireEvent.click(button("Events"))
  fireEvent.click(await screen.findByRole("button", { name: "View" }))
  fireEvent.click(
    await screen.findByRole("menuitemradio", { name: "Warnings by reason" }),
  )
  fireEvent.click(await screen.findByRole("button", { name: "BackOff" }))
  fireEvent.click(button("Open Pod/web-1-a"))
  expect(
    await screen.findByText(
      "This Pod has a different UID from the one listed in Warnings by reason.",
    ),
  ).toBeTruthy()
})

it.each([
  // Up to Kubernetes 1.34, the kubelet writes the Node name as the uid of Node events.
  { kind: "Node", name: "node-1", uid: "node-1", annotations: {} },
  // Events of static Pods have the uid of the original Pod, not of the mirror on the API server.
  {
    kind: "Pod",
    name: "etcd-node-1",
    uid: "uid-static",
    annotations: { "kubernetes.io/config.mirror": "uid-static" },
  },
])(
  "opening $kind from Warnings by reason does not report when only the kubelet-written uid differs from the body",
  async ({ kind, name, uid, annotations }) => {
    const { fake } = api()
    const { getResource, readObjects } = fake
    fake.getResource = async (connectionId, target) => {
      const object = (await getResource(connectionId, target)) as {
        metadata: object
      }
      return {
        ...object,
        metadata: {
          ...object.metadata,
          labels: { probe: "loaded" },
          annotations,
        },
      }
    }
    const row = event(name, kind, uid, "Rebooted")
    const warning = {
      ...row,
      object: {
        ...row.object,
        involvedObject: {
          kind,
          name,
          uid,
          namespace: kind === "Pod" ? "kube-system" : undefined,
        },
      },
    }
    fake.readObjects = async (connectionId, target, options) => {
      const read = await readObjects(connectionId, target, options)
      return target.kind === "Event" && read.kind === "read"
        ? { ...read, table: { ...read.table, rows: [warning] } }
        : read
    }
    await openCluster(fake)
    fireEvent.click(button("Events"))
    fireEvent.click(await screen.findByRole("button", { name: "View" }))
    fireEvent.click(
      await screen.findByRole("menuitemradio", { name: "Warnings by reason" }),
    )
    fireEvent.click(await screen.findByRole("button", { name: "Rebooted" }))
    fireEvent.click(button(`Open ${kind}/${name}`))
    await waitFor(() => expect(screen.getByTitle(name).tagName).toBe("H2"))
    // Once the body is read, the labels appear in the overview.
    expect(await screen.findByText(/probe.*loaded/)).toBeTruthy()
    expect(screen.queryByText(/different UID/)).toBeNull()
  },
)
