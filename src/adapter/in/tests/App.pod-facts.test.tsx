import {
  cleanup,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react"
import { afterEach, expect, it, vi } from "vitest"
import {
  canOnlyRead,
  fakeApi,
  openCluster,
  openPod,
} from "@/adapter/in/tests/fake-cluster-api"
import type { ClusterApi } from "@/port/cluster-api"

vi.mock("@/adapter/in/ui/terminal", () => import("@/adapter/in/tests/fake-ui"))
vi.mock(
  "@/adapter/in/ui/code-editor",
  () => import("@/adapter/in/tests/fake-ui"),
)

afterEach(cleanup)

// Opens a Pod with requests and limits that became Ready in 18 seconds.
async function openRunningPod(
  writable = false,
  prepare?: (api: ClusterApi) => void,
) {
  const fake = fakeApi()
  const resources = {
    requests: { cpu: "20m", memory: "16Mi" },
    limits: { cpu: "100m", memory: "32Mi" },
  }
  const base = fake.api.getResource
  const body: typeof base = async (...args) => {
    const object = (await base(...args)) as { metadata: object }
    return {
      ...object,
      metadata: {
        ...object.metadata,
        creationTimestamp: "2026-12-23T00:00:00Z",
      },
      spec: {
        serviceAccountName: "orders",
        containers: [
          {
            name: "app",
            image: "a:1",
            resources,
            livenessProbe: { tcpSocket: { port: 80 } },
          },
        ],
      },
      status: {
        phase: "Running",
        qosClass: "Burstable",
        conditions: [
          {
            type: "PodScheduled",
            status: "True",
            lastTransitionTime: "2026-12-23T00:00:01Z",
          },
          {
            type: "Ready",
            status: "True",
            lastTransitionTime: "2026-12-23T00:00:18Z",
          },
        ],
        containerStatuses: [
          {
            name: "app",
            restartCount: 0,
            state: { running: { startedAt: "2026-12-23T00:00:05Z" } },
            resources,
            user: { linux: { uid: 0, gid: 0, supplementalGroups: [0] } },
          },
        ],
      },
    }
  }
  fake.api.getResource = body
  fake.api.readObject = async (connectionId, target) => ({
    kind: "read",
    readAt: Date.now(),
    object:
      target.kind.kind === "ServiceAccount"
        ? {
            metadata: {
              annotations: {
                "eks.amazonaws.com/role-arn": "arn:aws:iam::1:role/a",
              },
            },
          }
        : await body(connectionId, target),
  })
  const change = fake.api.changeObject
  fake.api.changeObject = async (...args) => {
    resources.limits.cpu = "150m"
    return change(...args)
  }
  prepare?.(fake.api)
  await openCluster(fake.api, undefined, undefined, { writable })
  await openPod()
  return fake
}

it("shows the startup timeline, probes and first user, and cloud identity each in its place", async () => {
  await openRunningPod()
  const startup = await screen.findByRole("button", { name: "Startup" })
  expect(startup.getAttribute("aria-expanded")).toBe("false")
  expect(screen.getByText("Ready after 18s")).toBeTruthy()
  fireEvent.click(startup)
  expect(
    screen.getByRole("img", {
      name: "Start: app: from 1s to 5s after the pod was created",
    }),
  ).toBeTruthy()

  fireEvent.click(screen.getByRole("button", { name: "app" }))
  expect(
    screen.getByText("Restarted if startup takes longer than about 30s"),
  ).toBeTruthy()
  expect(
    screen.getByText("Pod ready within 13s of this container's start"),
  ).toBeTruthy()
  expect(screen.getByText("UID 0 (not set in the manifest)")).toBeTruthy()
  expect(
    await screen.findByText(/^The pod has no role\. The setting is added only/),
  ).toBeTruthy()
})

it("opens Resize from Resources, sends only changed values and shows the result on the original screen", async () => {
  const { changed } = await openRunningPod(true)
  const opener = await screen.findByRole("button", { name: "Resize…" })
  opener.focus()
  fireEvent.click(opener)
  const input = await screen.findByRole("textbox", { name: "CPU limits" })
  fireEvent.change(input, { target: { value: "150m" } })
  const notes = screen.getByRole("list", {
    name: "What happens to app",
  })
  expect(within(notes).getByText(/^Container app keeps running\./)).toBeTruthy()
  // Shows the current value too while keeping the typed one.
  expect(screen.getByText(/^Current: /)).toBeTruthy()
  // Enter while typing does not send. jsdom does not send a form on Enter, so also check there is
  // no form.
  expect(input.closest("form")).toBeNull()
  fireEvent.keyDown(input, { key: "Enter" })
  expect(changed).toHaveLength(0)
  fireEvent.click(screen.getByRole("button", { name: "Resize pod" }))
  await screen.findByText("Resized")
  expect(changed).toEqual([
    {
      target: expect.objectContaining({
        uid: "uid-of-body",
        resourceVersion: "7",
      }),
      change: expect.objectContaining({ subresource: "resize" }),
    },
  ])
  expect(screen.queryByRole("textbox", { name: "CPU limits" })).toBeNull()
  // Return focus to the button that opened it.
  await waitFor(() =>
    expect(document.activeElement?.textContent).toBe("Resize…"),
  )
})

it("when Read-only, Resize cannot be pressed", async () => {
  await openRunningPod()
  const opener = await screen.findByRole("button", { name: "Resize…" })
  expect(opener.getAttribute("aria-disabled")).toBe("true")
})

it("without permission to change pods/resize, Resize is disabled with a reason", async () => {
  await openRunningPod(true, canOnlyRead)
  await waitFor(() => {
    const opener = screen.getByRole("button", { name: "Resize…" })
    expect(opener.getAttribute("aria-disabled")).toBe("true")
    expect(
      document.getElementById(opener.getAttribute("aria-describedby") ?? "")
        ?.textContent,
    ).toContain("not allowed to patch pods/resize in")
  })
})
