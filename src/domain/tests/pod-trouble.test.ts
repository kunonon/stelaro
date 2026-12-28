import { describe, expect, it } from "vitest"
import {
  isPodNotReady,
  podReason,
  podTrouble,
  WARNING_LIMIT,
} from "@/domain/pod-trouble"
import type { ResourceTable } from "@/domain/resource"

type Json = Record<string, unknown>

const SCHEDULED = { type: "PodScheduled", status: "True" }
const NOT_READY = {
  type: "Ready",
  status: "False",
  reason: "ContainersNotReady",
  message: "containers with unready status: [app]",
}

// A not-ready Pod. By default, placement is decided.
const pod = ({
  status = {},
  spec = {},
  metadata = {},
}: {
  status?: Json
  spec?: Json
  metadata?: Json
} = {}) => ({
  metadata,
  spec: { nodeName: "n1", containers: [{ name: "app" }], ...spec },
  status: { phase: "Running", conditions: [SCHEDULED, NOT_READY], ...status },
})

const container = (state: Json, more: Json = {}) => ({
  name: "app",
  ready: false,
  state,
  lastState: {},
  ...more,
})

const ended = (more: Json) => ({
  terminated: {
    startedAt: "2026-12-22T01:00:00Z",
    finishedAt: "2026-12-22T01:00:12Z",
    ...more,
  },
})

type Event = [
  lastSeen: string,
  reason: string,
  message: string,
  subobject?: string,
  type?: string,
]

// The events table the API server returns. The target container (Subobject) is in a -o wide column.
const eventsOf = (...events: Event[]): ResourceTable => ({
  columns: ["Last Seen", "Type", "Reason", "Object", "Message"],
  wideColumns: ["Subobject", "Source"],
  rows: events.map(
    ([lastSeen, reason, message, subobject = "", type = "Warning"], at) => ({
      key: `e${at}`,
      name: `e${at}`,
      namespace: "shop",
      cells: [lastSeen, type, reason, "pod/web", message],
      wideCells: [subobject, "kubelet, n1"],
    }),
  ),
  truncated: false,
})

const NO_EVENTS = eventsOf()
const APP = "spec.containers{app}"

describe("conditions for showing the section", () => {
  it("not shown for ready, successfully finished or terminating Pods", () => {
    const ready = { conditions: [SCHEDULED, { type: "Ready", status: "True" }] }
    const completed = {
      phase: "Succeeded",
      conditions: [
        SCHEDULED,
        { type: "Ready", status: "False", reason: "PodCompleted" },
      ],
    }
    for (const target of [
      pod({ status: ready }),
      pod({ status: completed }),
      pod({ metadata: { deletionTimestamp: "2026-12-22T01:00:00Z" } }),
      null,
    ]) {
      expect(isPodNotReady(target)).toBe(false)
      expect(podReason(target)).toBeNull()
      expect(podTrouble(target, NO_EVENTS, "")).toBeNull()
    }
    expect(isPodNotReady(pod())).toBe(true)
  })

  it("shown for a Pod without Ready yet too, without claiming there is a reason", () => {
    const target = pod({ status: { phase: "Pending", conditions: [] } })
    expect(podReason(target)).toEqual({
      summary: "Pending",
      detail: "",
      source: "Pod status",
      health: "progressing",
    })
    expect(podTrouble(target, NO_EVENTS, "")).toMatchObject({
      facts: [],
      containers: [],
      noReason: true,
    })
  })
})

