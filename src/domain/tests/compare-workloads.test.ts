import { expect, it } from "vitest"
import {
  COMPARED_KINDS,
  compareWorkloads,
  type KindRows,
  retaggedContainers,
  runningImages,
} from "@/domain/compare-workloads"
import type { ResourceRow } from "@/domain/resource"

const kindOf = (name: string) => {
  const kind = COMPARED_KINDS.find((entry) => entry.kind === name)
  if (!kind) throw new Error(`${name} is missing`)
  return kind
}
const row = (name: string, spec: unknown): ResourceRow => ({
  key: name,
  name,
  namespace: "shop",
  cells: [],
  object: { metadata: { uid: `uid-${name}` }, spec },
})
const pods = (...images: [string, string][]) => ({
  spec: {
    containers: images.map(([name, image]) => ({ name, image })),
  },
})
const app = (name: string, image: string, replicas?: number) =>
  row(name, { replicas, template: pods(["app", image]) })
const read = (
  kind: string,
  rows: ResourceRow[],
  complete = true,
): KindRows => ({ kind: kindOf(kind), rows, complete })
const everyKind = (rows: KindRows[]) =>
  COMPARED_KINDS.map(
    (kind) =>
      rows.find((entry) => entry.kind === kind) ?? {
        kind,
        rows: [],
        complete: true,
      },
  )
const states = (left: KindRows[], right: KindRows[]) =>
  Object.fromEntries(
    compareWorkloads(everyKind(left), everyKind(right)).map((entry) => [
      entry.key,
      [
        entry.state,
        ...(entry.images ? ["images"] : []),
        ...(entry.replicas ? ["replicas"] : []),
      ].join(" "),
    ]),
  )

it("matches by kind and name, and separates image differences from replica count differences", () => {
  expect(
    states(
      [
        read("Deployment", [
          app("same", "web:1", 2),
          app("image", "web:1", 2),
          app("count", "web:1", 2),
          app("mine", "web:1"),
        ]),
      ],
      [
        read("Deployment", [
          app("same", "web:1", 2),
          app("image", "web:2", 2),
          app("count", "web:1", 5),
        ]),
        read("StatefulSet", [app("mine", "web:1")]),
      ],
    ),
  ).toEqual({
    "Deployment/same": "same",
    "Deployment/image": "different images",
    "Deployment/count": "different replicas",
    "Deployment/mine": "only-left",
    "StatefulSet/mine": "only-right",
  })
})

it("container order is not a difference. An unwritten replica count is treated as 1", () => {
  const [entry] = compareWorkloads(
    everyKind([
      read("Deployment", [
        row("web", { template: pods(["a", "x:1"], ["b", "y:1"]) }),
      ]),
    ]),
    everyKind([
      read("Deployment", [
        row("web", { replicas: 1, template: pods(["b", "y:1"], ["a", "x:1"]) }),
      ]),
    ]),
  )
  expect(entry.state).toBe("same")
})

it("CronJob compares the Job template images and has no replica count", () => {
  const cron = (image: string) =>
    row("report", {
      jobTemplate: { spec: { template: pods(["app", image]) } },
    })
  const [entry] = compareWorkloads(
    everyKind([read("CronJob", [cron("job:1")])]),
    everyKind([read("CronJob", [cron("job:2")])]),
  )
  expect(entry).toMatchObject({ state: "different", images: true })
  expect(entry.left?.replicas).toBeNull()
})

it("for a cut-off or unread kind, does not say something is only on one side", () => {
  const mine = read("Deployment", [app("mine", "web:1")])
  expect(states([mine], [read("Deployment", [], false)])).toEqual({
    "Deployment/mine": "unknown",
  })
  // Even if our side is cut off, it can be decided as long as the other side was read to the end.
  expect(
    states([{ ...mine, complete: false }], [read("Deployment", [])]),
  ).toEqual({ "Deployment/mine": "only-left" })
})

const digest = (char: string) => `sha256:${char.repeat(64)}`
const pod = (name: string, image: string, imageID: string) => ({
  spec: { containers: [{ name, image }] },
  status: { containerStatuses: [{ name, imageID }] },
})

it("groups running images by container and image", () => {
  expect(
    runningImages([
      pod("app", "web:1", `docker.io/web@${digest("a")}`),
      pod("app", "web:1", `docker.io/web@${digest("a")}`),
      pod("app", "web:1", digest("c")),
      pod("app", "web:2", `docker.io/web@${digest("b")}`),
      pod("app", "web:2", ""),
    ]),
  ).toEqual([
    {
      container: "app",
      image: "web:1",
      digests: [digest("a")],
      unreadable: true,
    },
    {
      container: "app",
      image: "web:2",
      digests: [digest("b")],
      unreadable: false,
    },
  ])
})

it("lists only containers with the same tag but different digests, ignoring registry name differences", () => {
  const running = (image: string, char: string) =>
    runningImages([pod("app", image, `registry/x@${digest(char)}`)])
  expect(
    retaggedContainers(running("dev/web:1", "a"), running("prod/web:1", "b")),
  ).toEqual(["app"])
  expect(
    retaggedContainers(running("web:1", "a"), running("web:1", "a")),
  ).toEqual([])
  expect(
    retaggedContainers(running("web:1", "a"), running("web:2", "b")),
  ).toEqual([])
  // Ones pinned by digest show up as an image difference.
  expect(
    retaggedContainers(
      running(`web@${digest("a")}`, "a"),
      running(`web@${digest("b")}`, "b"),
    ),
  ).toEqual([])
})
