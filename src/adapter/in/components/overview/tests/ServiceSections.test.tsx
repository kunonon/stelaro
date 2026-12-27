import { cleanup, fireEvent, render, screen } from "@testing-library/react"
import type { ComponentProps, ReactNode } from "react"
import { afterEach, expect, it, vi } from "vitest"
import { AppliedSection } from "@/adapter/in/components/overview/AppliedSection"
import { EndpointsSection } from "@/adapter/in/components/overview/EndpointsSection"
import { RoutesSection } from "@/adapter/in/components/overview/RoutesSection"
import { ServiceWorkloadsSection } from "@/adapter/in/components/overview/ServiceWorkloadsSection"
import { SectionStateContext } from "@/adapter/in/components/overview/section-state"
import type { RelatedRef } from "@/domain/resource"

afterEach(cleanup)

const open = vi.fn()
const openRelated = (target: RelatedRef) => () => open(target)
const text = () => document.body.textContent
const cells = (label: string) =>
  [...screen.getByRole("region", { name: label }).querySelectorAll("tr")].map(
    (row) =>
      [...row.querySelectorAll("th, td")].map((cell) => cell.textContent),
  )
const show = (section: ReactNode) => render(section)

const target = (kind: string, name: string): RelatedRef => ({
  group: "",
  kind,
  namespace: "shop",
  name,
})

const ENDPOINTS: ComponentProps<typeof EndpointsSection> = {
  ports: [
    {
      key: "80/TCP",
      port: {
        name: "web",
        port: 80,
        targetPort: 8080,
        protocol: "TCP",
        nodePort: null,
      },
      ready: "1 of 2",
      undeclared: true,
    },
  ],
  backends: [
    {
      key: "a",
      target: target("Pod", "a"),
      podStatus: "Running 1/1",
      state: "No matching port",
      addresses: ["10.0.0.1"],
      reasons: ["No container port named http (TCP)"],
    },
    {
      key: "ip",
      target: null,
      podStatus: "",
      state: "Ready",
      addresses: ["192.0.2.1:80"],
      reasons: [],
    },
  ],
  notes: ["This service has no selector"],
  summary: "1 ready",
  problem: "",
  external: null,
  query: "app=web",
  sliceError: "",
  podsError: "",
  loading: false,
  readAt: null,
  openRelated,
}

it("Endpoints shows per-port counts and per-endpoint state and reason, and details open from a Pod", () => {
  show(<EndpointsSection {...ENDPOINTS} />)
  expect(cells("Ports")).toEqual([
    ["Port", "Target port", "Protocol", "Ready"],
    [
      "80 web",
      "8080Port 8080 is not declared by any container",
      "TCP",
      "1 of 2",
    ],
  ])
  expect(cells("Backends").slice(1)).toEqual([
    [
      "a",
      "Running 1/1",
      "No matching port",
      "10.0.0.1",
      "No container port named http (TCP)",
    ],
    ["Not a pod", "—", "Ready", "192.0.2.1:80", ""],
  ])
  expect(text()).toContain("Selector: app=web")
  fireEvent.click(screen.getByRole("button", { name: "Open Pod/a" }))
  expect(open).toHaveBeenCalledWith(target("Pod", "a"))
})

it("shows the Node port column only when a port is assigned", () => {
  const [line] = ENDPOINTS.ports
  show(
    <EndpointsSection
      {...ENDPOINTS}
      ports={[{ ...line, port: { ...line.port, nodePort: 30080 } }]}
    />,
  )
  expect(cells("Ports").map((row) => row[3])).toEqual(["Node port", "30080"])
})

it("while reading, shows neither counts nor the text for none; for ExternalName shows only the external name", () => {
  const { rerender } = show(<EndpointsSection {...ENDPOINTS} loading />)
  expect(cells("Ports")[1][3]).toBe("…")
  expect(screen.queryByRole("region", { name: "Backends" })).toBeNull()
  expect(text()).not.toContain("no selector")
  rerender(<EndpointsSection {...ENDPOINTS} external="db.example" />)
  expect(text()).toContain("External name: db.example")
  expect(screen.queryByRole("table")).toBeNull()
})

it("when only one side cannot be read, shows the reason together with what was read", () => {
  show(
    <EndpointsSection
      {...ENDPOINTS}
      sliceError="slices are forbidden"
      podsError="pods are forbidden"
    />,
  )
  expect(text()).toContain(
    "Could not read EndpointSlices: slices are forbidden",
  )
  expect(text()).toContain("Could not read pods: pods are forbidden")
  expect(screen.getByRole("region", { name: "Ports" })).toBeTruthy()
})