describe("containers", () => {
  it("shows an OOMKilled run with exit code, reason and time, and shows the previous run as Last exit only if the container is not terminated now", () => {
    const run = {
      exit: "Exit code 137 (OOMKilled)",
      times: {
        startedAt: "2026-12-22T01:00:00Z",
        finishedAt: "2026-12-22T01:00:12Z",
      },
      message: "",
    }
    const killed = ended({ exitCode: 137, reason: "OOMKilled" })
    const waiting = pod({
      status: {
        containerStatuses: [
          container(
            {
              waiting: { reason: "CrashLoopBackOff", message: "back-off 10s" },
            },
            { lastState: killed },
          ),
        ],
      },
    })
    expect(podReason(waiting)).toEqual({
      summary: "CrashLoopBackOff in container app",
      detail: "Exit code 137 (OOMKilled), ran for 12s",
      source: "container status",
      health: "failing",
    })
    expect(podTrouble(waiting, NO_EVENTS, "")?.containers).toEqual([
      {
        name: "app",
        role: "container",
        state: "Waiting (CrashLoopBackOff)",
        health: "failing",
        message: "back-off 10s",
        running: false,
        startedAt: "",
        run: null,
        lastRun: run,
        probes: [],
      },
    ])
    // Right after stopping, both state and lastState have the finished run.
    const stopped = pod({
      status: {
        containerStatuses: [container(killed, { lastState: killed })],
      },
    })
    expect(podReason(stopped)?.summary).toBe("OOMKilled in container app")
    expect(podTrouble(stopped, NO_EVENTS, "")?.containers[0]).toMatchObject({
      state: "Terminated",
      run,
      lastRun: null,
    })
  })

  it("does not call exit code 137 out of memory unless the reason is OOMKilled", () => {
    const reasonOf = (terminated: Json) =>
      podReason(
        pod({ status: { containerStatuses: [container(ended(terminated))] } }),
      )
    expect(reasonOf({ exitCode: 137, reason: "Error" })).toEqual({
      summary: "Error in container app",
      detail: "Exit code 137 (Error), ran for 12s",
      source: "container status",
      health: "failing",
    })
    // Without a reason, uses the same form as kubectl.
    expect(reasonOf({ exitCode: 137 })).toEqual({
      summary: "ExitCode:137 in container app",
      detail: "Exit code 137, ran for 12s",
      source: "container status",
      health: "failing",
    })
    expect(reasonOf({ exitCode: 137, signal: 9 })).toEqual({
      summary: "Signal:9 in container app",
      detail: "Exit code 137, signal 9, ran for 12s",
      source: "container status",
      health: "failing",
    })
  })

  it("makes no duration from the 1970 start time of a container that failed to start", () => {
    const target = pod({
      status: {
        containerStatuses: [
          container(
            ended({
              startedAt: "1970-01-01T00:00:00Z",
              exitCode: 128,
              reason: "StartError",
              message: "exec: /nope: not found\n",
            }),
          ),
        ],
      },
    })
    expect(podReason(target)?.detail).toBe("Exit code 128 (StartError)")
    expect(podTrouble(target, NO_EVENTS, "")?.containers[0].run).toEqual({
      exit: "Exit code 128 (StartError)",
      times: { startedAt: "", finishedAt: "2026-12-22T01:00:12Z" },
      message: "exec: /nope: not found",
    })
  })

  it("does not treat startup as a failure, or say there is no reason even without a reason message", () => {
    const target = pod({
      status: {
        phase: "Pending",
        containerStatuses: [
          container({ waiting: { reason: "ContainerCreating" } }),
        ],
      },
    })
    expect(podReason(target)).toEqual({
      summary: "ContainerCreating in container app",
      detail: "",
      source: "container status",
      health: "progressing",
    })
    expect(podTrouble(target, NO_EVENTS, "")).toMatchObject({
      facts: [],
      noReason: false,
    })
  })

  it("groups containers merely waiting on init containers by name only, omitting successfully finished init containers", () => {
    const status = (setup: Json) => ({
      phase: "Pending",
      initContainerStatuses: [
        {
          name: "done",
          ready: false,
          state: ended({ exitCode: 0, reason: "Completed" }),
        },
        { name: "setup", ready: false, state: setup },
      ],
      containerStatuses: ["app", "proxy"].map((name) => ({
        name,
        ready: false,
        state: { waiting: { reason: "PodInitializing" } },
      })),
    })
    const failed = pod({
      status: status({
        waiting: { reason: "CreateContainerConfigError", message: "no secret" },
      }),
    })
    expect(podReason(failed)).toEqual({
      summary: "CreateContainerConfigError in init container setup",
      detail: "no secret",
      source: "container status",
      health: "failing",
    })
    expect(podTrouble(failed, NO_EVENTS, "")).toMatchObject({
      containers: [{ name: "setup", role: "init" }],
      waitingForInit: ["app", "proxy"],
    })
    const running = pod({
      status: status({ running: { startedAt: "2026-12-22T01:00:00Z" } }),
    })
    expect(podReason(running)).toEqual({
      summary: "Running, init container setup is not finished",
      detail: "",
      source: "container status",
      health: "progressing",
    })
    expect(podTrouble(running, NO_EVENTS, "")).toMatchObject({
      containers: [
        { state: "Running", running: true, startedAt: "2026-12-22T01:00:00Z" },
      ],
      noReason: false,
    })
  })

  it("does not write waiting for init containers for PodInitializing after all of them finished or in a failed Pod", () => {
    const target = (phase: string, initialized: string, setup: Json) =>
      pod({
        status: {
          phase,
          conditions: [
            SCHEDULED,
            { type: "Initialized", status: initialized },
            NOT_READY,
          ],
          initContainerStatuses: [
            { name: "setup", ready: initialized === "True", state: setup },
          ],
          containerStatuses: [
            container({ waiting: { reason: "PodInitializing" } }),
          ],
        },
      })
    const pulling = target(
      "Pending",
      "True",
      ended({ exitCode: 0, reason: "Completed" }),
    )
    expect(podReason(pulling)).toEqual({
      summary: "PodInitializing in container app",
      detail: "",
      source: "container status",
      health: "progressing",
    })
    expect(podTrouble(pulling, NO_EVENTS, "")).toMatchObject({
      containers: [{ name: "app", state: "Waiting (PodInitializing)" }],
      waitingForInit: [],
      noReason: false,
    })
    const failed = target(
      "Failed",
      "False",
      ended({ exitCode: 1, reason: "Error" }),
    )
    expect(podReason(failed)?.summary).toBe("Error in init container setup")
    expect(podTrouble(failed, NO_EVENTS, "")).toMatchObject({
      containers: [
        { name: "setup", state: "Terminated" },
        { name: "app", state: "Waiting (PodInitializing)" },
      ],
      waitingForInit: [],
    })
  })

  it("shows sidecars if not ready, but not Debug-added containers", () => {
    const target = pod({
      spec: { initContainers: [{ name: "mesh", restartPolicy: "Always" }] },
      status: {
        initContainerStatuses: [
          { name: "mesh", ready: false, state: { running: {} } },
        ],
        containerStatuses: [
          { name: "app", ready: true, state: { running: {} } },
        ],
        ephemeralContainerStatuses: [
          {
            name: "debugger",
            ready: false,
            state: ended({ exitCode: 1, reason: "Error" }),
          },
        ],
      },
    })
    expect(podReason(target)?.summary).toBe(
      "Running, container mesh is not ready",
    )
    expect(podTrouble(target, NO_EVENTS, "")?.containers).toMatchObject([
      { name: "mesh", role: "sidecar", state: "Running, not ready" },
    ])
  })

  it("does not treat successfully finished containers as failures, picking the failing one for the one-line reason", () => {
    const done = {
      name: "done",
      ready: false,
      state: ended({ exitCode: 0, reason: "Completed" }),
    }
    const alone = pod({ status: { containerStatuses: [done] } })
    expect(podReason(alone)).toEqual({
      summary: "Ready is False (ContainersNotReady)",
      detail: "containers with unready status: [app]",
      source: "Pod condition",
      health: "progressing",
    })
    expect(podTrouble(alone, NO_EVENTS, "")?.containers[0].health).toBe("done")
    const both = pod({
      status: {
        containerStatuses: [
          done,
          { name: "slow", ready: false, state: { running: {} } },
          container({ waiting: { reason: "ErrImagePull" } }),
        ],
      },
    })
    expect(podReason(both)?.summary).toBe("ErrImagePull in container app")
  })
})

