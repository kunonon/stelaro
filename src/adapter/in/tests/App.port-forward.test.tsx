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
  openCluster,
} from "@/adapter/in/tests/fake-cluster-api"
import { fakeDesktopApi } from "@/adapter/in/tests/fake-desktop-api"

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

const button = (name: string | RegExp) => screen.getByRole("button", { name })
const TARGET = { kind: "/Service", name: "services-1" }

// A cluster whose body has added forwardable ports and environment variables pointing to Services.
function withPorts() {
  const fake = fakeApi()
  const base = fake.api.getResource
  fake.api.getResource = async (connectionId, target) => {
    const object = (await base(connectionId, target)) as object
    if (target.kind.kind === "Service")
      return {
        ...object,
        spec: { selector: { app: "web" }, ports: [{ port: 3000 }] },
      }
    if (target.kind.kind === "Deployment")
      return {
        ...object,
        spec: {
          selector: { matchLabels: { app: "web" } },
          template: {
            spec: {
              containers: [
                { name: "app", env: [{ name: "API", value: "api:8080" }] },
              ],
            },
          },
        },
      }
    return object
  }
  fake.api.readObjects = async (_connectionId, kind) => ({
    kind: "read",
    readAt: 0,
    table: {
      columns: [],
      truncated: false,
      rows:
        kind.kind === "Service"
          ? [
              {
                key: "api",
                name: "api",
                namespace: "kube-system",
                cells: [],
                object: {
                  metadata: { name: "api" },
                  spec: { selector: { app: "api" }, ports: [{ port: 8080 }] },
                },
              },
            ]
          : [],
    },
  })
  return fake
}

it("starts from a Service's Ports and saves, and can start again from the status bar after stopping", async () => {
  const { api, portForwards } = withPorts()
  const { store, saved } = fakeSettings()
  const { desktop, opened } = fakeDesktopApi()
  await openCluster(api, store, desktop, { writable: false })
  fireEvent.click(button("Services"))
  fireEvent.click(await screen.findByRole("cell", { name: "services-1" }))
  fireEvent.click(await screen.findByRole("tab", { name: "Ports" }))
  fireEvent.click(button("Forward port 3000"))
  const list = await screen.findByRole("list", { name: "Port forwards" })
  expect(list.textContent).toContain(
    "127.0.0.1:3000 → svc/services-1:3000 via services-1-0",
  )
  const [[, request]] = portForwards.started as [[string, object]]
  expect(request).toMatchObject({ target: TARGET, port: 3000, localPort: 3000 })

  // Can open even under names that differ per environment.
  fireEvent.click(button("Open in browser 127.0.0.1:3000"))
  fireEvent.click(
    await screen.findByRole("menuitem", {
      name: /^http:\/\/services-1\..*\.localhost:3000$/,
    }),
  )
  await waitFor(() => expect(opened).toHaveLength(1))

  // On saving, it appears under Saved and goes into forwards in settings.
  fireEvent.click(button("Save svc/services-1:3000 on local port 3000"))
  const rows = await screen.findByRole("list", { name: "Saved port forwards" })
  expect(rows.textContent).toContain("Running on 127.0.0.1:3000")
  await waitFor(() =>
    expect(saved[saved.length - 1]?.clusters[0]?.forwards).toEqual([request]),
  )

  // Even after stopping all, the entry point stays if there is something saved.
  fireEvent.click(within(list).getByRole("button", { name: /^Stop/ }))
  fireEvent.click(
    await screen.findByRole("button", { name: "1 saved forward" }),
  )
  const popup = await screen.findByRole("dialog", { name: "Port forwards" })
  expect(popup.textContent).toContain("No port forwards")
  fireEvent.click(
    within(popup).getByRole("button", {
      name: /^Start svc\/services-1:3000 in dev, namespace /,
    }),
  )
  await waitFor(() => expect(portForwards.started).toHaveLength(2))
  expect(portForwards.started[1]).toEqual(["c1", request])
})

it("Run locally in Actions forwards to the Services env vars point to and copies the replaced values as .env", async () => {
  const { api, portForwards } = withPorts()
  const { desktop, clipboard } = fakeDesktopApi()
  await openCluster(api, undefined, desktop, { writable: false })
  fireEvent.click(button("Deployments"))
  fireEvent.click(await screen.findByRole("cell", { name: "deployments-1" }))
  await screen.findByRole("tab", { name: "Ports" })
  await chooseAction("Run locally…")

  const variables = await screen.findByRole("list", { name: "Variables" })
  expect(variables.textContent).toContain("No forward yet to svc/api:8080")
  const forward = button("Forward svc/api:8080")
  act(() => forward.focus())
  fireEvent.click(forward)
  await screen.findByText("Locally:")
  expect(variables.textContent).toContain("127.0.0.1:8080")
  expect(portForwards.started).toHaveLength(1)
  // The pressed button disappears, so keep focus on the same row.
  const services = screen.getByRole("list", { name: "Services to forward" })
  expect(document.activeElement).toBe(within(services).getByRole("listitem"))

  fireEvent.click(button("Copy as .env"))
  await waitFor(() => expect(clipboard.text).toBe("API=127.0.0.1:8080\n"))
})

it("while waiting for the start response, shows the pressed row as starting and does not send twice", async () => {
  const { api } = withPorts()
  let fail = () => {}
  const start = vi.spyOn(api, "startPortForward").mockImplementation(
    () =>
      new Promise((_, reject) => {
        fail = () => reject("no ready pod")
      }),
  )
  await openCluster(api)
  fireEvent.click(button("Services"))
  fireEvent.click(await screen.findByRole("cell", { name: "services-1" }))
  fireEvent.click(await screen.findByRole("tab", { name: "Ports" }))
  const forward = button("Forward port 3000")
  fireEvent.click(forward)
  const row = within(forward.closest("li") as HTMLElement)
  await row.findByText("Starting…")
  expect(forward.getAttribute("aria-disabled")).toBe("true")
  fireEvent.click(forward)
  expect(start).toHaveBeenCalledTimes(1)
  // On failure it is replaced by the reason, and the same button retries.
  await act(async () => fail())
  expect(row.queryByText("Starting…")).toBeNull()
  expect(row.getByRole("alert").textContent).toBe("No ready pod")
  fireEvent.click(forward)
  expect(start).toHaveBeenCalledTimes(2)
})
