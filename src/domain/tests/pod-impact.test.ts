import { describe, expect, it } from "vitest"
import { forecastSummary, sortForecasts } from "@/domain/forecast"
import { podImpact } from "@/domain/pod-impact"

type Json = Record<string, unknown>

// A workload that has finished updating. spec is as after the API server filled defaults.
const workload = (kind: string, spec: Json = {}, status: Json = {}): Json => {
  const replicas = (spec.replicas as number | undefined) ?? 6
  return {
    apiVersion: "apps/v1",
    kind,
    metadata: { name: "web", generation: 2, labels: { app: "web" } },
    spec: {
      ...(kind === "DaemonSet" ? {} : { replicas }),
      template: {
        metadata: { labels: { app: "web" } },
        spec: {
          containers: [
            {
              name: "app",
              image: "nginx:1.27",
              imagePullPolicy: "IfNotPresent",
              env: [{ name: "MODE", value: "a" }],
              resources: {
                limits: { cpu: "1", memory: "128Mi" },
                requests: { cpu: "500m" },
              },
              livenessProbe: { httpGet: { path: "/", port: 80 } },
            },
          ],
          securityContext: {},
        },
      },
      ...spec,
    },
    status: {
      observedGeneration: 2,
      ...(kind === "DaemonSet"
        ? { desiredNumberScheduled: 3, updatedNumberScheduled: 3 }
        : {
            replicas,
            updatedReplicas: replicas,
            readyReplicas: replicas,
          }),
      ...status,
    },
  }
}

const specOf = (object: Json) => object.spec as Json
const edit = (object: Json, change: (copy: Json) => void): Json => {
  const copy = JSON.parse(JSON.stringify(object)) as Json
  change(copy)
  return copy
}
const container = (object: Json) =>
  (
    (specOf(object).template as { spec: { containers: Json[] } }).spec
      .containers as Json[]
  )[0]
const newImage = (object: Json) => {
  container(object).image = "nginx:1.28"
}

const forecast = (
  before: Json,
  change: (copy: Json) => void,
  checked = false,
) => {
  const after = edit(before, change)
  return podImpact({ before, edited: after, after, checked })
}
const lines = (before: Json, change: (copy: Json) => void, checked = false) =>
  (forecast(before, change, checked) ?? []).map(
    ({ tone, text }) => `${tone}: ${text}`,
  )

const RESTARTS_NOTHING = "note: Does not restart pods"
const UNKNOWN = "note: Can't tell if this restarts pods"
const REPLACES = "effect: Replaces all 6 pods, up to 1 unavailable"
const UNFINISHED =
  "Rollout not finished. May replace pods that don't match the template"

const UNFINISHED_ALL =
  "Rollout not finished. Replaces all pods, including the ones already updated"

