import { expect, it } from "vitest"
import {
  defaultLocalPort,
  forwardBlock,
  forwardHost,
  forwardPortsOf,
  forwardUrl,
  parsePort,
  skippedPortsOf,
} from "@/domain/port-forward"
import { POD_KIND, SERVICE_KIND } from "@/domain/resource"

it("accepts only integers from 1 to 65535 as port numbers", () => {
  expect(parsePort(" 8080 ")).toBe(8080)
  expect(parsePort("65535")).toBe(65535)
  // Leading zeros are skipped and accepted as the same number.
  expect(parsePort("0080")).toBe(80)
  for (const text of ["", "0", "65536", "80.5", "-1", "http", "1e3"])
    expect(parsePort(text)).toBeNull()
})

it("the default local port is the same number from 1024 up, otherwise any free one", () => {
  expect(defaultLocalPort(8080)).toBe(8080)
  expect(defaultLocalPort(1024)).toBe(1024)
  expect(defaultLocalPort(1023)).toBeNull()
  expect(defaultLocalPort(80)).toBeNull()
})

it("the browser URL points to the local port on 127.0.0.1 with the chosen scheme", () => {
  expect(forwardUrl({ localPort: 18080 }, "http")).toBe(
    "http://127.0.0.1:18080",
  )
  expect(forwardUrl({ localPort: 8443 }, "https")).toBe(
    "https://127.0.0.1:8443",
  )
})

const service = (spec: object) => ({ kind: "Service", spec })
const target = { kind: "/Service", name: "api" }

it("shows Service TCP ports for Services and template ports for workloads, listing unforwardable ones separately", () => {
  const ports = [
    { name: "http", port: 80, targetPort: 8080 },
    { port: 53, protocol: "UDP" },
  ]
  const api = service({ selector: { app: "api" }, ports })
  expect(forwardPortsOf(SERVICE_KIND, api)).toEqual([
    { container: "", name: "http", port: 80 },
  ])
  expect(skippedPortsOf(SERVICE_KIND, api)).toEqual(["53/UDP"])
  const deployment = {
    kind: "Deployment",
    spec: {
      template: {
        spec: {
          containers: [
            {
              name: "app",
              ports: [
                { containerPort: 8080 },
                { containerPort: 9, protocol: "SCTP" },
              ],
            },
          ],
        },
      },
    },
  }
  const kind = { ...SERVICE_KIND, group: "apps", kind: "Deployment" }
  expect(forwardPortsOf(kind, deployment)).toEqual([
    { container: "app", name: "", port: 8080 },
  ])
  expect(skippedPortsOf(kind, deployment)).toEqual(["9/SCTP"])
  // Not read yet.
  expect(forwardPortsOf(kind, null)).toEqual([])
})

it("returns why it cannot forward for a Service whose Pod cannot be decided", () => {
  const block = (spec: object) => forwardBlock(SERVICE_KIND, service(spec))
  expect(block({ selector: { app: "api" } })).toBeNull()
  expect(block({ selector: {} })).toContain("no selector")
  expect(block({})).toContain("no selector")
  expect(block({ type: "ExternalName", selector: { app: "api" } })).toContain(
    "ExternalName",
  )
  expect(forwardBlock(POD_KIND, {})).toBeNull()
})

const hostOf = (
  name: string,
  context: string,
  { namespace = "default", server = "https://a", known = [] as string[] } = {},
) =>
  forwardHost(
    { target: { ...target, name }, namespace },
    { context, server },
    known.map((other) => ({ context, server: other })),
  )

it("the browser host name differs per target and environment, and is the same for the same input", () => {
  expect(hostOf("grafana", "staging")).toBe("grafana.staging.localhost")
  expect(
    forwardUrl({ localPort: 3000 }, "http", hostOf("grafana", "staging")),
  ).toBe("http://grafana.staging.localhost:3000")
  // Always distinct from the same name in another namespace.
  expect(hostOf("grafana", "staging", { namespace: "team-a" })).toBe(
    "grafana.team-a.staging.localhost",
  )

  const names = [
    "arn:aws:eks:ap-northeast-1:123456789012:cluster/staging",
    "arn:aws:eks:ap-northeast-1:123456789012:cluster-staging",
    "Staging",
    "sta_ging",
    "-",
    "x".repeat(80),
    `${"x".repeat(80)}y`,
  ].map((context) => hostOf("grafana", context))
  expect(new Set(names).size).toBe(names.length)
  for (const name of names)
    for (const label of name.split("."))
      expect(label).toMatch(/^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/)
  expect(hostOf("grafana", "Staging")).toBe(hostOf("grafana", "Staging"))
})

it("distinguishes names when a connection with the same context name but another API server is known", () => {
  const known = ["https://a", "https://b"]
  const a = hostOf("grafana", "staging", { server: "https://a", known })
  const b = hostOf("grafana", "staging", { server: "https://b", known })
  expect(a).toMatch(/^grafana\.staging-[a-z0-9]+\.localhost$/)
  expect(a).not.toBe(b)
})
