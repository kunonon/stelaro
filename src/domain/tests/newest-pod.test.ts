import { describe, expect, it } from "vitest"
import { type EventsRead, newestPodOf } from "@/domain/newest-pod"
import type { ResourceTable } from "@/domain/resource"
import { type Revision, revisionsOf } from "@/domain/rollout"
import { fakeRevision } from "@/domain/tests/fake-revision"
import { workloadPods } from "@/domain/workload-pods"

type Kind = "Deployment" | "StatefulSet" | "DaemonSet"

const at = (clock: string) => `2026-12-23T${clock}Z`
const NOW = Date.parse(at("12:30:00"))
const UNDETERMINED = "The reason can't be determined"

const template = (image: string, restartedAt?: string) => ({
  metadata: {
    labels: { app: "web" },
    ...(restartedAt && {
      annotations: { "kubectl.kubernetes.io/restartedAt": restartedAt },
    }),
  },
  spec: { containers: [{ name: "app", image }] },
})

const settled = (transition: string, update: string) => ({
  conditions: [
    {
      type: "Progressing",
      status: "True",
      reason: "NewReplicaSetAvailable",
      lastTransitionTime: at(transition),
      lastUpdateTime: at(update),
    },
  ],
})

const workload = (kind: Kind, status: object = {}) => ({
  apiVersion: "apps/v1",
  kind,
  metadata: { name: "web", uid: "uid-web", generation: 1 },
  spec: { replicas: 3 },
  status: {
    observedGeneration: 1,
    replicas: 3,
    updatedReplicas: 3,
    availableReplicas: 3,
    readyReplicas: 3,
    ...status,
  },
})

interface Fake {
  name: string
  created: string
  revision?: string
  status?: object
}

// Revisions are passed newest number first. The first is the new side.
function answer(
  kind: Kind,
  pods: Fake[],
  revisions: Revision[],
  {
    status,
    own = [],
    losses = [],
    events,
    partial = false,
    truncated = false,
    now = NOW,
    unread = "",
  }: {
    status?: object
    own?: object[]
    losses?: object[]
    events?: EventsRead
    partial?: boolean
    truncated?: boolean
    now?: number
    // Why the revision list could not be read.
    unread?: string
  } = {},
) {
  const object = workload(kind, status)
  const table: ResourceTable = {
    columns: ["Name", "Ready", "Status", "Restarts"],
    truncated,
    rows: pods.map(({ name, created, revision, status }) => {
      const key = revision ?? revisions[0].key
      return {
        key: `uid-${name}`,
        name,
        namespace: "shop",
        cells: [name, "1/1", "Running", "0"],
        object: {
          metadata: {
            creationTimestamp: at(created),
            labels: { "controller-revision-hash": key },
            ownerReferences: [
              {
                apiVersion: "apps/v1",
                kind: kind === "Deployment" ? "ReplicaSet" : kind,
                name: "owner",
                uid: kind === "Deployment" ? key : "uid-web",
                controller: true,
              },
            ],
          },
          status: { phase: "Running", ...status },
        },
      }
    }),
  } as ResourceTable
  const sets = {
    columns: [],
    truncated: false,
    rows: revisions.map(({ key, name }) => ({
      key,
      name,
      namespace: "shop",
      cells: [],
      object: {
        metadata: {
          uid: key,
          ownerReferences: [
            {
              apiVersion: "apps/v1",
              kind: "Deployment",
              name: "web",
              uid: "uid-web",
              controller: true,
            },
          ],
        },
      },
    })),
  } as unknown as ResourceTable
  return newestPodOf(
    object,
    workloadPods(object, table, kind === "Deployment" ? sets : null, {
      newest: revisions[0].key,
    }),
    { owned: unread ? [] : revisions, error: unread },
    events ?? { state: "read", own, losses, partial },
    now,
  )
}