describe("Deployment", () => {
  const web = workload("Deployment")

  it("when the template changes, shows the number replaced and the number unavailable converted from percentages", () => {
    expect(lines(web, newImage)).toEqual([REPLACES])
    const [item] = forecast(web, newImage) ?? []
    expect(item.details).toEqual([
      "Changed fields: spec.template.spec.containers[app].image",
      "Strategy: RollingUpdate, maxUnavailable 25% (1 pod), maxSurge 25% (2 pods)",
      "Based on your edits. Admission webhooks and controllers can change the result.",
    ])
    // After checking, it is not written as based on the local edit.
    expect(forecast(web, newImage, true)?.[0].details).toHaveLength(2)
  })

  it.each([
    [
      { maxUnavailable: 0 },
      "effect: Replaces all 3 pods, new pods start first",
    ],
    // When both become 0, the controller stops one at a time.
    [
      { maxUnavailable: 0, maxSurge: 0 },
      "effect: Replaces all 3 pods, up to 1 unavailable",
    ],
    [
      { maxUnavailable: "100%" },
      "warning: All 3 pods may be unavailable at the same time",
    ],
    [{ maxUnavailable: "x" }, UNKNOWN],
  ])("with 3 replicas and %j", (rollingUpdate, expected) => {
    const strategy = { type: "RollingUpdate", rollingUpdate }
    expect(
      lines(workload("Deployment", { replicas: 3, strategy }), newImage),
    ).toEqual([expected])
  })

  it("even with 1 replica, a new Pod starts first with the default 25%", () => {
    expect(lines(workload("Deployment", { replicas: 1 }), newImage)).toEqual([
      "effect: Replaces the only pod, new pod starts first",
    ])
    const strategy = { rollingUpdate: { maxUnavailable: 1, maxSurge: 0 } }
    expect(
      lines(workload("Deployment", { replicas: 1, strategy }), newImage),
    ).toEqual(["warning: The only pod stops before its replacement is ready"])
  })

  it("warns for Recreate that everything stops", () => {
    const strategy = { type: "Recreate" }
    expect(
      lines(workload("Deployment", { replicas: 3, strategy }), newImage),
    ).toEqual(["warning: Stops all 3 pods before starting new ones (Recreate)"])
  })

  it("writes on one line when replicas and template change together, deciding unavailable by the new replicas", () => {
    expect(
      lines(web, (copy) => {
        newImage(copy)
        specOf(copy).replicas = 8
      }),
    ).toEqual([
      "effect: Replaces all 6 pods and scales to 8, up to 2 unavailable",
    ])
  })

  it.each([
    ["scaling up", 8, "effect: Scales from 6 to 8 pods"],
    ["scaling down", 1, "effect: Scales from 6 to 1 pod"],
    ["0 replicas", 0, "warning: Scales from 6 to 0 pods"],
    [
      "removing the line",
      undefined,
      "warning: Scales from 6 to 1 pod (replicas was removed)",
    ],
  ])("a replicas-only change: %s", (_, replicas, expected) => {
    const change = (copy: Json) => {
      if (replicas === undefined) delete specOf(copy).replicas
      else specOf(copy).replicas = replicas
    }
    expect(lines(web, change)).toEqual([expected])
    // That an HPA may revert it is put in a separate forecast after reading the HPA, so it is not
    // guessed here.
    expect(forecast(web, change)?.[0].details[0]).toBe(
      "Changed fields: spec.replicas",
    )
  })

  it("decides removal of the replicas line from the written body, even if the returned value looks like 1", () => {
    const edited = edit(web, (copy) => {
      delete specOf(copy).replicas
    })
    const after = edit(web, (copy) => {
      specOf(copy).replicas = 1
    })
    expect(
      podImpact({ before: web, edited, after, checked: true })?.map(
        ({ text }) => text,
      ),
    ).toEqual(["Scales from 6 to 1 pod (replicas was removed)"])
  })

  it.each([
    [
      "metadata.labels",
      (copy: Json) => {
        ;(copy.metadata as Json).labels = { app: "web", team: "a" }
      },
    ],
    [
      "metadata.annotations",
      (copy: Json) => {
        ;(copy.metadata as Json).annotations = { note: "a" }
      },
    ],
    [
      "revisionHistoryLimit",
      (copy: Json) => {
        specOf(copy).revisionHistoryLimit = 2
      },
    ],
    [
      "minReadySeconds",
      (copy: Json) => {
        specOf(copy).minReadySeconds = 2
      },
    ],
    [
      "progressDeadlineSeconds",
      (copy: Json) => {
        specOf(copy).progressDeadlineSeconds = 2
      },
    ],
    [
      "strategy",
      (copy: Json) => {
        specOf(copy).strategy = { type: "Recreate" }
      },
    ],
    [
      "paused",
      (copy: Json) => {
        specOf(copy).paused = true
      },
    ],
  ])(
    "states no restart for changes only to %s, verified not to touch Pods",
    (_, change) => {
      expect(lines(web, change)).toEqual([RESTARTS_NOTHING])
    },
  )

  it.each([
    [
      "spec.selector",
      (copy: Json) => {
        specOf(copy).selector = { matchLabels: { app: "x" } }
      },
    ],
    [
      "spec.futureField",
      (copy: Json) => {
        specOf(copy).futureField = 1
      },
    ],
    [
      "metadata.finalizers",
      (copy: Json) => {
        ;(copy.metadata as Json).finalizers = ["a/b"]
      },
    ],
  ])(
    "does not say there is no restart for a change to unlisted %s",
    (label, change) => {
      for (const checked of [false, true]) {
        expect(lines(web, change, checked)).toEqual([UNKNOWN])
        expect(forecast(web, change, checked)?.[0].details.join()).toContain(
          label,
        )
      }
    },
  )

  it("treats the restart annotation (template annotations) as a replacing change too", () => {
    expect(
      lines(web, (copy) => {
        ;(specOf(copy).template as Json).metadata = {
          labels: { app: "web" },
          annotations: { "kubectl.kubernetes.io/restartedAt": "now" },
        }
      }),
    ).toEqual([REPLACES])
  })

  describe("edits that are ambiguous because of defaults", () => {
    const resources = (copy: Json) =>
      container(copy).resources as Record<string, Json>
    it.each<[string, (copy: Json) => void, string]>([
      [
        "environment variables",
        (copy) => {
          container(copy).env = [{ name: "MODE", value: "b" }]
        },
        REPLACES,
      ],
      [
        "reordering and adding environment variables",
        (copy) => {
          container(copy).env = [
            { name: "A", value: "" },
            { name: "MODE", value: "a" },
          ]
        },
        REPLACES,
      ],
      [
        "removing requests while keeping limits",
        (copy) => {
          delete resources(copy).requests
        },
        REPLACES,
      ],
      [
        "removing one limits key",
        (copy) => {
          delete resources(copy).limits.memory
        },
        REPLACES,
      ],
      [
        "removing a probe",
        (copy) => {
          delete container(copy).livenessProbe
        },
        REPLACES,
      ],
      [
        "adding allowPrivilegeEscalation: false",
        (copy) => {
          container(copy).securityContext = { allowPrivilegeEscalation: false }
        },
        REPLACES,
      ],
      [
        "removing a template label",
        (copy) => {
          ;(
            specOf(copy).template as { metadata: { labels: Json } }
          ).metadata.labels = {}
        },
        REPLACES,
      ],
      [
        "removing imagePullPolicy",
        (copy) => {
          delete container(copy).imagePullPolicy
        },
        UNKNOWN,
      ],
      [
        "adding false to an unlisted field",
        (copy) => {
          ;(specOf(copy).template as { spec: Json }).spec.hostNetwork = false
        },
        UNKNOWN,
      ],
      [
        "adding an empty block",
        (copy) => {
          container(copy).startupProbe = {}
        },
        UNKNOWN,
      ],
      [
        "removing an empty block",
        (copy) => {
          delete (specOf(copy).template as { spec: Json }).spec.securityContext
        },
        UNKNOWN,
      ],
      [
        "adding empty arrays and null",
        (copy) => {
          container(copy).args = []
          container(copy).command = null
        },
        RESTARTS_NOTHING,
      ],
      [
        "writing the same quantity differently",
        (copy) => {
          resources(copy).limits = { cpu: "1000m", memory: "131072Ki" }
          resources(copy).requests = { cpu: 0.5 }
        },
        RESTARTS_NOTHING,
      ],
    ])("%s", (_, change, expected) => {
      expect(lines(web, change)).toEqual([expected])
    })

    it.each([false, true])(
      "does not compare as quantities even when a label name matches a quantity field (after checking: %s)",
      (checked) => {
        for (const key of ["storage", "limits", "sizeLimit"]) {
          const labelled = (value: string) => (copy: Json) => {
            const { template } = specOf(copy) as { template: Json }
            template.metadata = { labels: { app: "web", [key]: value } }
          }
          expect(
            lines(edit(web, labelled("1")), labelled("1.0"), checked),
          ).toEqual([REPLACES])
        }
      },
    )

    it.each([-1, 1.5, "0x"])(
      "says neither count nor restart for replicas unreadable as a count (%s)",
      (replicas) => {
        const change = (copy: Json) => {
          specOf(copy).replicas = replicas
        }
        expect(lines(web, change)).toEqual([UNKNOWN])
        expect(forecast(web, change)?.[0].details).toContain(
          "spec.replicas must be a whole number, 0 or more.",
        )
      },
    )

    it("does not show empty Changed fields when only server fields changed", () => {
      const [item] =
        forecast(
          web,
          (copy) => {
            ;(copy.status as Json).replicas = 1
          },
          true,
        ) ?? []
      expect(item.text).toBe("Does not restart pods")
      expect(item.details).toEqual([])
    })

    it("for ambiguous edits too, after checking with returned values, says replaced if different and no restart otherwise", () => {
      const added = (copy: Json) => {
        container(copy).startupProbe = {}
      }
      expect(lines(web, added, true)).toEqual([REPLACES])
      // imagePullPolicy was removed but the API server filled the same value, and otherwise only
      // labels changed.
      const after = edit(web, (copy) => {
        ;(copy.metadata as Json).labels = { app: "x" }
      })
      const edited = edit(after, (copy) => {
        delete container(copy).imagePullPolicy
      })
      expect(
        podImpact({ before: web, edited, after, checked: true })?.[0].text,
      ).toBe("Does not restart pods")
    })
  })

  describe("when the previous update has not finished", () => {
    const stuck = workload(
      "Deployment",
      {},
      { replicas: 7, updatedReplicas: 2 },
    )

    it("writes for a template edit that updated Pods are replaced too, and does not state the target for strategy-only edits", () => {
      expect(lines(stuck, newImage)).toEqual([`effect: ${UNFINISHED_ALL}`])
      expect(
        lines(stuck, (copy) => {
          specOf(copy).strategy = { rollingUpdate: { maxUnavailable: 2 } }
        }),
      ).toEqual([`effect: ${UNFINISHED}`])
    })

    it("warns for strategies that can stop", () => {
      const strategy = { type: "Recreate" }
      expect(
        lines(
          workload("Deployment", { strategy }, { updatedReplicas: 0 }),
          newImage,
        ),
      ).toEqual([`warning: ${UNFINISHED_ALL}`])
    })

    it.each([
      ["no status", {}],
      [
        "status is behind",
        { observedGeneration: 1, updatedReplicas: 6, replicas: 6 },
      ],
    ])("%s", (_, status) => {
      const web = { ...workload("Deployment"), status }
      expect(lines(web, newImage)).toEqual([`effect: ${UNFINISHED_ALL}`])
      expect(
        lines(web, (copy) => {
          specOf(copy).paused = true
        }),
      ).toEqual([
        "effect: Pods keep the old version until you resume the Deployment",
      ])
    })

    it("a label-only change does not touch Pods even mid-update", () => {
      expect(
        lines(stuck, (copy) => {
          ;(copy.metadata as Json).labels = {}
        }),
      ).toEqual([RESTARTS_NOTHING])
    })
  })

  it("while paused, the old revision stays until resumed, and unpausing may advance a remaining replacement", () => {
    const paused = workload("Deployment", { paused: true })
    expect(lines(paused, newImage)).toEqual([
      "effect: Pods keep the old version until you resume the Deployment",
    ])
    const resume = (copy: Json) => {
      specOf(copy).paused = false
    }
    expect(lines(paused, resume)).toEqual([RESTARTS_NOTHING])
    expect(
      lines(
        workload("Deployment", { paused: true }, { updatedReplicas: 0 }),
        resume,
      ),
    ).toEqual([`effect: ${UNFINISHED}`])
  })

  it("with 0 Pods there is nothing to replace", () => {
    expect(lines(workload("Deployment", { replicas: 0 }), newImage)).toEqual([
      RESTARTS_NOTHING,
    ])
    expect(
      lines(web, (copy) => {
        newImage(copy)
        specOf(copy).replicas = 0
      }),
    ).toEqual(["warning: Scales from 6 to 0 pods"])
  })

  it("cannot decide with an unknown strategy name", () => {
    expect(
      lines(workload("Deployment", { strategy: { type: "New" } }), newImage),
    ).toEqual([UNKNOWN])
  })
})