it("Selected workloads shows workload and Pod counts and cautions, and says when the owner cannot be read", () => {
  show(
    <ServiceWorkloadsSection
      rows={[
        {
          key: "web",
          target: target("Deployment", "web"),
          pods: 2,
          facts: ["Port 8080 is declared"],
        },
      ]}
      cautions={["Port 8080 (TCP) is declared by one"]}
      summary="1"
      podsError=""
      loading={false}
      ownersError="forbidden"
      truncated={false}
      readAt={null}
      openRelated={openRelated}
    />,
  )
  expect(cells("Selected workloads")[1]).toEqual([
    "Deployment",
    "web",
    "2",
    "Port 8080 is declared",
  ])
  expect(text()).toContain("Port 8080 (TCP) is declared by one")
  expect(text()).toContain(
    "ReplicaSets are shown instead of their owners. Could not read ReplicaSets: forbidden",
  )
})

it("when Pods cannot be read, keeps that in Selected workloads and in the closed heading", () => {
  const workloads = (
    <ServiceWorkloadsSection
      rows={[]}
      cautions={[]}
      summary={undefined}
      podsError="forbidden"
      loading={false}
      ownersError=""
      truncated={false}
      readAt={null}
      openRelated={openRelated}
    />
  )
  show(workloads)
  expect(text()).toContain("Could not read pods: forbidden")
  expect(screen.queryByRole("table")).toBeNull()
  cleanup()

  show(
    <SectionStateContext
      value={{ isOpen: () => false, setOpen: () => {}, keepOpen: () => {} }}
    >
      {workloads}
      <EndpointsSection {...ENDPOINTS} summary="" podsError="forbidden" />
    </SectionStateContext>,
  )
  expect(text()).toBe("Selected workloadsCould not readEndpointsCould not read")
})

const route = {
  key: "0/0",
  kind: "path" as const,
  host: "shop.example",
  path: "/",
  pathType: "Prefix",
  namespace: "shop",
  target: null,
  backend: { service: "web", port: 80, resource: "" },
  status: { text: "2 of 3", problem: false },
}

const trace = vi.fn()

it("Routes rows show backend problems and undeterminable reasons, and a Service opens from Backend", () => {
  show(
    <RoutesSection
      rows={[
        route,
        {
          ...route,
          key: "1",
          status: { text: "Service not found", problem: true },
        },
        {
          ...route,
          key: "2",
          status: {
            text: "Cannot be determined",
            problem: false,
            reason: "forbidden",
          },
        },
        {
          ...route,
          key: "3",
          target: { scheme: "https", host: "shop.example", path: "/" },
          backend: { service: "", port: null, resource: "StorageBucket s" },
          status: null,
        },
        {
          ...route,
          key: "default",
          kind: "default",
          host: "",
          path: "",
          pathType: "",
        },
      ]}
      problem="1 route has a problem"
      note=""
      readAt={null}
      trace={trace}
      test={vi.fn()}
      openRelated={openRelated}
    />,
  )
  expect(cells("Routes")).toEqual([
    [
      "Host",
      "Path",
      "Path type",
      "Backend",
      "Ready endpoints",
      "Trace",
      "Test",
    ],
    ["shop.example", "/", "Prefix", "web:80", "2 of 3", "—", "—"],
    ["shop.example", "/", "Prefix", "web:80", "Service not found", "—", "—"],
    ["shop.example", "/", "Prefix", "web:80", "Cannot be determined", "—", "—"],
    ["shop.example", "/", "Prefix", "StorageBucket s", "—", "Trace…", "Test…"],
    ["Default backend", "—", "—", "web:80", "2 of 3", "—", "—"],
  ])
  fireEvent.click(
    screen.getAllByRole("button", { name: "Open Service/web" })[0],
  )
  expect(open).toHaveBeenLastCalledWith(target("Service", "web"))
  fireEvent.click(screen.getByRole("button", { name: "Trace shop.example/" }))
  expect(trace).toHaveBeenCalledWith({
    scheme: "https",
    host: "shop.example",
    path: "/",
  })
})

it("Applied to this workload does not claim there is none when some kinds are unreadable or cut off", () => {
  const props: ComponentProps<typeof AppliedSection> = {
    initiallyOpen: true,
    lines: [],
    autoscalers: null,
    unmatched: false,
    unread: ["Can't read Services: forbidden"],
    capped: [],
    loading: false,
    readAt: null,
    openRelated,
  }
  const none = "in this namespace applies"
  const { rerender } = show(<AppliedSection {...props} />)
  expect(text()).toContain("Can't read Services: forbidden")
  expect(text()).not.toContain(none)
  rerender(<AppliedSection {...props} unread={[]} loading />)
  expect(text()).not.toContain(none)
  rerender(<AppliedSection {...props} unread={[]} unmatched />)
  expect(text()).not.toContain(none)
  expect(text()).toContain("pod template is not in this resource")
  rerender(<AppliedSection {...props} unread={[]} />)
  expect(text()).toContain(none)
  rerender(
    <AppliedSection
      {...props}
      unread={[]}
      lines={[
        {
          key: "s",
          target: target("Service", "web"),
          why: "because",
          effect: "ClusterIP, port 80",
        },
      ]}
    />,
  )
  expect(cells("Applied to this workload")[1]).toEqual([
    "Service",
    "web",
    "ClusterIP, port 80",
    "because",
  ])
})