const event = (
  reason: string,
  message: string,
  {
    name = "web",
    first,
    last = first,
    count = 1,
  }: {
    name?: string
    first: string
    last?: string
    count?: number
  },
) => ({
  reason,
  message,
  involvedObject: { name },
  firstTimestamp: at(first),
  lastTimestamp: at(last),
  count,
})

const rs = (name: string, number: number, created: string, template: unknown) =>
  fakeRevision(name, number, { created: at(created), template })

describe("Deployment", () => {
  const old = rs("web-aaa", 1, "08:00:00", template("web:1"))
  const next = rs("web-bbb", 2, "10:00:00", template("web:2"))
  const rolled = settled("08:00:00", "10:02:00")

  it("a Pod created before the rollout finished is a rollout, with the names of the differing fields", () => {
    const found = answer(
      "Deployment",
      [
        { name: "web-bbb-11111", created: "10:00:30" },
        { name: "web-bbb-22222", created: "10:01:30" },
      ],
      [next, old],
      { status: rolled },
    )
    expect(found).toMatchObject({
      pod: { name: "web-bbb-22222", namespace: "shop" },
      reason: "Rollout to revision 2: changed spec.containers[app].image",
      wantsEvents: false,
    })
    expect(found?.basis[0]).toContain(
      "before the rollout of revision 2 completed",
    )
  })

  it("a difference only in restartedAt is a rollout restart, not decided by an annotation that was there before", () => {
    const pods = [{ name: "web-bbb-11111", created: "10:00:30" }]
    const reasonOf = (before: unknown, after: unknown) =>
      answer(
        "Deployment",
        pods,
        [
          rs("web-bbb", 2, "10:00:00", after),
          rs("web-aaa", 1, "08:00:00", before),
        ],
        { status: rolled },
      )?.reason
    expect(reasonOf(template("web:1"), template("web:1", "t1"))).toBe(
      "Rollout restart",
    )
    expect(reasonOf(template("web:1", "t1"), template("web:1", "t2"))).toBe(
      "Rollout restart",
    )
    expect(reasonOf(template("web:1", "t1"), template("web:2", "t1"))).toBe(
      "Rollout to revision 2: changed spec.containers[app].image",
    )
    expect(reasonOf(template("web:1", "t1"), template("web:1"))).toContain(
      "Rollout to revision 2: changed",
    )
  })

  it("after rolling back, compares with the revision one number before, regardless of the old ReplicaSet's creation time", () => {
    const back = rs("web-aaa", 3, "08:00:00", template("web:1"))
    const found = answer(
      "Deployment",
      [{ name: "web-aaa-33333", created: "11:00:20" }],
      [back, next],
      { status: settled("08:00:00", "11:01:00") },
    )
    expect(found?.reason).toBe(
      "Rollout to revision 3: changed spec.containers[app].image",
    )
  })

  it("a Pod created after it finished is not called a rollout even if revisions differ, and the difference is added as a fact", () => {
    const found = answer(
      "Deployment",
      [{ name: "web-bbb-44444", created: "12:00:00" }],
      [next, old],
      { status: rolled },
    )
    expect(found?.reason).toBe(UNDETERMINED)
    expect(found?.basis).toContain(
      "It runs revision 2, which differs from revision 1 in spec.containers[app].image.",
    )
    // Does not guess who deleted it or a drain.
    expect(JSON.stringify(found)).not.toMatch(/drain|deleted by/i)
  })

  it("writes the number added for a Pod created right after scaling up, reading both old and new sentence forms", () => {
    for (const message of [
      "Scaled up replica set web-bbb from 2 to 3",
      "Scaled up replica set web-bbb to 3 from 2",
      // When replicas change in succession, similar events are combined into one.
      "(combined from similar events): Scaled up replica set web-bbb from 2 to 3",
    ]) {
      const found = answer(
        "Deployment",
        [{ name: "web-bbb-44444", created: "12:00:01" }],
        [next, old],
        {
          status: rolled,
          own: [event("ScalingReplicaSet", message, { first: "12:00:00" })],
        },
      )
      expect(found?.reason).toBe("Replicas were increased from 2 to 3")
    }
    // Even within 10 seconds of the revision being created, after the rollout finished it is a
    // scale-up.
    expect(
      answer(
        "Deployment",
        [{ name: "web-bbb-44444", created: "10:00:09" }],
        [next, old],
        {
          status: settled("10:00:00", "10:00:05"),
          own: [
            event(
              "ScalingReplicaSet",
              "Scaled up replica set web-bbb from 2 to 3",
              { first: "10:00:08" },
            ),
          ],
          now: Date.parse(at("10:01:00")),
        },
      )?.reason,
    ).toBe("Replicas were increased from 2 to 3")
    // An event where the rollout itself added replicas is not the reason.
    expect(
      answer(
        "Deployment",
        [{ name: "web-bbb-44444", created: "10:00:09" }],
        [next, old],
        {
          status: settled("10:00:00", "10:00:05"),
          own: [
            event(
              "ScalingReplicaSet",
              "Scaled up replica set web-bbb from 0 to 1",
              { first: "10:00:00" },
            ),
          ],
          now: Date.parse(at("10:01:00")),
        },
      )?.reason,
    ).toBe(UNDETERMINED)
    // Not the reason for a Pod created a while after scaling up.
    expect(
      answer(
        "Deployment",
        [{ name: "web-bbb-44444", created: "12:05:00" }],
        [next, old],
        {
          status: rolled,
          own: [
            event(
              "ScalingReplicaSet",
              "Scaled up replica set web-bbb from 2 to 3",
              {
                first: "12:00:00",
              },
            ),
          ],
        },
      )?.reason,
    ).toBe(UNDETERMINED)
  })

  it("does not call a rollout a Pod created by an earlier scale-up even if pausing and resuming advanced the Progressing time", () => {
    const pods = [{ name: "web-bbb-44444", created: "12:00:01" }]
    const resumed = settled("12:10:00", "12:10:00")
    const up = event(
      "ScalingReplicaSet",
      "Scaled up replica set web-bbb from 2 to 3",
      { first: "12:00:00" },
    )
    const reasonWith = (own: object[]) =>
      answer("Deployment", pods, [next, old], { status: resumed, own })?.reason
    expect(reasonWith([])).toBe(UNDETERMINED)
    expect(reasonWith([up])).toBe("Replicas were increased from 2 to 3")
    // A combined event may hide a replica change of the previous revision.
    expect(
      reasonWith([
        event(
          "ScalingReplicaSet",
          "(combined from similar events): Scaled up replica set web-bbb from 2 to 3",
          { first: "12:00:00" },
        ),
      ]),
    ).toBe(UNDETERMINED)
    // If the previous revision's replicas moved too, it cannot be said either way.
    expect(
      reasonWith([
        up,
        event(
          "ScalingReplicaSet",
          "Scaled down replica set web-aaa from 1 to 0",
          {
            first: "12:00:05",
          },
        ),
      ]),
    ).toBe(UNDETERMINED)
    // The same even with only the first revision.
    expect(
      answer("Deployment", [{ ...pods[0], revision: "web-aaa" }], [old], {
        status: resumed,
      })?.reason,
    ).toBe(UNDETERMINED)
  })

  it("during an update, only Pods of the new revision are a rollout", () => {
    const status = { replicas: 4, updatedReplicas: 1 }
    expect(
      answer(
        "Deployment",
        [{ name: "web-bbb-1", created: "12:00:00" }],
        [next, old],
        { status },
      )?.basis[0],
    ).toContain("while the rollout is in progress")
    expect(
      answer(
        "Deployment",
        [{ name: "web-aaa-1", created: "12:00:00", revision: "web-aaa" }],
        [next, old],
        { status },
      )?.reason,
    ).toBe(UNDETERMINED)
  })

  it("the first revision, and when the previous revision no longer remains", () => {
    expect(
      answer("Deployment", [{ name: "web-aaa-1", created: "08:00:02" }], [old])
        ?.reason,
    ).toBe("Created with the first revision")
    expect(
      answer("Deployment", [{ name: "web-bbb-1", created: "10:00:02" }], [next])
        ?.reason,
    ).toContain("The previous revision is no longer kept")
  })

  it("finds from events a Pod of the same workload lost just before", () => {
    const reasonWith = (losses: object[]) =>
      answer(
        "Deployment",
        [{ name: "web-bbb-44444", created: "12:00:10" }],
        [next, old],
        { status: rolled, losses },
      )?.reason
    const lost = (reason: string, message = "", name = "web-bbb-zzzzz") =>
      event(reason, message, { name, first: "12:00:05" })
    expect(reasonWith([lost("Preempted", "Preempted by pod x")])).toBe(
      "Pod web-bbb-zzzzz was preempted",
    )
    expect(reasonWith([lost("Evicted", "low on memory")])).toBe(
      "Pod web-bbb-zzzzz was evicted by the kubelet: low on memory",
    )
    expect(
      reasonWith([
        lost("TaintManagerEviction", "Marking for deletion Pod a/b"),
      ]),
    ).toBe("Pod web-bbb-zzzzz was evicted because of a node taint")
    // Cancellation notices, Pods of another workload, long-ago ones and later ones.
    expect(
      reasonWith([
        lost("TaintManagerEviction", "Cancelling deletion of Pod a/b"),
        lost("Preempted", "", "web-bbb-api-zzzzz"),
        lost("Preempted", "", "api-bbb-zzzzz"),
        event("Preempted", "", { name: "web-bbb-zzzzz", first: "11:50:00" }),
        event("Preempted", "", { name: "web-bbb-zzzzz", first: "12:00:20" }),
      ]),
    ).toBe(UNDETERMINED)
  })

  it("also uses the Condition of a Pod remaining Failed as evidence, but not eviction by the Eviction API since the reason is unknown", () => {
    const withCondition = (reason: string) =>
      answer(
        "Deployment",
        [
          { name: "web-bbb-44444", created: "12:00:10" },
          {
            name: "web-bbb-55555",
            created: "11:00:00",
            status: {
              phase: "Failed",
              reason: "Evicted",
              conditions: [
                {
                  type: "DisruptionTarget",
                  status: "True",
                  reason,
                  lastTransitionTime: at("12:00:08"),
                },
              ],
            },
          },
        ],
        [next, old],
        { status: rolled },
      )
    expect(withCondition("TerminationByKubelet")).toMatchObject({
      reason: "Pod web-bbb-55555 was evicted by the kubelet",
      wantsEvents: false,
    })
    expect(withCondition("EvictionByEvictionAPI")?.reason).toBe(UNDETERMINED)
  })
})