describe("StatefulSet", () => {
  it.each([
    [
      "1 replica",
      { replicas: 1 },
      "warning: The only pod stops before its replacement is ready",
    ],
    ["6 replicas", {}, REPLACES],
    [
      "partition",
      { updateStrategy: { rollingUpdate: { partition: 4 } } },
      "effect: Replaces 2 of 6 pods (partition 4), up to 1 unavailable",
    ],
    [
      "a partition with a changed start number",
      {
        ordinals: { start: 2 },
        updateStrategy: { rollingUpdate: { partition: 4 } },
      },
      "effect: Replaces 2 of 6 pods (partition 4), up to 1 unavailable",
    ],
    [
      "a partition at or above replicas",
      { updateStrategy: { rollingUpdate: { partition: 6 } } },
      RESTARTS_NOTHING,
    ],
    [
      "OnDelete",
      { updateStrategy: { type: "OnDelete" } },
      "effect: Pods keep the old version until you delete them (OnDelete)",
    ],
    [
      "Recreate, handled differently by version",
      { updateStrategy: { type: "Recreate" } },
      UNKNOWN,
    ],
  ])("%s", (_, spec, expected) => {
    expect(lines(workload("StatefulSet", spec), newImage)).toEqual([expected])
  })

  it("shows the larger maxUnavailable percentage result, writing both when they differ", () => {
    const web = workload("StatefulSet", {
      updateStrategy: { rollingUpdate: { maxUnavailable: "25%" } },
    })
    const [item] = forecast(web, newImage) ?? []
    expect(item.text).toBe("Replaces all 6 pods, up to 2 unavailable")
    expect(item.details.join()).toContain(
      "1 or 2 pods, depending on the Kubernetes version",
    )
  })

  it("does not say lowering partition causes no restart when old Pods were held back by it", () => {
    const updateStrategy = { rollingUpdate: { partition: 4 } }
    const lower = (copy: Json) => {
      specOf(copy).updateStrategy = { rollingUpdate: { partition: 0 } }
    }
    const partial = workload(
      "StatefulSet",
      { updateStrategy },
      { updatedReplicas: 2 },
    )
    expect(lines(partial, lower)).toEqual([`effect: ${UNFINISHED}`])
    // The partition range has finished updating, so a template change can state the count.
    expect(lines(partial, newImage)).toEqual([
      "effect: Replaces 2 of 6 pods (partition 4), up to 1 unavailable",
    ])
    expect(lines(workload("StatefulSet", { updateStrategy }), lower)).toEqual([
      RESTARTS_NOTHING,
    ])
  })

  it("converts partition to Pod numbers when the start number is changed", () => {
    const spec = (partition: number) => ({
      ordinals: { start: 10 },
      updateStrategy: { rollingUpdate: { partition } },
    })
    expect(
      lines(workload("StatefulSet", spec(4), { updatedReplicas: 1 }), newImage),
    ).toEqual([
      "effect: Rollout not finished. Replaces pods with ordinal 14 and above, including the ones already updated",
    ])
    const [none] = forecast(workload("StatefulSet", spec(6)), newImage) ?? []
    expect(none.details).toContain("No pod has ordinal 16 or above.")
  })

  it("does not write that Pods numbered below partition are replaced, even mid-update", () => {
    const updateStrategy = { rollingUpdate: { partition: 4 } }
    const partial = workload(
      "StatefulSet",
      { updateStrategy },
      { updatedReplicas: 1 },
    )
    expect(lines(partial, newImage)).toEqual([
      "effect: Rollout not finished. Replaces pods with ordinal 4 and above, including the ones already updated",
    ])
  })

  it("writes that it may not proceed until a not-ready Pod is deleted, but not for Parallel", () => {
    const broken = workload("StatefulSet", {}, { readyReplicas: 5 })
    const [item] = forecast(broken, newImage) ?? []
    expect(item.text).toBe(
      "Rollout not finished. May replace all pods, including the ones already updated",
    )
    expect(item.details.join()).toContain("until you delete the broken pods")
    expect(
      lines(
        workload(
          "StatefulSet",
          { podManagementPolicy: "Parallel" },
          { readyReplicas: 5 },
        ),
        newImage,
      ),
    ).toEqual([REPLACES])
  })
})

