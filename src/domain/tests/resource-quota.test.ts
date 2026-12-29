import { expect, it } from "vitest"
import {
  quotaCovers,
  quotaItems,
  quotaNotice,
  quotaScopeText,
  shareOf,
  usedText,
} from "@/domain/resource-quota"
import { podsToMax, roomToGrow } from "@/domain/room-to-grow"

const quota = (
  hard: Record<string, string>,
  used: Record<string, string>,
  spec: object = {},
  name = "team",
) => ({ metadata: { name }, spec, status: { hard, used } })

it("sorts items by how full they are and computes remainder and share as quantities", () => {
  const items = quotaItems(
    quota(
      {
        "requests.cpu": "8",
        "limits.memory": "2Gi",
        "gold.storageclass.storage.k8s.io/requests.storage": "10Gi",
        services: "0",
        pods: "10",
        "count/jobs.batch": "0",
      },
      {
        "requests.cpu": "7600m",
        "limits.memory": "1024Mi",
        "gold.storageclass.storage.k8s.io/requests.storage": "1Gi",
        services: "0",
        pods: "12",
        "count/jobs.batch": "1",
      },
    ),
  )
  expect(items.map((item) => [item.item, usedText(item)])).toEqual([
    ["count/jobs.batch", "over the limit of 0 (1 used)"],
    ["pods", "120% used (12 of 10)"],
    ["requests.cpu", "95% used (7.6 of 8)"],
    ["limits.memory", "50% used (1.0Gi of 2.0Gi)"],
    [
      "gold.storageclass.storage.k8s.io/requests.storage",
      "10% used (1.0Gi of 10.0Gi)",
    ],
    // Items forbidden by a limit of 0 are not described as full.
    ["services", "Not allowed (limit 0)"],
  ])
  expect(items[2].left).toBe(400)
  // Does not show 100% before the limit is reached.
  expect(shareOf(quotaItems(quota({ pods: "1000" }, { pods: "999" }))[0])).toBe(
    "99%",
  )
  // 0.57 * 100 falls short of 57.
  expect(usedText(quotaItems(quota({ pods: "100" }, { pods: "57" }))[0])).toBe(
    "57% used (57 of 100)",
  )
  expect(quotaItems({ metadata: { name: "new" } })).toEqual([])
})

it("only when some item is 90% or more, reports the fullest one and the count of the rest", () => {
  const near = quota(
    { "requests.cpu": "8", pods: "10", services: "0" },
    { "requests.cpu": "7600m", pods: "9", services: "0" },
  )
  expect(quotaNotice([near])).toEqual({
    name: "team",
    text: "Quota team: requests.cpu is 95% used (7.6 of 8), and 1 more",
  })
  expect(quotaNotice([quota({ pods: "100" }, { pods: "89" })])).toBeNull()
  expect(quotaNotice([])).toBeNull()
})

it("decides whether a scoped quota counts the Pod; a PriorityClass undecidable from the template alone is null", () => {
  const scoped = (...scopes: string[]) => quota({}, {}, { scopes })
  const priority = (operator: string, values: string[] = []) =>
    quota(
      {},
      {},
      {
        scopeSelector: {
          matchExpressions: [{ scopeName: "PriorityClass", operator, values }],
        },
      },
    )
  const pod = (spec: object = {}) => ({ spec: { containers: [{}], ...spec } })
  const sized = pod({
    containers: [{ resources: { requests: { cpu: "1" } } }],
  })
  const high = pod({ priorityClassName: "high" })
  const cases: [unknown, unknown, boolean, boolean | null][] = [
    [quota({}, {}), pod(), false, true],
    [scoped("Terminating"), pod({ activeDeadlineSeconds: 5 }), false, true],
    [scoped("Terminating"), pod(), false, false],
    [scoped("NotTerminating"), pod(), false, true],
    [scoped("BestEffort"), pod(), false, true],
    [scoped("BestEffort"), sized, false, false],
    [scoped("NotBestEffort", "NotTerminating"), sized, false, true],
    [priority("In", ["high"]), high, false, true],
    [priority("NotIn", ["high"]), high, false, false],
    [priority("Exists"), high, false, true],
    [priority("DoesNotExist"), high, false, false],
    // A default PriorityClass may be set at creation. In a created Pod, its absence is settled.
    [priority("In", ["high"]), pod(), false, null],
    [priority("In", ["high"]), pod(), true, false],
    [priority("NotIn", ["high"]), pod(), true, true],
    [scoped("Terminating", "PriorityClass"), pod(), false, false],
    [
      scoped("CrossNamespacePodAffinity"),
      pod({
        affinity: {
          podAntiAffinity: {
            preferredDuringSchedulingIgnoredDuringExecution: [
              { podAffinityTerm: { namespaceSelector: {} } },
            ],
          },
        },
      }),
      false,
      true,
    ],
    [scoped("CrossNamespacePodAffinity"), pod(), false, false],
    [scoped("BrandNew"), pod(), true, null],
  ]
  for (const [entry, target, created, expected] of cases)
    expect(
      quotaCovers(entry, target, created),
      `${quotaScopeText(entry)} ${JSON.stringify(target)}`,
    ).toBe(expected)
  expect(quotaScopeText(priority("In", ["high"]))).toBe(
    "Counts only what matches: PriorityClass In (high)",
  )
})