describe("Pod-wide reasons", () => {
  it("shows the Evicted reason and message, omitting Ready reasons that repeat the container rows", () => {
    const target = pod({
      status: {
        phase: "Failed",
        reason: "Evicted",
        message: "The node was low on resource: memory.",
        conditions: [
          SCHEDULED,
          { type: "Ready", status: "False", reason: "PodFailed" },
        ],
      },
    })
    expect(podReason(target)).toEqual({
      summary: "Evicted",
      detail: "The node was low on resource: memory.",
      source: "Pod status",
      health: "failing",
    })
    expect(podTrouble(target, NO_EVENTS, "")?.facts).toEqual([
      {
        text: "Evicted",
        message: "The node was low on resource: memory.",
        source: "Pod status",
        unexplained: false,
      },
    ])
  })

  it("shows why placement is undecided, not FailedScheduling left after placement", () => {
    const message = "0/3 nodes are available: 3 Insufficient cpu."
    const events = eventsOf(["5m", "FailedScheduling", message])
    const unscheduled = pod({
      status: {
        phase: "Pending",
        conditions: [
          {
            type: "PodScheduled",
            status: "False",
            reason: "Unschedulable",
            message,
          },
        ],
      },
    })
    expect(podReason(unscheduled)).toEqual({
      summary: "Pending (Unschedulable)",
      detail: message,
      source: "Pod condition",
      health: "progressing",
    })
    expect(podTrouble(unscheduled, events, "")).toMatchObject({
      facts: [
        {
          text: "PodScheduled is False (Unschedulable)",
          message,
          source: "Pod condition",
        },
      ],
      containers: [],
      warnings: [{ reason: "FailedScheduling" }],
    })
    expect(podTrouble(pod(), events, "")?.warnings).toEqual([])
  })

  it("shows only the Ready reason for a Pod waiting on a readiness gate", () => {
    const target = pod({
      status: {
        conditions: [
          SCHEDULED,
          {
            type: "Ready",
            status: "False",
            reason: "ReadinessGatesNotReady",
            message: "gate x does not exist",
          },
        ],
        containerStatuses: [
          { name: "app", ready: true, state: { running: {} } },
        ],
      },
    })
    expect(podTrouble(target, NO_EVENTS, "")).toMatchObject({
      reason: {
        summary: "Ready is False (ReadinessGatesNotReady)",
        detail: "gate x does not exist",
      },
      facts: [{ message: "gate x does not exist" }],
      containers: [],
      node: "",
      noReason: false,
    })
  })

  it("shows only the value and Node name for Ready without a reason, not calling it a Node failure", () => {
    const target = pod({
      status: {
        conditions: [SCHEDULED, { type: "Ready", status: "False" }],
        containerStatuses: [
          { name: "app", ready: true, state: { running: {} } },
        ],
      },
    })
    expect(podReason(target)?.summary).toBe(
      "Ready is False. No reason was given.",
    )
    expect(podTrouble(target, NO_EVENTS, "")).toMatchObject({
      facts: [{ text: "Ready is False. No reason was given.", message: "" }],
      containers: [],
      node: "n1",
      noReason: true,
    })
    const lost = eventsOf(["1m", "NodeNotReady", "Node is not ready"])
    expect(podTrouble(target, lost, "")).toMatchObject({
      warnings: [{ reason: "NodeNotReady" }],
      noReason: false,
    })
  })
})