describe("DaemonSet", () => {
  it("takes the count from status, rounding percentages up", () => {
    expect(lines(workload("DaemonSet"), newImage)).toEqual([
      "effect: Replaces all 3 pods, up to 1 unavailable",
    ])
    expect(
      lines(
        workload("DaemonSet", {
          updateStrategy: { rollingUpdate: { maxUnavailable: "40%" } },
        }),
        newImage,
      ),
    ).toEqual(["effect: Replaces all 3 pods, up to 2 unavailable"])
    expect(
      lines(
        workload("DaemonSet", {
          updateStrategy: { rollingUpdate: { maxUnavailable: 0, maxSurge: 1 } },
        }),
        newImage,
      ),
    ).toEqual(["effect: Replaces all 3 pods, new pods start first"])
  })

  it("writes for edits changing where Pods are placed that it is based on the current count", () => {
    const [item] =
      forecast(workload("DaemonSet"), (copy) => {
        ;(specOf(copy).template as { spec: Json }).spec.nodeSelector = {
          a: "b",
        }
      }) ?? []
    expect(item.details.join()).toContain("The number of nodes may change")
  })

  it("cannot decide without a count in status", () => {
    expect(lines({ ...workload("DaemonSet"), status: {} }, newImage)).toEqual([
      UNKNOWN,
    ])
  })
})

