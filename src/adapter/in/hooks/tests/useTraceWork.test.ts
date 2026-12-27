import { act, renderHook, waitFor } from "@testing-library/react"
import { expect, it } from "vitest"
import {
  runningPod,
  service,
  sliceKind,
  traceCluster,
} from "@/adapter/in/hooks/tests/trace-cluster"
import type { DetailWorkContext } from "@/adapter/in/hooks/useDetailWorks"
import { useTraceWork } from "@/adapter/in/hooks/useTraceWork"
import { POD_KIND } from "@/domain/resource"

it("does not read while waiting for the kind list, and reads once it arrives without pressing again", async () => {
  const web = runningPod("shop/web", { app: "web" }, "10.0.0.1")
  const { api, sent } = traceCluster([
    web,
    ...service(
      "shop/web",
      {
        clusterIP: "10.43.0.5",
        selector: { app: "web" },
        ports: [{ port: 80, targetPort: 8080 }],
      },
      [web],
    ),
  ])
  const { result, rerender } = renderHook(
    ({ listed }: { listed: boolean }) =>
      useTraceWork({
        api,
        connectionId: "c",
        target: { kind: POD_KIND, namespace: "shop", name: "web" },
        object: web,
        active: true,
        kinds: listed ? [sliceKind] : [],
        kindList: { unread: !listed, error: "", failed: [] },
        brief: (reason: string) => reason,
      } as unknown as DetailWorkContext),
    { initialProps: { listed: false } },
  )
  act(() => result.current?.onTextChange("http://web"))
  act(() => result.current?.onTrace())
  expect(result.current?.loading).toBe(true)
  expect(sent).toEqual([])
  rerender({ listed: true })
  await waitFor(() => expect(result.current?.trace).not.toBeNull())
  expect(result.current?.trace?.stages[2].state).toBe("done")
})
