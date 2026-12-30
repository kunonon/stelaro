import { expect, it } from "vitest"
import { sendAlways } from "@/adapter/in/hooks/held-refusals"
import { readServiceBackend } from "@/adapter/in/hooks/service-backend"
import type { ResourceKind } from "@/domain/resource"
import { webhooksOf, webhookWarnings } from "@/domain/webhooks"

const SLICE: ResourceKind = {
  group: "discovery.k8s.io",
  version: "v1",
  plural: "endpointslices",
  kind: "EndpointSlice",
  namespaced: true,
  label: "EndpointSlice",
}

// Reads with the Service spec, choosing whether to reject the EndpointSlice
function backendOf(spec: object, slice: ResourceKind | null = SLICE) {
  const api = {
    readObject: async () => ({
      kind: "read",
      readAt: 1,
      object: { metadata: { name: "api", namespace: "shop" }, spec },
    }),
    readObjects: async (_id: string, kind: ResourceKind) =>
      kind.kind === "EndpointSlice"
        ? {
            kind: "refused",
            code: 403,
            error: "endpointslices is forbidden",
            retryable: false,
          }
        : {
            kind: "read",
            readAt: 1,
            table: {
              columns: ["Name", "Ready", "Status"],
              truncated: false,
              rows: [
                {
                  key: "api-0",
                  name: "api-0",
                  namespace: "shop",
                  cells: ["api-0", "0/1", "CrashLoopBackOff"],
                  object: {
                    metadata: { name: "api-0", uid: "p" },
                    status: { phase: "Running", podIP: "10.0.0.1" },
                  },
                },
              ],
            },
          },
  } as unknown as Parameters<typeof readServiceBackend>[0]
  return readServiceBackend(
    api,
    sendAlways,
    "c",
    { kind: slice, error: slice ? "" : "the list of kinds is not read yet" },
    { namespace: "shop", name: "api", port: 443 },
    { withPods: true },
  )
}

it("even if EndpointSlices are unreadable, shows Pods matching the selector and leaves Ready undetermined", async () => {
  const spec = { selector: { app: "api" }, ports: [{ port: 443 }] }
  for (const [slice, reason] of [
    [SLICE, "endpointslices is forbidden"],
    [null, "the list of kinds is not read yet"],
  ] as const) {
    const found = await backendOf(spec, slice)
    expect(found).toMatchObject({ state: "found", ready: null, reason })
    expect(found.endpoints?.backends).toMatchObject([
      {
        target: { name: "api-0" },
        podStatus: "CrashLoopBackOff 0/1",
        state: "Unknown",
      },
    ])
  }
})

it("for ExternalName and Services without ports, does not say there is no endpoint", async () => {
  const [hook] = webhooksOf({
    webhooks: [
      {
        name: "a.example.com",
        clientConfig: { service: { namespace: "shop", name: "api" } },
      },
    ],
  })
  for (const [spec, reason] of [
    [{ type: "ExternalName", externalName: "hook.example.com" }, "external"],
    [{ clusterIP: "None", selector: { app: "api" } }, "lists no ports"],
  ] as const) {
    const found = await backendOf(spec)
    expect(found).toMatchObject({ state: "found", ready: null })
    expect(found.reason).toContain(reason)
    expect(webhookWarnings(hook, found, {}).warnings).toEqual([])
  }
  expect(await backendOf({ ports: [{ port: 80 }] })).toMatchObject({
    state: "no-port",
    ready: 0,
  })
})
