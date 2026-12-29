import { cleanup, fireEvent, render, screen } from "@testing-library/react"
import { expect, it, vi } from "vitest"
import { RelayLines } from "@/adapter/in/components/RelayLines"
import { RelayTool } from "@/adapter/in/components/tools/RelayTool"
import { ConnectionTestSection } from "@/adapter/in/components/works/ConnectionTestSection"
import { RouteTestWork } from "@/adapter/in/components/works/RouteTestWork"
import type { ConnectionTest } from "@/adapter/in/hooks/useConnectionTest"
import type { RelayEntry, Relays } from "@/adapter/in/hooks/useRelays"
import type { RouteTestWork as RouteWork } from "@/adapter/in/hooks/useRouteTestWork"
import type { TestRow } from "@/domain/test-row"

const row = (change: Partial<TestRow>): TestRow => ({
  key: "resolve",
  step: "Resolve the name",
  to: "web.shop.svc",
  state: "waiting",
  result: "",
  ms: null,
  evidence: [],
  ...change,
})

const test: ConnectionTest = {
  service: "web",
  onServiceChange: vi.fn(),
  problem: "",
  onFind: vi.fn(),
  finding: false,
  error: "",
  plan: {
    title: "Service shop/web",
    ports: [
      {
        name: "http",
        port: 80,
        targetPort: 8080,
        protocol: "TCP",
        nodePort: null,
      },
    ],
    port: 80,
    onPortChange: vi.fn(),
    containers: ["app"],
    container: "app",
    onContainerChange: vi.fn(),
    checks: [
      {
        key: "resolve",
        step: "Resolve the name",
        to: "web.shop.svc",
        check: { kind: "resolve", host: "web.shop.svc" },
        command: "getent hosts web.shop.svc",
      },
    ],
    notes: [],
  },
  rows: null,
  progress: null,
  stopping: false,
  blocked: null,
  readOnly: false,
  onRun: vi.fn(),
  onStop: vi.fn(),
  discard: vi.fn(),
}
const isBlocked = (name: string) =>
  screen.getByRole("button", { name }).getAttribute("aria-disabled") === "true"

it("shows the command to be run first and cannot run it while Read-only", () => {
  render(<ConnectionTestSection test={test} />)
  screen.getByText("getent hosts web.shop.svc")
  fireEvent.click(screen.getByRole("button", { name: "Run 1 check" }))
  expect(test.onRun).toHaveBeenCalledTimes(1)
  cleanup()
  render(<ConnectionTestSection test={{ ...test, readOnly: true }} />)
  expect(isBlocked("Run 1 check")).toBe(true)
})

it("shows progress and Stop while running, and moves focus from Stop to the heading when done", () => {
  const running = {
    ...test,
    blocked: "The test is running",
    progress: { done: 0, total: 1 },
    rows: [row({ state: "running" })],
  }
  const { rerender } = render(<ConnectionTestSection test={running} />)
  expect(isBlocked("Run 1 check")).toBe(true)
  screen.getByText("0 of 1")
  screen.getByRole("button", { name: "Stop" }).focus()
  rerender(
    <ConnectionTestSection
      test={{
        ...test,
        rows: [
          row({ state: "failed", result: "Refused", ms: 0, evidence: ["x"] }),
        ],
      }}
    />,
  )
  expect(document.activeElement?.textContent).toBe("Test from this pod")
  screen.getByText("Refused")
  screen.getByText("<10 ms")
  screen.getByRole("button", { name: "Run again" })
})

const route: RouteWork = {
  title: "Test route",
  dirty: false,
  discard: vi.fn(),
  reading: false,
  scheme: "https",
  onSchemeChange: vi.fn(),
  host: "shop.example.com",
  onHostChange: vi.fn(),
  path: "/",
  onPathChange: vi.fn(),
  address: "192.0.2.7",
  addresses: ["192.0.2.7"],
  onAddressChange: vi.fn(),
  port: "443",
  onPortChange: vi.fn(),
  pods: [],
  pod: "",
  onPodChange: vi.fn(),
  notes: [],
  plan: [
    {
      key: "entry",
      request: "GET https://shop.example.com/",
      to: "192.0.2.7:443, from this computer",
    },
  ],
  rows: null,
  answers: [],
  certificate: null,
  sending: false,
  blocked: null,
  onSend: vi.fn(),
  onCancel: vi.fn(),
}

