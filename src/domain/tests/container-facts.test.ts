import { expect, it } from "vitest"
import { containerFactsOf } from "@/domain/container-facts"

const linesOf = (object: unknown, name: string, label: string) =>
  containerFactsOf(object)
    .get(name)
    ?.find((fact) => fact.label === label)?.lines

const withContainer = (
  container: object,
  spec: object = {},
  status: object = {},
) => ({
  apiVersion: "v1",
  kind: "Pod",
  metadata: { creationTimestamp: "2026-12-23T00:00:00Z" },
  spec: { containers: [{ name: "app", ...container }], ...spec },
  status,
})
const READY = {
  conditions: [
    {
      type: "PodScheduled",
      status: "True",
      lastTransitionTime: "2026-12-23T00:00:00Z",
    },
    {
      type: "Ready",
      status: "True",
      lastTransitionTime: "2026-12-23T00:00:40Z",
    },
  ],
  containerStatuses: [
    {
      name: "app",
      restartCount: 0,
      state: { running: { startedAt: "2026-12-23T00:00:02Z" } },
    },
  ],
}

it("computes the startup grace and adds the actual time without a judgment", () => {
  const object = withContainer(
    {
      startupProbe: {
        httpGet: { port: "http", path: "/up" },
        periodSeconds: 2,
        failureThreshold: 20,
      },
      livenessProbe: { tcpSocket: { port: 80 }, initialDelaySeconds: 5 },
    },
    {},
    READY,
  )
  expect(linesOf(object, "app", "Probes")).toEqual([
    "Startup: httpGet http://:http/up, initialDelaySeconds 0, periodSeconds 2, timeoutSeconds 1, successThreshold 1, failureThreshold 20",
    "Liveness: tcpSocket :80, initialDelaySeconds 5, periodSeconds 10, timeoutSeconds 1, successThreshold 1, failureThreshold 3",
    "Restarted if startup takes longer than about 40s",
    "Pod ready within 38s of this container's start",
  ])
})

it("without startup, computes from liveness; with only readiness, says it does not restart", () => {
  const liveness = {
    livenessProbe: { grpc: { port: 1 }, initialDelaySeconds: 5 },
  }
  expect(linesOf(withContainer(liveness), "app", "Probes")).toContain(
    "Restarted if startup takes longer than about 35s",
  )
  expect(
    linesOf(
      withContainer(liveness, { restartPolicy: "Never" }),
      "app",
      "Probes",
    ),
  ).toContain("Stopped if startup takes longer than about 35s")
  expect(
    linesOf(
      withContainer({ readinessProbe: { grpc: { port: 1 } } }),
      "app",
      "Probes",
    ),
  ).toContain("No probe restarts this container.")
  expect(linesOf(withContainer({}), "app", "Probes")).toEqual([
    "Not set. No probe restarts this container.",
  ])
})

it("for templates shows only probes, and ordinary init containers get no probe fields", () => {
  const facts = containerFactsOf({
    kind: "Deployment",
    spec: {
      template: {
        spec: {
          initContainers: [
            { name: "migrate" },
            {
              name: "proxy",
              restartPolicy: "Always",
              livenessProbe: { exec: {} },
            },
          ],
          containers: [{ name: "app" }],
        },
      },
    },
  })
  expect(
    [...facts].map(([name, items]) => [name, items.map(({ label }) => label)]),
  ).toEqual([
    ["migrate", []],
    ["proxy", ["Probes"]],
    ["app", ["Probes"]],
  ])
})

const user = (linux: object | undefined) => ({
  containerStatuses: [{ name: "app", ...(linux && { user: { linux } }) }],
})

it("adds to the run user whether set by container, Pod or neither, and the source of supplemental groups", () => {
  const object = withContainer(
    { securityContext: { runAsUser: 1234 } },
    {
      securityContext: {
        runAsUser: 1000,
        runAsGroup: 100,
        fsGroup: 2000,
        supplementalGroups: [3000],
      },
    },
    user({ uid: 1234, gid: 100, supplementalGroups: [100, 2000, 3000, 10] }),
  )
  expect(linesOf(object, "app", "Initial user")).toEqual([
    "UID 1234 (set on the container)",
    "GID 100 (set on the pod)",
    "Supplementary groups: 100 (primary group), 2000 (fsGroup), 3000 (supplementalGroups), 10 (not set in the manifest)",
  ])
  expect(
    linesOf(
      withContainer({}, {}, user({ uid: 0, gid: 0 })),
      "app",
      "Initial user",
    ),
  ).toEqual([
    "UID 0 (not set in the manifest)",
    "GID 0 (not set in the manifest)",
  ])
})

it("when status lacks it, shows only the manifest setting and says the actual value cannot be decided", () => {
  const object = withContainer(
    { securityContext: { runAsUser: 0 } },
    {},
    user(undefined),
  )
  expect(linesOf(object, "app", "Initial user")).toEqual([
    "UID 0 (set on the container)",
    "GID not set in the manifest",
    "The status does not report the user, so the actual user can't be determined.",
  ])
})
