import { expect, it } from "vitest"
import {
  isResizeChanged,
  isResizeStale,
  type ResizeEdits,
  resizeBlocker,
  resizeChange,
  resizeContainers,
  resizeHeading,
  resizeLine,
  resizeNotes,
  resizeNotice,
  resizeProblems,
  resizeState,
} from "@/domain/pod-resize"

const RESOURCES = {
  requests: { cpu: "20m", memory: "16Mi" },
  limits: { cpu: "100m", memory: "32Mi" },
}
const pod = (
  container: object = {},
  status: object = {},
  spec: object = {},
  metadata: object = {},
) => ({
  metadata: { generation: 2, ...metadata },
  spec: {
    containers: [{ name: "app", resources: RESOURCES, ...container }],
    ...spec,
  },
  status: {
    phase: "Running",
    qosClass: "Burstable",
    observedGeneration: 2,
    containerStatuses: [
      { name: "app", state: { running: {} }, resources: RESOURCES },
    ],
    ...status,
  },
})
const texts = (object: unknown, edits: ResizeEdits) =>
  resizeProblems(object, edits).map(({ text }) => text)
const notes = (object: unknown, edits: ResizeEdits, used = new Map()) =>
  resizeNotes(object, edits, used).map(({ text }) => text)

it("only continuously running containers and sidecars can be changed", () => {
  const object = pod(
    {},
    {},
    {
      initContainers: [
        { name: "migrate" },
        { name: "proxy", restartPolicy: "Always" },
      ],
    },
  )
  expect(
    resizeContainers(object).map(({ name, sidecar }) => [name, sidecar]),
  ).toEqual([
    ["app", false],
    ["proxy", true],
  ])
})

it("sends only changed values to the resize subresource as strategic", () => {
  const object = pod(
    {},
    {},
    {
      initContainers: [
        { name: "proxy", restartPolicy: "Always", resources: RESOURCES },
      ],
    },
  )
  const edits = {
    app: { "limits.cpu": "150m", "requests.cpu": "0.02" },
    proxy: { "requests.memory": " 20Mi " },
  }
  expect(resizeChange(object, edits)).toEqual({
    subresource: "resize",
    patch: {
      type: "strategic",
      body: {
        spec: {
          containers: [{ name: "app", resources: { limits: { cpu: "150m" } } }],
          initContainers: [
            { name: "proxy", resources: { requests: { memory: "20Mi" } } },
          ],
        },
      },
    },
  })
  // Differences in notation alone are not counted as changes.
  expect(isResizeChanged(object, { app: { "limits.cpu": "0.1" } })).toBe(false)
})

it("rejects unreadable quantities, removed values and requests exceeding limits", () => {
  expect(texts(pod(), { app: { "limits.cpu": "lots" } })).toEqual([
    "CPU limits must be a quantity, such as 500m.",
  ])
  expect(texts(pod(), { app: { "limits.memory": "-1Mi" } })).toEqual([
    "Memory limits must be a quantity, such as 256Mi.",
  ])
  expect(texts(pod(), { app: { "limits.cpu": "" } })).toEqual([
    "CPU limits can't be removed from a running pod.",
  ])
  expect(texts(pod(), { app: { "requests.cpu": "200m" } })).toEqual([
    "CPU requests can't be higher than CPU limits.",
  ])
  expect(texts(pod(), { app: { "requests.cpu": "50m" } })).toEqual([])
})