describe("StatefulSet", () => {
  const old = rs("web-1", 1, "08:00:00", template("web:1"))
  const next = rs("web-2", 2, "12:00:00", template("web:2"))
  const deleted = (first: string, last = first, count = 1) =>
    event(
      "SuccessfulDelete",
      "delete Pod web-2 in StatefulSet web successful",
      {
        first,
        last,
        count,
      },
    )
  const created = (first: string, last = first, count = 1) =>
    event(
      "SuccessfulCreate",
      "create Pod web-2 in StatefulSet web successful",
      {
        first,
        last,
        count,
      },
    )
  const reasonWith = (own: object[], options: object = {}) =>
    answer(
      "StatefulSet",
      [{ name: "web-2", created: "12:20:00" }],
      [next, old],
      { own, ...options },
    )?.reason

  it("is a rollout if deleted and recreated just once after the revision was created", () => {
    const rollout = "Rollout to revision 2: changed spec.containers[app].image"
    expect(reasonWith([deleted("12:19:40"), created("12:20:00")])).toBe(rollout)
    // What was created before the revision is combined into the same event.
    expect(
      reasonWith([deleted("12:19:40"), created("11:40:00", "12:20:00", 2)]),
    ).toBe(rollout)
  })

  it("does not call a rollout a Pod from scaling 3 to 2 and back to 3, or one recreated after failing", () => {
    // Together with the update part, each happens twice.
    expect(
      reasonWith([
        deleted("12:01:00", "12:19:40", 2),
        created("12:01:30", "12:20:00", 2),
      ]),
    ).toBe(UNDETERMINED)
    // If it was reduced before the revision, the deletion event is older than the revision.
    expect(
      reasonWith([deleted("11:50:00"), created("11:40:00", "12:20:00", 2)]),
    ).toBe(UNDETERMINED)
    // A number first created after the revision, reduced and restored.
    expect(
      reasonWith([deleted("12:19:40"), created("12:10:00", "12:20:00", 2)]),
    ).toBe(UNDETERMINED)
    // Similar events are combined, possibly hiding this Pod's part.
    expect(
      reasonWith([
        deleted("12:19:40"),
        created("12:20:00"),
        event(
          "SuccessfulDelete",
          "(combined from similar events): delete Pod web-1 in StatefulSet web successful",
          { first: "12:15:00", last: "12:19:50", count: 4 },
        ),
      ]),
    ).toBe(UNDETERMINED)
    // Repeated so often that intermediate times are not kept.
    expect(
      reasonWith([deleted("11:00:00", "12:19:40", 3), created("12:20:00")]),
    ).toBe(UNDETERMINED)
  })

  it("says neither rollout nor first revision when only replicas were restored on the first revision", () => {
    expect(
      answer("StatefulSet", [{ name: "web-2", created: "08:00:40" }], [old], {
        own: [deleted("08:00:30"), created("08:00:05", "08:00:40", 2)],
        now: Date.parse(at("08:10:00")),
      })?.reason,
    ).toBe(UNDETERMINED)
  })

  it("does not trust event counts for a reused old revision", () => {
    expect(
      answer(
        "StatefulSet",
        [{ name: "web-2", created: "12:20:00" }],
        [
          rs("web-1", 3, "08:00:00", template("web:1")),
          rs("web-2", 2, "11:00:00", template("web:2")),
        ],
        { own: [deleted("12:19:40"), created("12:20:00")] },
      )?.reason,
    ).toBe(UNDETERMINED)
  })

  it("does not count when the event list is cut off", () => {
    const own = [deleted("12:19:40"), created("12:20:00")]
    expect(reasonWith(own, { partial: true })).toBe(UNDETERMINED)
  })

  it("gives that as the reason if a Pod of the same name was evicted just before", () => {
    const losses = [
      event("Preempted", "", { name: "web-2", first: "12:19:00" }),
      event("Preempted", "", { name: "web-1", first: "12:19:30" }),
    ]
    expect(reasonWith([], { losses })).toBe("Pod web-2 was preempted")
  })
})

