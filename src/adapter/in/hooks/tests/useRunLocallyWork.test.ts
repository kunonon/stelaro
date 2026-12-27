import { act, cleanup, renderHook } from "@testing-library/react"
import { createElement, type ReactNode } from "react"
import { afterEach, expect, it, vi } from "vitest"
import type { DetailWorkContext } from "@/adapter/in/hooks/useDetailWorks"
import {
  PortForwardsContext,
  usePortForwards,
} from "@/adapter/in/hooks/usePortForwards"
import { useRunLocallyWork } from "@/adapter/in/hooks/useRunLocallyWork"
import { encodeText } from "@/domain/base64"
import type {
  ForwardRequest,
  PortForward,
  StartOutcome,
} from "@/domain/port-forward"
import type { ResourceRef } from "@/domain/resource"

afterEach(cleanup)

const service = (name: string, port: number) => ({
  metadata: { name },
  spec: { selector: { app: name }, ports: [{ port }] },
})
const SERVICES = [
  service("db", 5432),
  service("api", 8080),
  service("web", 8080),
]

const secretRef = (name: string, key: string) => ({
  name,
  valueFrom: { secretKeyRef: { name: "db", key } },
})
const deployment = {
  apiVersion: "apps/v1",
  kind: "Deployment",
  metadata: { name: "shop", namespace: "shop" },
  spec: {
    template: {
      spec: {
        initContainers: [{ name: "setup", env: [{ name: "A", value: "1" }] }],
        containers: [
          {
            name: "app",
            envFrom: [{ configMapRef: { name: "settings" } }],
            env: [
              secretRef("PASSWORD", "password"),
              secretRef("REMOTE", "remote"),
              { name: "URL", value: "postgres://app:$(PASSWORD)@db:5432" },
              { name: "WEB", value: "web:8080" },
            ],
          },
          { name: "proxy", env: [{ name: "B", value: "api:8080" }] },
        ],
      },
    },
  },
}

const running = (localPort: number, name: string): PortForward => ({
  id: localPort,
  connectionId: "c1",
  namespace: "shop",
  target: { kind: "/Service", name },
  pod: `${name}-0`,
  port: 9999,
  localPort,
  tcpConnections: 0,
  error: null,
  failures: 0,
  lastFailure: null,
})

function show(forwards: PortForward[] = []) {
  const api = {
    readObject: vi.fn(async (_: string, target: ResourceRef) =>
      target.kind.kind === "ConfigMap"
        ? {
            kind: "read" as const,
            readAt: 1,
            object: {
              data: { API: "http://api:8080", CACHE: "redis.data:6379" },
            },
          }
        : {
            kind: "refused" as const,
            code: 404,
            error: "not found",
            retryable: false,
          },
    ),
    readObjects: vi.fn(async () => ({
      kind: "read" as const,
      readAt: 1,
      table: {
        columns: [],
        truncated: false,
        rows: SERVICES.map((object) => ({
          key: object.metadata.name,
          name: object.metadata.name,
          namespace: "shop",
          cells: [],
          object,
        })),
      },
    })),
    readSecret: vi.fn(),
    getResource: vi.fn(
      async (): Promise<unknown> => ({
        data: {
          password: encodeText("p@ss"),
          remote: encodeText("http://token.internal/"),
        },
      }),
    ),
    startPortForward: vi.fn(
      async (
        connectionId: string,
        request: ForwardRequest,
      ): Promise<StartOutcome> => ({
        kind: "started",
        forward: { ...running(1, "x"), connectionId, ...request, localPort: 1 },
      }),
    ),
    stopPortForward: vi.fn(async () => {}),
  }
  const { result, rerender } = renderHook(
    ({ open }: { open: boolean }) => {
      const portForwards = usePortForwards(api, { openUrl: async () => {} })
      return useRunLocallyWork(
        {
          api,
          connectionId: "c1",
          target: {
            kind: {
              label: "Deployments",
              group: "apps",
              version: "v1",
              kind: "Deployment",
              plural: "deployments",
              namespaced: true,
            },
            namespace: "shop",
            name: "shop",
          },
          object: deployment,
          reconnects: 0,
          active: true,
          portForwards,
        } as unknown as DetailWorkContext,
        open,
      )
    },
    {
      initialProps: { open: true },
      wrapper: ({ children }: { children: ReactNode }) =>
        createElement(
          PortForwardsContext,
          { value: { forwards, error: "" } },
          children,
        ),
    },
  )
  const work = () => {
    if (!result.current) throw new Error("is not a workload")
    return result.current
  }
  return {
    api,
    work,
    settle: () => act(async () => {}),
    setOpen: (open: boolean) => act(async () => rerender({ open })),
    variable: (name: string) => {
      const found = work().variables.find((entry) => entry.name === name)
      if (!found) throw new Error(`${name} is missing`)
      return found
    },
  }
}

