import {
  cleanup,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react"
import { afterEach, expect, it, vi } from "vitest"
import {
  item,
  runningPod,
  service,
  sliceKind,
  traceCluster,
} from "@/adapter/in/hooks/tests/trace-cluster"
import {
  chooseAction,
  fakeApi,
  openCluster,
} from "@/adapter/in/tests/fake-cluster-api"
import { GATEWAY_KINDS } from "@/domain/gateway-api"

vi.mock("@/adapter/in/ui/terminal", () => import("@/adapter/in/tests/fake-ui"))
vi.mock(
  "@/adapter/in/ui/code-editor",
  () => import("@/adapter/in/tests/fake-ui"),
)
afterEach(cleanup)

const HOST = "shop.example.com"
const web = runningPod("default/web-0", { app: "web" }, "10.0.0.2")
const INGRESS_SPEC = {
  rules: [
    {
      host: HOST,
      http: {
        paths: [
          {
            path: "/cart",
            pathType: "Prefix",
            backend: { service: { name: "web", port: { number: 80 } } },
          },
        ],
      },
    },
  ],
}
const ROUTE_SPEC = {
  hostnames: [HOST],
  parentRefs: [{ name: "edge" }],
  rules: [{ backendRefs: [{ name: "web", port: 80 }] }],
}

// A cluster with all the objects along the path. The body of an opened object is the same per kind.
function traceApi() {
  const { api } = fakeApi()
  const { api: reads, sent } = traceCluster([
    web,
    ...service(
      "default/web",
      {
        clusterIP: "10.43.0.5",
        selector: { app: "web" },
        ports: [{ port: 80, targetPort: 8080 }],
      },
      [web],
    ),
    item("Ingress", "default/shop", { spec: INGRESS_SPEC }),
    item("HTTPRoute", "default/shop", { spec: ROUTE_SPEC }),
    item("Gateway", "default/edge", {
      spec: { listeners: [{ name: "http", port: 80, protocol: "HTTP" }] },
    }),
  ])
  Object.assign(api, reads)
  const { listKinds, getResource } = api
  api.listKinds = async (...args) => {
    const found = await listKinds(...args)
    return {
      ...found,
      kinds: [
        ...found.kinds,
        ...[...GATEWAY_KINDS, sliceKind].map((kind) => ({
          ...kind,
          shortNames: [],
        })),
      ],
    }
  }
  const bodies: Record<string, object> = {
    Pod: { spec: web.spec, status: web.status },
    Ingress: { spec: INGRESS_SPEC },
    HTTPRoute: { spec: ROUTE_SPEC },
  }
  api.getResource = async (...args) => {
    const body = (await getResource(...args)) as { metadata: object }
    return {
      ...body,
      metadata: { ...body.metadata, namespace: "default" },
      ...bodies[args[1].kind.kind],
    }
  }
  return { api, sent }
}

const button = (name: string | RegExp) => screen.getByRole("button", { name })
const states = (label: string) =>
  within(screen.getByRole("list", { name: label }))
    .getAllByRole("listitem")
    .filter(({ parentElement }) => parentElement?.tagName === "OL")
    .map((row) => row.firstElementChild?.textContent)

it("even in a Read-only tab, can trace a destination from a Pod; pasted credentials and query are kept nowhere", async () => {
  const { api, sent } = traceApi()
  await openCluster(api, undefined, undefined, { writable: false })
  fireEvent.click(screen.getByRole("cell", { name: "pods-1" }))
  await screen.findByText("Running")
  await chooseAction("Trace connection…")
  const input = screen.getByRole<HTMLInputElement>("textbox", {
    name: "Destination",
  })
  screen.getByRole("heading", { name: "From the configuration" })
  const before = sent.length
  fireEvent.change(input, {
    target: { value: "http://user:s3cret@web/path?token=s3cret" },
  })
  // Nothing is read until pressed.
  expect(sent).toHaveLength(before)
  fireEvent.click(button("Trace"))
  await screen.findByRole("list", { name: "Trace connection" })
  expect(states("Trace connection")).toEqual([
    "NameOK",
    "Service portOK",
    "EndpointsOK",
    "Network policyOK",
  ])
  expect(input.value).toBe("http://web")
  expect(document.body.innerHTML).not.toContain("s3cret")
  expect(sent.join(" ")).not.toContain("s3cret")
  screen.getByText(/does not mean the connection works/)
  // After rewriting, it is clear that the result is for the previous destination.
  fireEvent.change(input, { target: { value: "http://api" } })
  screen.getByText(/The destination above was changed after this/)
  fireEvent.click(button("Trace"))
  await screen.findByText("Broken: Name.")
  // Reopening leaves neither the input nor the previous result.
  fireEvent.click(button(/^Back/))
  await chooseAction("Trace connection…")
  expect(
    screen.getByRole<HTMLInputElement>("textbox", { name: "Destination" })
      .value,
  ).toBe("")
  expect(screen.queryByText("Broken: Name.")).toBeNull()
  expect(screen.queryByText(/was changed after this/)).toBeNull()
})

it("for a destination without a port or an unreadable one, shows a reason without reading", async () => {
  const { api, sent } = traceApi()
  await openCluster(api)
  fireEvent.click(screen.getByRole("cell", { name: "pods-1" }))
  await screen.findByText("Running")
  await chooseAction("Trace connection…")
  const before = sent.length
  const input = screen.getByRole("textbox", { name: "Destination" })
  fireEvent.change(input, { target: { value: "web" } })
  fireEvent.click(button("Trace"))
  screen.getByText(/^Add the port/)
  fireEvent.change(input, { target: { value: "dial tcp: no such host" } })
  fireEvent.click(button("Trace"))
  screen.getByText(/^Enter one address/)
  expect(sent).toHaveLength(before)
})

it("opens Trace URL from the map ⋯ and reads when pressed", async () => {
  const { api, sent } = traceApi()
  await openCluster(api)
  fireEvent.click(button("Cluster Map"))
  const map = await screen.findByRole("region", { name: "Cluster Map" })
  fireEvent.click(within(map).getByRole("button", { name: "More" }))
  fireEvent.click(await screen.findByRole("menuitem", { name: "Trace URL…" }))
  const pane = within(await screen.findByRole("dialog", { name: "Trace URL" }))
  const before = sent.length
  fireEvent.change(pane.getByRole("textbox", { name: "URL" }), {
    target: { value: `http://user:s3cret@${HOST}/cart/1?s3cret` },
  })
  expect(sent).toHaveLength(before)
  fireEvent.click(pane.getByRole("button", { name: "Trace" }))
  // There are two entry points, Ingress and Gateway.
  await pane.findByText(/^2 entry points could receive this URL/)
  expect(states("Ingress without a class")).toEqual([
    // Whether an Ingress without a class is accepted depends on the controller.
    "RuleCannot tell",
    "Service portOK",
    "EndpointsOK",
  ])
  pane.getByText("Whether this address leads to this cluster is not checked.")
  expect(document.body.innerHTML).not.toContain("s3cret")
})

it.each([
  ["Ingress", `Trace ${HOST}/cart`, `http://${HOST}/cart`],
  ["HTTPRoute", `Trace ${HOST}/ through edge`, `${HOST}/`],
])(
  "Trace on a %s path row opens with the URL filled in and reads at once",
  async (kind, name, url) => {
    const { api } = traceApi()
    await openCluster(api)
    fireEvent.click(button("Published Hosts"))
    fireEvent.click(
      await screen.findByRole("button", { name: `Open ${kind} default/shop` }),
    )
    fireEvent.click(await screen.findByRole("button", { name }))
    const pane = within(
      await screen.findByRole("dialog", { name: "Trace URL" }),
    )
    expect(
      pane.getByRole<HTMLInputElement>("textbox", { name: "URL" }).value,
    ).toBe(url)
    await waitFor(() => pane.getAllByText("Service port"))
  },
)

it("closing details while trying asks, and closing also stops the command in the container", async () => {
  const { api } = traceApi()
  const { getResource } = api
  api.getResource = async (...args) => ({
    ...((await getResource(...args)) as object),
    status: {
      phase: "Running",
      containerStatuses: [{ name: "app", state: { running: {} } }],
    },
  })
  const testConnection = vi.fn<typeof api.testConnection>(
    () => new Promise(() => {}),
  )
  api.testConnection = testConnection
  await openCluster(api)
  fireEvent.click(screen.getByRole("cell", { name: "pods-1" }))
  await screen.findByText("Running")
  await chooseAction("Trace connection…")
  fireEvent.change(screen.getByRole("textbox", { name: "Service" }), {
    target: { value: "web.default" },
  })
  fireEvent.click(button("Show test"))
  fireEvent.click(
    await screen.findByRole("button", { name: /^Run \d checks$/ }),
  )
  screen.getByText(/^0 of \d$/)
  fireEvent.click(button("Close"))
  screen.getByText(/The connection test is running in the container/)
  expect(testConnection.mock.calls[0][4].aborted).toBe(false)
  const buttons = screen.getAllByRole("button", { name: "Close" })
  fireEvent.click(buttons[buttons.length - 1])
  await waitFor(() =>
    expect(testConnection.mock.calls[0][4].aborted).toBe(true),
  )
})

it.each([
  ["Ingress", `Test ${HOST}/cart`],
  ["HTTPRoute", `Test ${HOST}/ through edge`],
])(
  "Test on a %s path row opens the try screen without sending",
  async (kind, name) => {
    const { api } = traceApi()
    const testRoute = vi.fn(api.testRoute)
    api.testRoute = testRoute
    await openCluster(api)
    fireEvent.click(button("Published Hosts"))
    fireEvent.click(
      await screen.findByRole("button", { name: `Open ${kind} default/shop` }),
    )
    fireEvent.click(await screen.findByRole("button", { name }))
    expect(
      (await screen.findByRole<HTMLInputElement>("textbox", { name: "Host" }))
        .value,
    ).toBe(HOST)
    expect(testRoute).not.toHaveBeenCalled()
  },
)
