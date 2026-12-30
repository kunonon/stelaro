import { cleanup, renderHook } from "@testing-library/react"
import { afterEach, expect, it } from "vitest"
import type { DetailContext } from "@/adapter/in/hooks/useDetailSections"
import { useGatewayStatus } from "@/adapter/in/hooks/useGatewayStatus"
import { GATEWAY_KINDS } from "@/domain/gateway-api"
import type { ResourceKind } from "@/domain/resource"

afterEach(cleanup)

const [HTTP_ROUTE, , GATEWAY, LISTENER_SET] = GATEWAY_KINDS

const statusOf = (kind: ResourceKind, spec: object, status: object = {}) =>
  renderHook(() =>
    useGatewayStatus({
      target: { kind, namespace: "shop", name: "web" },
      object: {
        kind: kind.kind,
        metadata: { name: "web", namespace: "shop", uid: "u1", generation: 2 },
        spec,
        status,
      },
    } as unknown as DetailContext),
  ).result.current

const PARENT = { name: "gw", namespace: "infra" }
const condition = (
  type: string,
  status: string,
  reason: string,
  rest = {},
) => ({
  type,
  status,
  reason,
  ...rest,
})

it("shows the reason per parent, parents with no status, and rows not yet evaluated", () => {
  const value = statusOf(
    HTTP_ROUTE,
    {
      hostnames: ["shop.example.com"],
      parentRefs: [PARENT, { name: "edge", sectionName: "https" }],
    },
    {
      parents: [
        {
          parentRef: PARENT,
          conditions: [
            condition("Accepted", "False", "NotAllowedByListeners", {
              message: "no listener allows this route",
              observedGeneration: 1,
            }),
          ],
        },
      ],
    },
  )
  expect(value?.listeners).toBeNull()
  expect(value?.parents).toMatchObject({
    problem: "1 parent has a problem",
    note: "",
    refs: [],
    rows: [
      {
        problem: true,
        reasons: [
          "NotAllowedByListeners: no listener allows this route",
          "Not evaluated yet for the latest change",
        ],
        target: { scheme: null, host: "shop.example.com", path: "/" },
      },
      { problem: false, reasons: ["No status reported for this parent"] },
    ],
  })
})

it("shows only that no controller has written a status when status is empty", () => {
  expect(statusOf(HTTP_ROUTE, { parentRefs: [PARENT] })?.parents).toMatchObject(
    {
      note: "No controller has reported status",
      problem: "",
      rows: [{ accepted: null, resolvedRefs: null, reasons: [] }],
    },
  )
  expect(
    statusOf(GATEWAY, {
      listeners: [{ name: "http", port: 80, protocol: "HTTP" }],
    })?.listeners,
  ).toMatchObject({
    note: "No controller has reported status",
    rows: [{ attached: null, reasons: [] }],
  })
})

it("decides whether a listener is working from Programmed, and shows only the reasons for other abnormal Conditions", () => {
  const listenersOf = (...conditions: unknown[][]) =>
    statusOf(
      GATEWAY,
      {
        listeners: conditions.map((_, at) => ({
          name: `l${at}`,
          port: 80 + at,
          protocol: "HTTP",
        })),
      },
      {
        listeners: conditions.map((conditions, at) => ({
          name: `l${at}`,
          attachedRoutes: 1,
          conditions,
        })),
      },
    )?.listeners
  const invalidKinds = condition("ResolvedRefs", "False", "InvalidRouteKinds")
  expect(
    listenersOf(
      [condition("Programmed", "True", "Programmed"), invalidKinds],
      [
        condition("Accepted", "True", "Accepted"),
        condition("Programmed", "False", "Invalid"),
      ],
      // A controller that does not write Programmed.
      [condition("Accepted", "False", "PortUnavailable")],
      [condition("Accepted", "True", "Accepted"), invalidKinds],
      [invalidKinds],
    ),
  ).toMatchObject({
    problem: "3 listeners have a problem",
    rows: [
      { problem: false, reasons: ["InvalidRouteKinds"] },
      { problem: true, reasons: ["Invalid"] },
      { problem: true, reasons: ["PortUnavailable"] },
      { problem: false, reasons: ["InvalidRouteKinds"] },
      { problem: true, reasons: ["InvalidRouteKinds"] },
    ],
  })
})

it("lists references to other namespaces only for RefNotPermitted", () => {
  const refs = (reason: string) =>
    statusOf(
      HTTP_ROUTE,
      {
        parentRefs: [PARENT],
        rules: [
          {
            backendRefs: [
              { name: "api", namespace: "backend" },
              { name: "web" },
            ],
          },
        ],
      },
      {
        parents: [
          {
            parentRef: PARENT,
            conditions: [condition("ResolvedRefs", "False", reason)],
          },
        ],
      },
    )?.parents?.refs.map(({ namespace, name }) => `${namespace}/${name}`)
  expect(refs("RefNotPermitted")).toEqual(["backend/api"])
  expect(refs("BackendNotFound")).toEqual([])
})

it("shows the listener table for a ListenerSet too, and identifies CRDs shaped like a Route by group", () => {
  const listeners = [{ name: "web", port: 443, protocol: "HTTPS" }]
  expect(
    statusOf(
      LISTENER_SET,
      { listeners },
      {
        listeners: [
          {
            name: "web",
            attachedRoutes: 3,
            conditions: [condition("Conflicted", "True", "HostnameConflict")],
          },
        ],
      },
    )?.listeners,
  ).toMatchObject({
    problem: "1 listener has a problem",
    rows: [{ attached: 3, problem: true, reasons: ["HostnameConflict"] }],
  })
  expect(
    statusOf({ ...HTTP_ROUTE, kind: "TLSRoute" }, { parentRefs: [PARENT] })
      ?.parents?.rows,
  ).toHaveLength(1)
  expect(
    statusOf(
      { ...HTTP_ROUTE, group: "policy.linkerd.io" },
      { parentRefs: [PARENT] },
    ),
  ).toBeNull()
})