describe("DaemonSet", () => {
  const old = rs("h1", 1, "08:00:00", template("web:1"))
  const next = rs("h2", 2, "12:00:00", template("web:2"))
  const reasonWith = (own: object[]) =>
    answer(
      "DaemonSet",
      [{ name: "web-44444", created: "12:10:00" }],
      [next, old],
      { own },
    )?.reason
  const deleted = event("SuccessfulDelete", "Deleted pod: web-zzzzz", {
    first: "12:09:40",
  })

  it("is a rollout if the previous Pod was deleted after the revision was created, but not if a failed Pod was deleted", () => {
    expect(reasonWith([deleted])).toContain("Rollout to revision 2")
    expect(
      reasonWith([
        deleted,
        event("FailedDaemonPod", "Found failed daemon pod", {
          first: "12:09:39",
        }),
      ]),
    ).toBe(UNDETERMINED)
    // It failed after this Pod too, and only the last time has advanced.
    expect(
      reasonWith([
        deleted,
        event("FailedDaemonPod", "Found failed daemon pod", {
          first: "12:09:39",
          last: "12:30:00",
          count: 2,
        }),
      ]),
    ).toBe(UNDETERMINED)
    expect(reasonWith([])).toBe(UNDETERMINED)
  })
})

describe("what has not been read", () => {
  const only = rs("web-aaa", 1, "08:00:00", template("web:1"))
  const pods = [{ name: "web-aaa-1", created: "12:00:00" }]

  it("does not say which is new when the Pod list is cut off", () => {
    expect(
      answer("Deployment", pods, [only], { truncated: true }),
    ).toMatchObject({
      pod: null,
      reason: "Can't tell: only some of the pods were loaded",
      wantsEvents: false,
    })
  })

  it("shows nothing when some Pod's owner cannot be confirmed or there are no Pods", () => {
    expect(
      answer(
        "Deployment",
        [...pods, { name: "x", created: "12:01:00", revision: "unknown" }],
        [only],
      ),
    ).toBeNull()
    expect(answer("Deployment", [], [only])).toBeNull()
  })

  it("distinguishes before events are read, when they could not be read, and Pods older than 1 day", () => {
    expect(
      answer("Deployment", pods, [only], { events: { state: "loading" } }),
    ).toMatchObject({ reason: "Checking events…", wantsEvents: true })
    expect(
      answer("Deployment", pods, [only], {
        events: { state: "error", error: "forbidden" },
      }),
    ).toMatchObject({
      reason: UNDETERMINED,
      basis: ["Could not read events: forbidden"],
    })
    expect(
      answer("Deployment", pods, [only], {
        now: NOW + 24 * 3_600_000,
        events: { state: "loading" },
      }),
    ).toMatchObject({
      reason: UNDETERMINED,
      basis: ["The pod is older than a day, so events were not checked."],
      wantsEvents: false,
    })
  })
})