it("reads ConfigMaps and Services only once on open, not Secrets, and selects one container", async () => {
  const { api, work, settle, variable } = show()
  await settle()
  expect(work().containers.map(({ name }) => name)).toEqual([
    "app",
    "proxy",
    "setup",
  ])
  expect(work().container).toBe("app")
  expect(variable("API").waiting).toEqual(["svc/api:8080"])
  expect(work().forwards.map(({ name }) => name)).toEqual(["api", "db", "web"])
  expect(api.readObjects).toHaveBeenCalledOnce()
  // One ConfigMap and one Service in another namespace.
  expect(api.readObject).toHaveBeenCalledTimes(2)
  expect(api.getResource).not.toHaveBeenCalled()
  expect(api.readSecret).not.toHaveBeenCalled()

  act(() => work().onContainerChange("proxy"))
  expect(work().variables.map(({ name }) => name)).toEqual(["B"])
})

it("uses only the one revealed key and does not ask the API server about names in Secret values", async () => {
  const { api, work, settle, variable } = show()
  await settle()
  expect(variable("URL").reason).toBe("Reveal PASSWORD first")
  await act(async () => variable("PASSWORD").onReveal?.())
  expect(variable("PASSWORD").value).toBe("p@ss")
  expect(variable("URL").value).toBe("postgres://app:p@ss@db:5432")
  // Other keys of the same Secret stay masked.
  expect(variable("REMOTE").value).toBeNull()
  expect(work().file.text).not.toContain("token")

  const before = api.readObject.mock.calls.length
  await act(async () => variable("REMOTE").onReveal?.())
  await settle()
  expect(variable("REMOTE")).toMatchObject({
    value: "http://token.internal/",
    notes: [
      "Can't check token.internal: names from Secret values are not looked up in the cluster",
    ],
  })
  expect(api.readObject.mock.calls.length).toBe(before)
  expect(JSON.stringify(api.readObject.mock.calls)).not.toContain("token")
})

it("discards Secret values on close, and does not put responses arriving after close into the reopened screen", async () => {
  const { api, settle, setOpen, variable } = show()
  await settle()
  await act(async () => variable("PASSWORD").onReveal?.())
  expect(variable("PASSWORD").value).toBe("p@ss")

  let answer: (secret: unknown) => void = () => {}
  api.getResource.mockImplementationOnce(
    () => new Promise((resolve) => (answer = resolve)),
  )
  act(() => variable("REMOTE").onReveal?.())
  expect(variable("REMOTE").reading).toBe(true)
  await setOpen(false)
  await setOpen(true)
  await settle()
  expect(variable("PASSWORD").value).toBeNull()
  await act(async () => answer({ data: { remote: encodeText("late") } }))
  expect(variable("REMOTE")).toMatchObject({ value: null, reading: false })
})

it("shows the reason only on that variable for an unreadable key", async () => {
  const { api, settle, variable } = show()
  await settle()
  api.getResource.mockResolvedValueOnce({ data: {} })
  await act(async () => variable("PASSWORD").onReveal?.())
  expect(variable("PASSWORD").error).toBe("Secret/db has no key password")
  expect(variable("REMOTE").error).toBe("")
})

it("Forward all picks free ports for ports in use or overlapping within the set", async () => {
  const { api, work, settle } = show([running(5432, "other")])
  await settle()
  await act(async () => work().onForwardAll(work().forwards))
  expect(
    api.startPortForward.mock.calls.map(([, { target, localPort }]) => [
      target.name,
      localPort,
    ]),
  ).toEqual([
    ["api", 8080],
    ["db", null],
    ["web", null],
  ])
})
