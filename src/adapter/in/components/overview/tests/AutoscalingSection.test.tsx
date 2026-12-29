import { cleanup, render, screen } from "@testing-library/react"
import { afterEach, expect, it } from "vitest"
import { AutoscalingSection } from "@/adapter/in/components/overview/AutoscalingSection"
import { autoscalerOf } from "@/domain/autoscaler"
import { scalingStateOf } from "@/domain/autoscaler-status"

afterEach(cleanup)

it("shows the problem-state title only beside the section heading, and other states only in the body, once each", () => {
  const show = (type: string, status: string, reason: string) => {
    const object = {
      metadata: { name: "web" },
      status: {
        conditions: [{ type, status, reason, message: `${reason} message` }],
      },
    }
    render(
      <AutoscalingSection
        autoscaler={autoscalerOf(object)}
        namespace="shop"
        desired={null}
        state={scalingStateOf(object)}
        refresh={undefined}
        openRelated={() => null}
      />,
    )
  }
  show("ScalingActive", "False", "FailedGetResourceMetric")
  expect(screen.getAllByText("Cannot read metric")).toHaveLength(1)
  expect(screen.getByText("FailedGetResourceMetric message")).toBeTruthy()
  cleanup()
  show("ScalingLimited", "True", "TooManyReplicas")
  expect(screen.getAllByText("At maxReplicas")).toHaveLength(1)
})

it("does not write desired as 0 while replicas are undecided because metrics cannot be read", () => {
  const show = (currentReplicas: number) => {
    const object = {
      metadata: { name: "web" },
      status: {
        currentReplicas,
        desiredReplicas: 0,
        conditions: [
          {
            type: "ScalingActive",
            status: "False",
            reason: "FailedGetPodsMetric",
          },
        ],
      },
    }
    render(
      <AutoscalingSection
        autoscaler={autoscalerOf(object)}
        namespace="shop"
        desired={0}
        state={scalingStateOf(object)}
        refresh={undefined}
        openRelated={() => null}
      />,
    )
  }
  show(2)
  expect(screen.getByText("current 2, desired not determined")).toBeTruthy()
  cleanup()
  show(0)
  expect(screen.getByText("current 0, desired 0")).toBeTruthy()
})