it("rejects values changing the QoS class, leaving it to the API server when the current class cannot be computed correctly", () => {
  const guaranteed = {
    app: { "requests.cpu": "0.1", "requests.memory": "32Mi" },
  }
  const message =
    "These values change the QoS class from Burstable to Guaranteed. The cluster rejects a resize that changes it."
  expect(texts(pod(), guaranteed)).toEqual([message])
  expect(texts(pod({}, { qosClass: undefined }), guaranteed)).toEqual([])
  expect(texts(pod({}, {}, { resources: {} }), guaranteed)).toEqual([])

  const equal = {
    requests: { cpu: "1", memory: "1Gi" },
    limits: { cpu: "1", memory: "1Gi" },
  }
  const fixed = pod({ resources: equal }, { qosClass: "Guaranteed" })
  expect(texts(fixed, { app: { "limits.cpu": "2" } })[0]).toContain(
    "from Guaranteed to Burstable",
  )
  expect(
    texts(fixed, { app: { "limits.cpu": "2", "requests.cpu": "2000m" } }),
  ).toEqual([])

  const none = pod({ resources: {} }, { qosClass: "BestEffort" })
  expect(texts(none, { app: { "limits.cpu": "1" } })[0]).toContain(
    "from BestEffort to Burstable",
  )
  // limits on only one container does not make it Guaranteed.
  const two = pod(
    { resources: equal },
    {},
    {
      containers: [{ name: "app", resources: equal }, { name: "side" }],
    },
  )
  expect(texts(two, { app: { "limits.cpu": "2" } })).toEqual([])
})

it("tells from resizePolicy that only this Pod changes and whether it restarts", () => {
  const owner = {
    ownerReferences: [
      {
        controller: true,
        apiVersion: "apps/v1",
        kind: "ReplicaSet",
        name: "web-1",
        uid: "u",
      },
    ],
  }
  const object = pod(
    {
      resizePolicy: [
        { resourceName: "cpu", restartPolicy: "NotRequired" },
        { resourceName: "memory", restartPolicy: "RestartContainer" },
      ],
    },
    {},
    {},
    owner,
  )
  expect(notes(object, { app: { "limits.memory": "64Mi" } })).toEqual([
    "Only this pod changes. A pod that replaces it uses the values of ReplicaSet web-1 again.",
    "Container app restarts. Its resize policy for memory is RestartContainer.",
  ])
  expect(
    notes(object, {
      app: { "limits.cpu": "150m", "requests.cpu": "30m" },
    }).slice(1),
  ).toEqual([
    "Container app keeps running. The application may not use the new limit until it restarts.",
    "Autoscalers use requests. One of them can react to this change, or set other values.",
  ])
})

it("when lowering memory limits, compares with current usage and says it may not proceed", () => {
  const edits = { app: { "limits.memory": "20Mi" } }
  expect(notes(pod(), edits, new Map([["app", 40 * 1024 * 1024]]))[2]).toBe(
    "Container app uses 40Mi of memory, which is more than the new limit. The resize can stay in progress until the usage goes down.",
  )
  expect(notes(pod(), edits)[2]).toContain("If container app uses more memory")
  expect(notes(pod(), { app: { "limits.memory": "64Mi" } })).toHaveLength(2)
})

it("considers it stale if a value being changed was changed elsewhere after being shown", () => {
  const now = pod({
    resources: {
      requests: RESOURCES.requests,
      limits: { cpu: "300m", memory: "32Mi" },
    },
  })
  expect(isResizeStale(pod(), now, { app: { "limits.cpu": "150m" } })).toBe(
    true,
  )
  // Changes in untouched values and notation alone do not stop it.
  expect(isResizeStale(pod(), now, { app: { "limits.memory": "64Mi" } })).toBe(
    false,
  )
  const rewritten = pod({
    resources: { ...RESOURCES, limits: { cpu: "0.1", memory: "32Mi" } },
  })
  expect(
    isResizeStale(pod(), rewritten, { app: { "limits.cpu": "150m" } }),
  ).toBe(false)
})

it("returns the reason for Pods that cannot be changed", () => {
  expect(resizeBlocker(pod())).toBeNull()
  expect(resizeBlocker(pod({}, { phase: "Succeeded" }))).toBe(
    "The pod has finished",
  )
  expect(resizeBlocker(pod({}, {}, {}, { deletionTimestamp: "x" }))).toBe(
    "The pod is being deleted",
  )
  expect(
    resizeBlocker(
      pod({}, {}, {}, { annotations: { "kubernetes.io/config.mirror": "x" } }),
    ),
  ).toBe("The kubelet manages this pod from a file on the node")
  expect(resizeBlocker(pod({}, {}, { os: { name: "windows" } }))).toBe(
    "Windows pods can't be resized",
  )
})