it.each([
  ["Job", "batch/v1"],
  ["ReplicaSet", "apps/v1"],
  // A kind of the same name in another API group.
  ["Deployment", "example.com/v1"],
])(
  "%s (%s) is excluded as it is not a kind replaced in order",
  (kind, apiVersion) => {
    const before = { ...workload("Deployment"), kind, apiVersion }
    expect(forecast(before, newImage)).toBeNull()
  },
)

it("writes up to 5 changed fields and the remaining count, without values", () => {
  const [item] =
    forecast(workload("Deployment"), (copy) => {
      container(copy).env = Array.from({ length: 7 }, (_, at) => ({
        name: `V${at}`,
        value: "top-secret",
      }))
    }) ?? []
  expect(item.details[0]).toMatch(/^Changed fields: (\S+, ){4}\S+ and 3 more$/)
  expect(JSON.stringify(item)).not.toContain("top-secret")
})

it("the closed-row sentence separates counts of effects, warnings and others", () => {
  const item = (tone: "effect" | "warning" | "note") => ({
    id: tone,
    group: "counts" as const,
    tone,
    text: "",
    details: [],
  })
  const summary = (items: ReturnType<typeof item>[]) =>
    forecastSummary({ state: "ready", items })
  expect(
    summary([item("effect"), item("effect"), item("effect"), item("warning")]),
  ).toBe("If you save: 3 effects, 1 warning")
  expect(summary([item("note")])).toBe("If you save: 1 note")
  expect(summary([])).toBe("If you save: nothing to report")
  expect(forecastSummary({ state: "unchanged" })).toBe(
    "If you save: no changes",
  )
  expect(forecastSummary({ state: "invalid" })).toBe(
    "If you save: fix the errors to see the effects",
  )
  expect(
    sortForecasts([
      { ...item("effect"), group: "times" },
      { ...item("effect"), group: "removes" },
      { ...item("effect"), group: "recreates" },
    ]).map(({ group }) => group),
  ).toEqual(["removes", "recreates", "times"])
})
