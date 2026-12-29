import { expect, it } from "vitest"
import { podFreshness, podsFreshness } from "@/domain/config-freshness"
import { lastWriteOf } from "@/domain/managed-fields"
import { referencesOf } from "@/domain/references"

const at = (seconds: number) =>
  new Date(Date.UTC(2026, 11, 1, 0, 0, seconds)).toISOString()

const config = (
  created: number,
  writes: [field: string, seconds: number, manager?: string][] = [],
) => ({
  metadata: {
    creationTimestamp: at(created),
    managedFields: writes.map(([field, seconds, manager = "kubectl"]) => ({
      manager,
      time: at(seconds),
      fieldsV1: { [field]: {} },
    })),
  },
})

it.each([
  ["f:data"],
  ["f:binaryData"],
  // Writing stringData with server-side apply leaves no f:data.
  ["f:stringData"],
])("treats a record with %s as a write of values", (field) => {
  expect(lastWriteOf(config(0, [[field, 60]]))).toEqual({
    time: at(60),
    manager: "kubectl",
    recorded: true,
  })
})

it("does not count records without values; uses the creation time if creation is later", () => {
  expect(
    lastWriteOf(
      config(0, [
        ["f:data", 60, "helm"],
        ["f:metadata", 90, "labeler"],
      ]),
    ),
  ).toMatchObject({ time: at(60), manager: "helm" })
  expect(lastWriteOf(config(0))).toMatchObject({ time: at(0), recorded: false })
  expect(lastWriteOf(config(120, [["f:data", 60]]))?.time).toBe(at(120))
  expect(lastWriteOf({})).toBeNull()
})

const env = { envFrom: [{ configMapRef: { name: "conf" } }] }
const mount = (subPath?: string) => ({
  volumeMounts: [{ name: "conf", ...(subPath && { subPath }) }],
})
function pod(
  containers: Record<string, object>,
  starts: Record<string, number | null>,
  init: Record<string, object> = {},
) {
  const named = (specs: Record<string, object>) =>
    Object.entries(specs).map(([name, spec]) => ({ name, ...spec }))
  return {
    apiVersion: "v1",
    kind: "Pod",
    metadata: { name: "web" },
    spec: {
      initContainers: named(init),
      containers: named(containers),
      volumes: [{ name: "conf", configMap: { name: "conf" } }],
    },
    status: {
      containerStatuses: Object.entries(starts).map(([name, seconds]) => ({
        name,
        state:
          seconds === null
            ? { waiting: {} }
            : { running: { startedAt: at(seconds) } },
      })),
    },
  }
}
const usesOf = (object: unknown) =>
  referencesOf(object).filter(({ kind }) => kind === "ConfigMap")
const lines = (object: unknown, source: unknown) =>
  podFreshness(usesOf(object), object, source).map(({ text, stale }) =>
    stale ? `! ${text}` : text,
  )

it.each([
  [0, ["! Started before the last write"]],
  [54, ["! Started before the last write"]],
  // The margin allowing for rounding to seconds and clock skew.
  [55, ["Can't tell: written within seconds of the container start"]],
  [65, ["Can't tell: written within seconds of the container start"]],
  [66, ["Started after the last write"]],
  [null, ["Can't tell: the container is not running"]],
])(
  "an environment variable with the start at %s seconds and the write at 60 seconds gives %j",
  (started, expected) => {
    expect(
      lines(pod({ app: env }, { app: started }), config(0, [["f:data", 60]])),
    ).toEqual(expected)
  },
)

it("without a write record, decides only when creation is after the start", () => {
  expect(lines(pod({ app: env }, { app: 0 }), config(60))).toEqual([
    "! Started before the last write",
  ])
  expect(lines(pod({ app: env }, { app: 60 }), config(0))).toEqual([
    "Can't tell: no write time recorded",
  ])
})

it("compares subPath, not normal volumes, and does not decide for finished init containers", () => {
  const source = config(0, [["f:data", 60]])
  const mixed = pod(
    { app: mount("app.conf"), side: mount(), worker: env },
    { app: 0, side: 0, worker: 90 },
    { setup: mount() },
  )
  expect(lines(mixed, source)).toEqual([
    "! Started before the last write (app)",
    "Started after the last write (worker)",
    "Can't tell: the container is not running (setup)",
    "Not compared (volume)",
  ])
  expect(lines(pod({ app: mount() }, { app: 0 }), source)).toEqual([
    "Not compared (volume)",
  ])
})

it("for a workload, groups by Pod count and separately counts Pods whose owner cannot be confirmed", () => {
  const source = config(0, [["f:data", 60]])
  const of = (started: number | null) => pod({ app: env }, { app: started })
  const target = { kind: "ConfigMap", name: "conf" } as const
  const count = (owned: unknown[], unowned: unknown[] = []) =>
    podsFreshness(target, usesOf(of(0)), { owned, unowned }, source).map(
      ({ text }) => text,
    )
  expect(count([of(0), of(0), of(90)])).toEqual([
    "2 of 3 pods started before the last write",
  ])
  expect(count([of(0), of(60)])).toEqual([
    "1 of 2 pods started before the last write",
    "Can't tell for 1 pod: written within seconds of the container start",
  ])
  expect(count([], [of(0), of(0), of(0)])).toEqual([
    "Can't tell for 3 pods: could not check whether this workload owns them",
  ])
  // Containers not running and Pods not using this ConfigMap are not counted.
  expect(count([of(null), pod({ app: {} }, { app: 0 })])).toEqual([
    "No running pods to compare",
  ])
  // Compares only the containers of the given usage.
  const two = pod({ app: env, side: mount("a") }, { app: 0, side: 90 })
  const side = usesOf(two).filter(({ container }) => container?.name === "side")
  expect(podsFreshness(target, side, { owned: [two] }, source)).toEqual([
    { text: "0 of 1 pod started before the last write", stale: false },
  ])
  // A volume-only usage is not mixed with the Pod's environment variables.
  expect(
    podsFreshness(
      target,
      usesOf(pod({ app: mount() }, {})),
      { owned: [of(0)] },
      source,
    ),
  ).toEqual([{ text: "Not compared (volume)", stale: false }])
})
