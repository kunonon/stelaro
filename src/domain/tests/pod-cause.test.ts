import { expect, it } from "vitest"
import { podCause, stuckPodGroups, UNREPORTED_CAUSE } from "@/domain/pod-cause"

const notReady = { type: "Ready", status: "False" }

// A Pod waiting because it cannot pull the image.
const waiting = (reason: string, message: string, image = "nginx:nope") => ({
  spec: { containers: [{ name: "app", image }] },
  status: {
    phase: "Pending",
    conditions: [notReady],
    containerStatuses: [
      { name: "app", ready: false, state: { waiting: { reason, message } } },
    ],
  },
})

const unschedulable = (message: string) => ({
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

it("groups image pull failures by image reference and failure kind, without separating ErrImagePull and ImagePullBackOff", () => {
  const notFound = "Cannot pull image nginx:nope: not found"
  expect(
    podCause(
      waiting(
        "ErrImagePull",
        "rpc error: code = NotFound desc = nginx:nope: not found",
      ),
    ),
  ).toBe(notFound)
  expect(
    podCause(
      waiting(
        "ImagePullBackOff",
        'Back-off pulling image "nginx:nope": ErrImagePull: rpc error: nginx:nope: not found',
      ),
    ),
  ).toBe(notFound)
  expect(
    podCause(waiting("ErrImagePull", "unexpected status: 401 Unauthorized")),
  ).toBe("Cannot pull image nginx:nope: authentication failed")
  expect(
    podCause(waiting("ErrImagePull", "dial tcp 10.0.0.1:443: i/o timeout")),
  ).toBe("Cannot pull image nginx:nope: registry unreachable")
  // For a sentence matching both authentication and not found, and one matching neither, no kind is
  // decided.
  expect(
    podCause(
      waiting(
        "ErrImagePull",
        "pull access denied, repository does not exist or may require authorization",
      ),
    ),
  ).toBe("Cannot pull image nginx:nope")
  expect(
    podCause(
      waiting("ImagePullBackOff", 'Back-off pulling image "nginx:nope"'),
    ),
  ).toBe("Cannot pull image nginx:nope")
})

it("groups scheduling failures by the set of reasons without Node counts and the preemption sentence", () => {
  const one = unschedulable(
    "0/5 nodes are available: 2 Insufficient memory, 3 node(s) had untolerated taint {a: b}. preemption: 0/5 nodes are available: 5 Preemption is not helpful for scheduling.",
  )
  const other = unschedulable(
    "0/9 nodes are available: 1 node(s) had untolerated taint {a: b}, 8 Insufficient memory.",
  )
  const cause =
    "Unschedulable: Insufficient memory, node(s) had untolerated taint {a: b}"
  expect(podCause(one)).toBe(cause)
  expect(podCause(other)).toBe(cause)
  expect(podCause(unschedulable(""))).toBe(UNREPORTED_CAUSE)
})

it("marks Pods without a message as Reason not reported, and masks names in messages that contain the Pod name", () => {
  expect(podCause(waiting("ContainerCreating", ""))).toBe(UNREPORTED_CAUSE)
  expect(
    podCause(waiting("CreateContainerConfigError", 'secret "x" not found')),
  ).toBe('CreateContainerConfigError: secret "x" not found')
  expect(
    podCause(
      waiting("CreateContainerError", "name web-1 is reserved by uid-1"),
      ["web-1", "uid-1"],
    ),
  ).toBe("CreateContainerError: name … is reserved by …")
})

it("groups repeatedly crashing containers by how the previous run ended", () => {
  const crashing = (seconds: string) => ({
    status: {
      phase: "Running",
      conditions: [notReady],
      containerStatuses: [
        {
          name: "app",
          ready: false,
          state: {
            waiting: {
              reason: "CrashLoopBackOff",
              message: `back-off ${seconds} restarting failed container=app pod=web`,
            },
          },
          lastState: { terminated: { exitCode: 1, reason: "Error" } },
        },
      ],
    },
  })
  expect(podCause(crashing("10s"))).toBe(
    "CrashLoopBackOff: Exit code 1 (Error)",
  )
  expect(podCause(crashing("5m0s"))).toBe(podCause(crashing("10s")))
})

it("stuckPodGroups groups only Pending Pods, largest first", () => {
  const row = (name: string, object: unknown) => ({
    key: `uid-${name}`,
    name,
    namespace: "shop",
    cells: [],
    object,
  })
  const pull = waiting("ErrImagePull", "nginx:nope: not found")
  const groups = stuckPodGroups([
    row("a", unschedulable("0/1 nodes are available: 1 Insufficient cpu.")),
    row("b", pull),
    row("c", pull),
    row("running", {
      status: { phase: "Running", conditions: [notReady] },
    }),
    // Terminating Pods are not counted.
    row("going", {
      ...pull,
      metadata: { deletionTimestamp: "2026-01-01T00:00:00Z" },
    }),
  ])
  expect(
    groups.map(({ cause, rows }) => [cause, rows.map(({ name }) => name)]),
  ).toEqual([
    ["Cannot pull image nginx:nope: not found", ["b", "c"]],
    ["Unschedulable: Insufficient cpu", ["a"]],
  ])
})

it("keeps parts of other names when masking the Pod name", () => {
  const missing = waiting(
    "CreateContainerConfigError",
    'configmap "web-config" not found',
  )
  const cause = 'CreateContainerConfigError: configmap "web-config" not found'
  expect(podCause(missing, ["web"])).toBe(cause)
  expect(podCause(missing, ["web-2"])).toBe(cause)
  // Masked if preceded and followed by symbols or sentence ends. A period in a name is not a
  // wildcard.
  expect(
    podCause(
      waiting(
        "CreateContainerError",
        "k8s_app_a.b_shop, a.b, axb, a.b.c, a.b.",
      ),
      ["a.b"],
    ),
  ).toBe("CreateContainerError: k8s_app_…_shop, …, axb, a.b.c, ….")
})

it("writes how it ended only once in the cause of a container that stays ended", () => {
  expect(
    podCause({
      status: {
        phase: "Running",
        conditions: [notReady],
        containerStatuses: [
          {
            name: "app",
            ready: false,
            state: { terminated: { exitCode: 1, reason: "Error" } },
          },
        ],
      },
    }),
  ).toBe("Exit code 1 (Error)")
})