describe("Warning events", () => {
  const pulling = pod({
    status: {
      containerStatuses: [
        container({ waiting: { reason: "ImagePullBackOff" } }),
      ],
    },
  })

  it("newest first, merging only those with the same reason, container and message", () => {
    const trouble = podTrouble(
      pulling,
      eventsOf(
        ["3m2s", "Failed", "Failed to pull image: 401 Unauthorized", APP],
        ["10s", "Failed", "Error: ImagePullBackOff", APP],
        ["12s", "Pulling", "Pulling image", APP, "Normal"],
        ["2m", "Failed", "Error: ImagePullBackOff", APP],
        ["20s", "Failed", "Error: ImagePullBackOff", "spec.containers{b}"],
      ),
      "",
    )
    expect(
      trouble?.warnings.map(({ lastSeen, container, message }) => [
        lastSeen,
        container,
        message,
      ]),
    ).toEqual([
      ["10s", "app", "Error: ImagePullBackOff"],
      ["20s", "b", "Error: ImagePullBackOff"],
      ["3m2s", "app", "Failed to pull image: 401 Unauthorized"],
    ])
    expect(trouble?.moreWarnings).toBe(0)
  })

  it("puts negative-age events (<invalid>) first as newest and <unknown> last", () => {
    const trouble = podTrouble(
      pulling,
      eventsOf(
        ["<unknown>", "Failed", "a"],
        ["5m", "Failed", "b"],
        ["0s", "Failed", "c"],
        ["<invalid>", "Failed", "d"],
      ),
      "",
    )
    expect(trouble?.warnings.map(({ lastSeen }) => lastSeen)).toEqual([
      "<invalid>",
      "0s",
      "5m",
      "<unknown>",
    ])
  })

  it("counts those beyond the limit", () => {
    const trouble = podTrouble(
      pulling,
      eventsOf(
        ...Array.from(
          { length: WARNING_LIMIT + 3 },
          (_, at): Event => [`${at + 1}s`, "Failed", `try ${at}`],
        ),
      ),
      "",
    )
    expect(trouble?.warnings).toHaveLength(WARNING_LIMIT)
    expect(trouble?.moreWarnings).toBe(3)
  })

  it("adds failed probe settings to the container, without httpHeaders values", () => {
    const target = pod({
      spec: {
        containers: [
          {
            name: "app",
            livenessProbe: {
              httpGet: {
                path: "/live",
                port: "http",
                httpHeaders: [{ name: "Authorization", value: "Bearer abc" }],
              },
              initialDelaySeconds: 5,
              periodSeconds: 5,
            },
            readinessProbe: { exec: { command: ["cat", "/ready"] } },
            startupProbe: { tcpSocket: { port: 9000 } },
          },
        ],
      },
      status: { containerStatuses: [container({ running: {} })] },
    })
    const probes = (...events: Event[]) =>
      podTrouble(target, eventsOf(...events), "")?.containers[0].probes
    expect(
      probes(
        ["5s", "Unhealthy", "Readiness probe errored: timeout", APP],
        ["9s", "Unhealthy", "Liveness probe failed: 503", APP],
      ),
    ).toEqual([
      {
        label: "Liveness probe",
        settings:
          "httpGet http://:http/live, httpHeaders not shown, initialDelaySeconds 5, periodSeconds 5, timeoutSeconds 1, successThreshold 1, failureThreshold 3",
      },
      {
        label: "Readiness probe",
        settings:
          "exec [cat /ready], initialDelaySeconds 0, periodSeconds 10, timeoutSeconds 1, successThreshold 1, failureThreshold 3",
      },
    ])
    // If the target container or kind cannot be read, it is not tied.
    expect(
      probes(
        ["5s", "Unhealthy", "Startup probe failed: refused"],
        ["5s", "Unhealthy", "probe failed", APP],
        ["5s", "Unhealthy", "Liveness probe failed: 503", "spec.containers{b}"],
      ),
    ).toEqual([])
  })

  it("says there is no reason only when events finished loading and there are none", () => {
    const silent = pod({
      status: { containerStatuses: [container({ running: {} })] },
    })
    expect(podTrouble(silent, null, "")?.noReason).toBe(false)
    expect(podTrouble(silent, null, "forbidden")?.noReason).toBe(false)
    // Even if a previously read table remains, it is not readable now.
    expect(podTrouble(silent, NO_EVENTS, "timed out")?.noReason).toBe(false)
    expect(podTrouble(silent, NO_EVENTS, "")?.noReason).toBe(true)
    expect(
      podTrouble(silent, eventsOf(["5s", "Failed", "x"]), "")?.noReason,
    ).toBe(false)
  })
})
