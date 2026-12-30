import { describe, expect, it } from "vitest"
import { templateImpact } from "@/domain/template-impact"

const template = (image: string) => ({
  spec: { containers: [{ name: "app", image }] },
})
const impact = (
  [apiVersion, kind]: [string, string],
  before: object,
  after: object,
  checked = false,
) => {
  const of = (spec: object) => ({
    apiVersion,
    kind,
    metadata: { name: "web" },
    spec,
  })
  return templateImpact({
    before: of(before),
    edited: of(after),
    after: of(after),
    checked,
  })
}
const texts = (...args: Parameters<typeof impact>) =>
  impact(...args).map(({ tone, text }) => `${tone}: ${text}`)

describe("CronJob", () => {
  const CRON: [string, string] = ["batch/v1", "CronJob"]
  const spec = (image: string, extra: object = {}) => ({
    schedule: "0 * * * *",
    jobTemplate: { spec: { template: template(image) } },
    ...extra,
  })

  it("template changes take effect from the next Job", () => {
    expect(texts(CRON, spec("a:1"), spec("a:2"))).toEqual([
      "effect: Takes effect from the next Job. Running Jobs keep the old version",
    ])
    expect(
      impact(CRON, spec("a:1"), spec("a:2", { suspend: true }))[0].details,
    ).toEqual([
      "Changed fields: spec.jobTemplate.spec.template.spec.containers[app].image, spec.suspend",
      "The CronJob is suspended. No Job starts until you resume it or run it by hand.",
      "Based on your edits. Admission webhooks and controllers can change the result.",
    ])
  })

  it("a time-only change leaves it to the time warning and adds nothing", () => {
    expect(
      texts(CRON, spec("a:1"), spec("a:1", { schedule: "5 * * * *" })),
    ).toEqual([])
  })
})

describe.each<[string, string]>([
  ["apps/v1", "ReplicaSet"],
  ["v1", "ReplicationController"],
])("%s %s", (apiVersion, kind) => {
  const KIND: [string, string] = [apiVersion, kind]
  const spec = (image: string, extra: object = {}) => ({
    replicas: 2,
    template: template(image),
    ...extra,
  })

  it("template changes apply to Pods created next, listed with replica changes", () => {
    const text =
      "effect: Existing pods keep the old version. Only pods created from now on use the new template"
    expect(texts(KIND, spec("a:1"), spec("a:2"))).toEqual([text])
    expect(texts(KIND, spec("a:1"), spec("a:2", { replicas: 3 }))).toEqual([
      text,
      "effect: Scales from 2 to 3 pods",
    ])
  })

  it("an unchanged template means nothing is replaced, and unknown fields are not decided", () => {
    expect(
      texts(KIND, spec("a:1"), spec("a:1", { minReadySeconds: 5 })),
    ).toEqual(["note: Does not restart pods"])
    expect(texts(KIND, spec("a:1"), spec("a:1", { selector: {} }))).toEqual([
      "note: Can't tell if this restarts pods",
    ])
  })
})

describe("Job", () => {
  const JOB: [string, string] = ["batch/v1", "Job"]
  const spec = (image: string, extra: object = {}) => ({
    template: template(image),
    ...extra,
  })

  it("the template cannot change; undecided while suspended; after API server acceptance, from the next Pod", () => {
    expect(texts(JOB, spec("a:1"), spec("a:2"))).toEqual([
      "warning: The API server rejects this change. The pod template of a Job can't be changed. Create a new Job instead",
    ])
    const suspended = { suspend: true }
    expect(texts(JOB, spec("a:1", suspended), spec("a:2", suspended))).toEqual([
      "note: Can't tell if the API server accepts this change",
    ])
    expect(
      texts(JOB, spec("a:1", suspended), spec("a:2", suspended), true),
    ).toEqual([
      "effect: Only pods the Job creates from now on use the template",
    ])
  })

  it("parallelism and suspend can stop Pods, so it does not say nothing is replaced", () => {
    for (const extra of [{ parallelism: 0 }, { suspend: true }])
      expect(texts(JOB, spec("a:1"), spec("a:1", extra))).toEqual([
        "note: Can't tell if this restarts pods",
      ])
  })
})