it("shows the request before sending it, then the masked headers and why the certificate is not trusted", () => {
  const { rerender } = render(<RouteTestWork work={route} />)
  screen.getByText("GET https://shop.example.com/")
  fireEvent.click(screen.getByRole("button", { name: "Send 1 request" }))
  expect(route.onSend).toHaveBeenCalledTimes(1)
  rerender(
    <RouteTestWork
      work={{
        ...route,
        rows: [row({ state: "ok", result: "200 OK", ms: 12 })],
        answers: [
          {
            key: "entry",
            title: "Through the entry point",
            headers: [
              { name: "server", value: "nginx" },
              { name: "set-cookie", value: null },
            ],
          },
        ],
        certificate: {
          info: {
            subject: "CN=default",
            issuer: "CN=default",
            dnsNames: ["default.local"],
            ipAddresses: [],
            notBefore: "2026-01-01T00:00:00Z",
            notAfter: "2027-01-01T00:00:00Z",
          },
          problem: { cause: { kind: "unknownIssuer" }, message: "x" },
        },
      }}
    />,
  )
  screen.getByText(/Not trusted by this computer. It is self-signed/)
  screen.getByText("default.local")
  fireEvent.click(
    screen.getByRole("button", {
      name: "Response headers: Through the entry point",
    }),
  )
  screen.getByText("nginx")
  screen.getByText("Hidden")
})

const entry: RelayEntry = {
  id: "1",
  namespace: "shop",
  name: "relay-1",
  uid: "j",
  holdId: 1,
  host: "db.internal",
  port: 5432,
  goneAt: 0,
  state: "starting",
  waiting: "ImagePullBackOff: not found",
  error: "",
  portInUse: false,
  pod: null,
  forwardId: null,
  localPort: null,
}
const relays = (change: Partial<RelayEntry>): Relays => ({
  relays: [{ ...entry, ...change }],
  start: vi.fn(),
  stop: vi.fn(),
  onFreePort: vi.fn(),
  dismiss: vi.fn(),
})
const lines = (value: Relays) => (
  <div role="tabpanel" tabIndex={-1}>
    <RelayLines relays={value} connection="dev" lockOf={() => null} />
  </div>
)

it("a relay row shows the wait reason, how to connect and the name of the Job left when it could not be deleted", () => {
  const { rerender } = render(lines(relays({})))
  screen.getByText("ImagePullBackOff: not found")
  const ready = relays({ state: "ready", waiting: "", localPort: 15432 })
  rerender(lines(ready))
  screen.getByText(/127\.0\.0\.1:15432 reaches db\.internal:5432/)
  fireEvent.click(
    screen.getByRole("button", { name: "Stop the relay to db.internal" }),
  )
  expect(ready.stop).toHaveBeenCalledWith("1")
  rerender(lines(relays({ state: "stopping", waiting: "" })))
  expect(isBlocked("Stop the relay to db.internal")).toBe(true)
  rerender(lines(relays({ state: "left", waiting: "", error: "forbidden" })))
  screen.getByText(/Could not confirm that Job relay-1 .* was deleted/)
  // Focus is not left without a place when deletion finishes and the row is gone
  screen
    .getByRole("button", { name: "Delete the relay to db.internal" })
    .focus()
  rerender(lines({ ...ready, relays: [] }))
  expect(document.activeElement).toBe(screen.getByRole("tabpanel"))
})

it("the relay tool shows the Job to be created and cannot be pressed while something is missing or during creation", () => {
  const onStart = vi.fn()
  const tool = (change: Partial<Parameters<typeof RelayTool>[0]>) => (
    <RelayTool
      fields={{
        host: "db.internal",
        port: "5432",
        localPort: "",
        namespace: "shop",
        image: "socat",
        hours: 1,
      }}
      onChange={vi.fn()}
      connection="dev"
      problem=""
      manifest="kind: Job"
      blocked={null}
      creating={false}
      error=""
      onStart={onStart}
      {...change}
    />
  )
  const name = "Create the Job and forward"
  const { rerender } = render(tool({}))
  screen.getByText("kind: Job")
  fireEvent.click(screen.getByRole("button", { name }))
  expect(onStart).toHaveBeenCalledTimes(1)
  rerender(tool({ creating: true }))
  expect(isBlocked(name)).toBe(true)
  screen.getByText("Creating the Job…")
  rerender(tool({ problem: "Enter a namespace.", manifest: "" }))
  expect(isBlocked(name)).toBe(true)
})