it("revisions built from actual lists also have the values needed to compare templates", () => {
  const object = {
    ...workload("DaemonSet"),
    metadata: { name: "web", uid: "uid-web", generation: 1 },
  }
  const table = {
    columns: [],
    truncated: false,
    rows: [
      {
        key: "k",
        name: "web-h1",
        namespace: "shop",
        cells: [],
        object: {
          metadata: {
            uid: "cr-1",
            creationTimestamp: at("08:00:00"),
            labels: { "controller-revision-hash": "h1" },
            annotations: { "kubernetes.io/change-cause": "INC-1" },
            ownerReferences: [
              {
                apiVersion: "apps/v1",
                kind: "DaemonSet",
                name: "web",
                uid: "uid-web",
                controller: true,
              },
            ],
          },
          revision: 1,
          data: { spec: { template: template("web:1") } },
        },
      },
    ],
  } as unknown as ResourceTable
  expect(revisionsOf(object, table, true).owned).toEqual([
    fakeRevision("h1", 1, {
      name: "web-h1",
      uid: "cr-1",
      created: at("08:00:00"),
      changeCause: "INC-1",
      images: [{ container: "app", image: "web:1" }],
      template: template("web:1"),
    }),
  ])
})

it("does not write that there are no events when the revision list cannot be read, nor, for a Deployment, which Pods belong to it", () => {
  const revisions = [fakeRevision("r1", 1, { name: "web-r1" })]
  const pods = [{ name: "web-0", created: "12:00:00" }]
  const unread = "forbidden"
  expect(answer("StatefulSet", pods, revisions, { unread })).toMatchObject({
    pod: { name: "web-0" },
    reason: UNDETERMINED,
    basis: ["Could not read revisions: forbidden"],
    wantsEvents: false,
  })
  // If ReplicaSets cannot be read, the Pod's revision is unknown too.
  expect(answer("Deployment", pods, revisions, { unread })?.pod).toBeNull()
})
