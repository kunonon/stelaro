import { expect, it } from "vitest"
import { conditionState, summarizeConditions } from "@/domain/conditions"

const state = (
  kind: string,
  type: string,
  status: string,
  reason = "",
): string => {
  const [group, name] = kind.split("/")
  return conditionState(group, name, { type, status, reason })
}

it("distinguishes per kind the conditions where True is normal from those where True is abnormal", () => {
  expect(state("apps/Deployment", "Available", "True")).toBe("normal")
  expect(state("apps/Deployment", "Available", "False")).toBe("abnormal")
  expect(state("/Node", "DiskPressure", "False")).toBe("normal")
  expect(state("/Node", "DiskPressure", "True")).toBe("abnormal")
  expect(state("batch/Job", "Failed", "True")).toBe("abnormal")
  expect(state("argoproj.io/ApplicationSet", "ErrorOccurred", "True")).toBe(
    "abnormal",
  )
  // Ready=True is normal even for unknown kinds (CRDs).
  expect(state("example.com/Widget", "Ready", "False")).toBe("abnormal")
})

it("an unknown type, another kind's type, or a deliberate stop mark is neither abnormal nor normal", () => {
  expect(state("example.com/Widget", "Synced", "False")).toBe("unknown")
  expect(state("example.com/Node", "DiskPressure", "True")).toBe("unknown")
  expect(state("example.com/Widget", "constructor", "True")).toBe("unknown")
  expect(state("batch/Job", "Suspended", "True")).toBe("unknown")
  // A paused Deployment.
  expect(
    state("apps/Deployment", "Progressing", "Unknown", "DeploymentPaused"),
  ).toBe("unknown")
  expect(
    state(
      "autoscaling/HorizontalPodAutoscaler",
      "ScalingActive",
      "False",
      "ScalingDisabled",
    ),
  ).toBe("unknown")
})

it("Ready=False on a finished Pod is normal; Ready=Unknown on a Node that stopped reporting is abnormal", () => {
  expect(state("/Pod", "Ready", "False", "PodCompleted")).toBe("normal")
  expect(state("/Pod", "Ready", "False", "PodFailed")).toBe("abnormal")
  expect(state("/Node", "Ready", "Unknown")).toBe("abnormal")
  expect(state("example.com/Widget", "Ready", "Unknown")).toBe("unknown")
})

it("treats an Argo CD Application type ending in Error or Warning as abnormal", () => {
  expect(state("argoproj.io/Application", "SyncError", "")).toBe("abnormal")
  expect(state("argoproj.io/Application", "OrphanedResourceWarning", "")).toBe(
    "abnormal",
  )
  expect(state("argoproj.io/Application", "Other", "")).toBe("unknown")
})

it("the summary is one of the abnormal count, all normal, or just the count", () => {
  const summary = (...statuses: [string, string][]) =>
    summarizeConditions(
      "",
      "Node",
      statuses.map(([type, status]) => ({ type, status, reason: "" })),
    )
  expect(summary(["Ready", "True"], ["DiskPressure", "True"])).toEqual({
    text: "1 of 2 conditions not normal",
    abnormal: true,
  })
  expect(summary(["Ready", "True"], ["DiskPressure", "False"])).toEqual({
    text: "2 conditions, all normal",
    abnormal: false,
  })
  expect(summary(["Ready", "True"]).text).toBe("1 condition, normal")
  expect(summary(["Ready", "True"], ["Custom", "False"]).text).toBe(
    "2 conditions",
  )
})