const pod = (cpu: string, extra: object = {}) => ({
  metadata: {},
  spec: {
    containers: [
      {
        name: "app",
        resources: {
          requests: { cpu, memory: "128Mi" },
          limits: { cpu: "1", memory: "256Mi" },
        },
      },
    ],
  },
  status: { phase: "Running" },
  ...extra,
})

it("shows the count needed up to maxReplicas and the count the remainder allows, marking the item that runs out first", () => {
  expect(podsToMax({ current: 6, max: 20 })).toBe(
    "14 more pods to reach maxReplicas (20).",
  )
  expect(podsToMax({ current: 20, max: 20 })).toBe(
    "Already at maxReplicas (20).",
  )
  const room = roomToGrow(
    [
      pod("200m"),
      pod("300m"),
      // The sizes of finished and terminating Pods are not used.
      pod("4", { status: { phase: "Failed" } }),
      pod("4", { metadata: { deletionTimestamp: "2026-12-01T00:00:00Z" } }),
    ],
    [
      quota(
        {
          "requests.cpu": "4",
          pods: "20",
          services: "1",
          "limits.memory": "1Gi",
        },
        {
          "requests.cpu": "1",
          pods: "6",
          services: "1",
          "limits.memory": "2Gi",
        },
      ),
      quota({ pods: "1" }, { pods: "1" }, { scopes: ["BestEffort"] }, "other"),
    ],
  )
  expect(room.text).toBe("Quota has room for no more pods.")
  expect(
    room.lines.map(({ item, left, perPod, room, first }) => [
      item,
      left,
      perPod,
      room,
      first,
    ]),
  ).toEqual([
    // The remainder does not go negative even when usage exceeds the limit.
    ["limits.memory", "0Mi", "256Mi", 0, true],
    ["requests.cpu", "3", "300m", 10, false],
    ["pods", "14", "1", 14, false],
  ])
  expect(room.notes).toEqual([
    "The running pods have different sizes. The largest value of each item is used.",
  ])
})

it("never says it fits with no quota, no Pods, no applicable quota or no usage yet", () => {
  const text = (pods: unknown[], quotas: unknown[]) =>
    roomToGrow(pods, quotas).text
  expect(text([pod("1")], [])).toBe(
    "There is no ResourceQuota in this namespace to compare with.",
  )
  expect(text([], [quota({ pods: "5" }, {})])).toBe(
    "Can't tell how many pods fit the quota: the target has no pods to take the size from.",
  )
  expect(
    text([pod("1")], [quota({ pods: "5" }, {}, { scopes: ["BestEffort"] })]),
  ).toBe("No ResourceQuota in this namespace counts these pods.")
  expect(text([pod("1")], [{ metadata: { name: "new" }, spec: {} }])).toBe(
    "Can't tell how many pods fit the quota.",
  )
  // If even one quota is unknown, state it only as an upper bound.
  expect(
    text(
      [pod("1")],
      [quota({ pods: "5" }, { pods: "1" }), { metadata: { name: "new" } }],
    ),
  ).toBe("Quota has room for at most 4 more pods.")
  // A Pod without values the quota requires can be rejected when scaling up.
  const bare = { spec: { containers: [{ name: "app" }] } }
  const required = roomToGrow(
    [bare],
    [quota({ "limits.cpu": "5", pods: "9" }, { pods: "1" })],
  )
  expect(required.text).toBe("Quota has room for at most 8 more pods.")
  expect(required.notes).toEqual([
    "Quota team requires limits.cpu, which is not set in container app. New pods may be rejected.",
  ])
  expect(text([bare], [quota({ "requests.cpu": "5" }, {})])).toBe(
    "Can't tell how many pods fit the quota.",
  )
})
