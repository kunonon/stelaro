import { expect, it } from "vitest"
import { localTrafficProblem, unreadyItems } from "@/domain/service-stages"

const PORT = {
  name: "",
  port: 80,
  protocol: "TCP",
  targetPort: 8080,
} as Parameters<typeof localTrafficProblem>[1]

it("a Node-local Service with terminating endpoints left on the Node is not asserted Broken", () => {
  const endpoint = (nodeName: string, conditions: object) => ({
    addresses: [nodeName],
    nodeName,
    conditions,
  })
  const problem = (conditions: object) =>
    localTrafficProblem(
      { spec: { internalTrafficPolicy: "Local" } },
      PORT,
      {
        items: [
          {
            ports: [{ name: "", port: 8080, protocol: "TCP" }],
            endpoints: [endpoint("n1", {}), endpoint("n2", conditions)],
          },
        ],
        truncated: false,
      },
      { spec: { nodeName: "n2" } },
    )
  expect(problem({})).toBeNull()
  expect(
    problem({ ready: false, serving: true, terminating: true })?.state,
  ).toBe("unknown")
  expect(
    problem({ ready: false, serving: false, terminating: true })?.state,
  ).toBe("failed")
})

it("endpoints of unknown state are Cannot tell, not Broken", () => {
  const line = (state: "Unknown" | "Not ready" | "Not an endpoint") => ({
    key: state,
    target: null,
    podStatus: "",
    state,
    addresses: [state],
    reasons: [],
  })
  const items = unreadyItems(
    {
      state: "unknown",
      text: "",
      reasons: [],
      notes: [],
      pods: [],
      others: 0,
      unready: [line("Unknown"), line("Not ready"), line("Not an endpoint")],
    },
    "shop",
  )
  expect(items.map(({ state }) => state)).toEqual([
    "unknown",
    "waiting",
    "failed",
  ])
})