// The form the development cluster (k3s 1.37) returned.
const condition = (type: string, more: object = {}) => ({
  conditions: [{ type, status: "True", ...more }],
})
const other = {
  containerStatuses: [
    {
      name: "app",
      state: { running: {} },
      resources: {
        requests: { cpu: "0.02", memory: "16Mi" },
        limits: { cpu: "50m" },
      },
    },
  ],
}

it("distinguishes Deferred, Infeasible, in progress and applied from the Pod state", () => {
  expect(resizeLine(pod())).toEqual({ tone: "done", text: "Resized" })
  expect(
    resizeLine(
      pod(
        {},
        condition("PodResizePending", {
          reason: "Deferred",
          message: "Node didn't have enough resource: cpu",
        }),
      ),
    ),
  ).toEqual({
    tone: "progress",
    text: "Deferred: the node has no room for the new values now",
    detail: "Node didn't have enough resource: cpu",
  })
  expect(
    resizeLine(pod({}, condition("PodResizePending", { reason: "Infeasible" })))
      .tone,
  ).toBe("failed")
  expect(
    resizeLine(
      pod(
        {},
        condition("PodResizeInProgress", {
          reason: "Error",
          message: "cannot decrease memory limits",
        }),
      ),
    ),
  ).toEqual({
    tone: "progress",
    text: "Resize in progress",
    detail: "cannot decrease memory limits",
  })
  // The spec and actual just differ, and the kubelet has not reported anything yet.
  expect(resizeLine(pod({}, other)).text).toBe(
    "The new requests and limits are not in use yet",
  )
  // A change the kubelet has not seen yet is not called done.
  expect(resizeLine(pod({}, {}, {}, { generation: 3 })).tone).toBe("progress")
  expect(resizeLine(pod({}, { phase: "Failed" })).tone).toBe("note")
  // Someone else changed it again after sending.
  const edits = { app: { "limits.cpu": "150m" } }
  expect(resizeLine(pod(), pod(), edits)).toEqual({
    tone: "note",
    text: "The requests or limits were changed again after this resize",
  })
})

it("without observedGeneration, does not treat the same Condition as before sending as the result", () => {
  const report = (message: string) =>
    pod(
      {},
      {
        observedGeneration: undefined,
        ...condition("PodResizePending", { reason: "Infeasible", message }),
      },
    )
  expect(resizeLine(report("cpu: 9"), report("cpu: 9"))).toEqual({
    tone: "progress",
    text: "The new requests and limits are not in use yet",
  })
  expect(resizeLine(report("cpu: 8"), report("cpu: 9")).tone).toBe("failed")
  const done = pod({}, { observedGeneration: undefined })
  expect(resizeLine(done, report("cpu: 9")).tone).toBe("done")
  expect(resizeLine(done, done).tone).toBe("done")
})

it("keeps the full reason out of the heading, and treats only Infeasible as a problem", () => {
  const pending = (reason: string) =>
    pod({}, condition("PodResizePending", { reason, message: "Node is full" }))
  expect(resizeHeading(pending("Infeasible"))).toEqual({
    problem: "Resize infeasible",
  })
  expect(resizeHeading(pending("Deferred"))).toEqual({
    summary: "Deferred: the node has no room for the new values now",
  })
  expect(resizeHeading(pod())).toEqual({})
})

it("returns only values in effect that differ, not counting notation-only differences or non-running containers", () => {
  expect([...resizeState(pod({}, other)).inUse]).toEqual([
    ["app", { "limits.cpu": "50m", "limits.memory": "not set" }],
  ])
  const waiting = pod(
    {},
    {
      containerStatuses: [{ name: "app", state: { waiting: {} } }],
    },
  )
  expect(resizeState(waiting)).toEqual({
    phase: "settled",
    message: "",
    inUse: new Map(),
  })
  const stopped = pod(
    {},
    {
      containerStatuses: [
        { name: "app", state: { terminated: {} }, resources: {} },
      ],
    },
  )
  expect(resizeState(stopped).inUse.size).toBe(0)
  expect(resizeNotice(pod())).toBeNull()
  expect(resizeNotice(pod({}, other))).toBe(
    "The new requests and limits are not in use yet.",
  )
})
