import { expect, it } from "vitest"
import {
  autoscalerForecasts,
  autoscalerOf,
  changesReplicas,
} from "@/domain/autoscaler"

const hpa = (name: string, spec: object = {}, target: object = {}) =>
  autoscalerOf({
    metadata: { name },
    spec: {
      maxReplicas: 10,
      scaleTargetRef: {
        apiVersion: "apps/v1",
        kind: "Deployment",
        name: "web",
        ...target,
      },
      ...spec,
    },
  })
const deployment = (replicas?: number) => ({
  apiVersion: "apps/v1",
  kind: "Deployment",
  metadata: { name: "web" },
  spec: { replicas },
})
const change = (from?: number, to?: number) => ({
  before: deployment(from),
  edited: deployment(to),
  after: deployment(to),
  checked: false,
})
const texts = (...args: Parameters<typeof autoscalerForecasts>) =>
  autoscalerForecasts(...args).map(({ text }) => text)

it("shows all HPAs whose target group, kind and name all match", () => {
  expect(
    texts(
      [
        hpa("a"),
        hpa("b"),
        hpa("other-name", {}, { name: "api" }),
        hpa("other-kind", {}, { kind: "StatefulSet" }),
        hpa("other-group", {}, { apiVersion: "example.com/v1" }),
      ],
      change(3, 5),
    ),
  ).toEqual([
    "HorizontalPodAutoscaler a sets spec.replicas and may change it back.",
    "HorizontalPodAutoscaler b sets spec.replicas and may change it back.",
  ])
  expect(
    autoscalerForecasts([hpa("a", { minReplicas: 2 })], change(3, 5))[0]
      .details,
  ).toEqual(["HorizontalPodAutoscaler a keeps between 2 and 10 replicas."])
})

it("0 stops it and returning from 0 resumes adjusting. An HPA with minimum 0 does not stop at 0", () => {
  expect(texts([hpa("a")], change(3, 0))).toEqual([
    "Setting replicas to 0 stops HorizontalPodAutoscaler a from scaling this resource until replicas is raised again.",
  ])
  expect(texts([hpa("a")], change(0, 3))).toEqual([
    "HorizontalPodAutoscaler a starts scaling this resource again and may change spec.replicas.",
  ])
  expect(texts([hpa("a", { minReplicas: 0 })], change(3, 0))).toEqual([
    "HorizontalPodAutoscaler a sets spec.replicas and may change it back.",
  ])
})

it("not shown unless replicas changes. Removing the field counts as a change", () => {
  expect(texts([hpa("a")], change(3, 3))).toEqual([])
  expect(changesReplicas(change(3, 3))).toBe(false)
  expect(changesReplicas(change(3, undefined))).toBe(true)
  for (const state of ["unchanged", "invalid"] as const) {
    expect(changesReplicas(state)).toBe(false)
    expect(texts([hpa("a")], state)).toEqual([])
  }
})
