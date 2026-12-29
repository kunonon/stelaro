import { cleanup, renderHook } from "@testing-library/react"
import { afterEach, expect, it } from "vitest"
import {
  type ForecastContext,
  useManifestForecasts,
} from "@/adapter/in/hooks/useManifestForecasts"
import type { ForecastInput } from "@/domain/forecast"

afterEach(cleanup)

const deployment = (replicas: number) => ({
  apiVersion: "apps/v1",
  kind: "Deployment",
  metadata: { name: "web" },
  spec: { replicas },
})
const forecasts = (object: unknown, change: ForecastInput) =>
  renderHook(() =>
    useManifestForecasts({
      target: { namespace: "shop", name: "web" },
      kinds: [],
      kindList: { unread: false, error: "", failed: [] },
      object,
      change,
      created: [],
      brief: (reason: string) => reason,
    } as unknown as ForecastContext),
  ).result.current

it("lists the applicable forecasts, and returns that state while there are no changes or there are errors", () => {
  const before = deployment(3)
  const after = deployment(0)
  expect(
    forecasts(before, { before, edited: after, after, checked: false }),
  ).toMatchObject({
    state: "ready",
    items: [{ tone: "warning", text: "Scales from 3 to 0 pods" }],
  })
  expect(forecasts(before, "unchanged")).toEqual({ state: "unchanged" })
  expect(forecasts(before, "invalid")).toEqual({ state: "invalid" })
})

it("returns null for kinds where no forecast applies, without saying there is no impact", () => {
  for (const object of [null, { apiVersion: "v1", kind: "ConfigMap" }])
    expect(forecasts(object, "unchanged")).toBeNull()
})

it("shows that changing a CronJob template takes effect from the next Job", () => {
  const cronJob = (image: string) => ({
    apiVersion: "batch/v1",
    kind: "CronJob",
    metadata: { name: "web" },
    spec: {
      schedule: "0 * * * *",
      jobTemplate: {
        spec: { template: { spec: { containers: [{ name: "app", image }] } } },
      },
    },
  })
  const before = cronJob("a:1")
  const after = cronJob("a:2")
  expect(
    forecasts(before, { before, edited: after, after, checked: false }),
  ).toMatchObject({
    items: [
      {
        text: "Takes effect from the next Job. Running Jobs keep the old version",
      },
    ],
  })
})
