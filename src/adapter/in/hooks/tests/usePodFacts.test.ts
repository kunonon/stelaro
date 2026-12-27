import { cleanup, renderHook } from "@testing-library/react"
import { afterEach, expect, it } from "vitest"
import type { DetailContext } from "@/adapter/in/hooks/useDetailSections"
import { useStartup } from "@/adapter/in/hooks/usePodFacts"
import { POD_KIND } from "@/domain/resource"

afterEach(cleanup)

it("does not count elapsed time as earlier than the recorded times even if the machine clock is behind", () => {
  const scheduled = "2026-12-23T00:00:03Z"
  const object = {
    metadata: { creationTimestamp: "2026-12-23T00:00:00Z" },
    spec: { containers: [{ name: "app" }] },
    status: {
      conditions: [
        {
          type: "PodScheduled",
          status: "True",
          lastTransitionTime: scheduled,
        },
      ],
    },
  }
  const at = (readAt: number) =>
    renderHook(() =>
      useStartup({
        object,
        events: null,
        readAt,
        target: { kind: POD_KIND, namespace: "shop", name: "web" },
      } as unknown as DetailContext),
    ).result.current
  const slow = at(Date.parse(scheduled) - 8000)
  expect(slow?.asOf).toBe(Date.parse(scheduled))
  expect(slow?.summary).toBe("Not ready yet, 3s so far")
  expect(at(Date.parse(scheduled) + 4000)?.summary).toBe(
    "Not ready yet, 7s so far",
  )
})
