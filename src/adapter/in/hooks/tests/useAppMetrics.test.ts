import { act, renderHook, waitFor } from "@testing-library/react"
import { expect, it, vi } from "vitest"
import { useAppMetrics } from "@/adapter/in/hooks/useAppMetrics"
import type { DetailContext } from "@/adapter/in/hooks/useDetailSections"
import { POD_KIND } from "@/domain/resource"
import type { ClusterApi } from "@/port/cluster-api"

type Answer = Awaited<ReturnType<ClusterApi["podAppMetrics"]>>

const WORKLOAD_KIND = {
  ...POD_KIND,
  group: "apps",
  kind: "Deployment",
  plural: "deployments",
}

const pod = (annotations: object = {}, phase = "Running") => ({
  kind: "Pod",
  metadata: { uid: "u1", annotations },
  spec: { containers: [{ name: "app", ports: [{ containerPort: 8080 }] }] },
  status: { phase },
})
const hits = (readAt: number, value: string): Answer => ({
  kind: "read",
  readAt,
  samples: [
    { name: "hits", labels: [], value, kind: "counter", cumulative: true },
  ],
  truncated: false,
})

function show(object: unknown = pod(), extra: Partial<DetailContext> = {}) {
  // Responses do not arrive until the test returns them
  const waiting: ((answer: Answer) => void)[] = []
  const podAppMetrics = vi.fn<ClusterApi["podAppMetrics"]>(
    () => new Promise((resolve) => waiting.push(resolve)),
  )
  const context = {
    api: { podAppMetrics },
    connectionId: "c1",
    target: { kind: POD_KIND, namespace: "shop", name: "web" },
    object,
    podTable: null,
    podsError: "",
    brief: (reason: string) => reason,
    openTab: vi.fn(),
    ...extra,
  } as unknown as DetailContext
  const { result } = renderHook(() => useAppMetrics(context))
  const value = () => {
    if (!result.current) throw new Error("an unreadable kind")
    return result.current
  }
  const answer = async (...answers: Answer[]) => {
    await waitFor(() =>
      expect(waiting.length).toBeGreaterThanOrEqual(answers.length),
    )
    await act(async () => {
      for (const one of answers) waiting.shift()?.(one)
    })
  }
  return { value, answer, podAppMetrics, context }
}

const annotated = {
  "prometheus.io/port": "9000",
  "prometheus.io/path": "/stats",
}

it("reads the annotated targets only when pressed, showing the increase from the second time", async () => {
  const { value, answer, podAppMetrics } = show(pod(annotated))
  expect(podAppMetrics).not.toHaveBeenCalled()
  expect(value().ports).toEqual(["8080"])
  act(() => value().read())
  expect(podAppMetrics.mock.calls[0].slice(0, 3)).toEqual([
    "c1",
    { namespace: "shop", pod: "web", uid: "u1" },
    { port: 9000, path: "/stats" },
  ])
  // Until it arrives, do not look finished and do not send again
  expect(value()).toMatchObject({ busy: true, pods: null })
  act(() => value().read())
  expect(podAppMetrics).toHaveBeenCalledTimes(1)
  await answer(hits(1000, "10"))
  expect(value()).toMatchObject({ busy: false })
  expect(value().rows[0].cells[0]).toEqual({ value: "10", rate: "" })
  act(() => value().read())
  await answer(hits(3000, "14"))
  expect(value().rows[0].cells[0]?.rate).toBe("2/s")
  // Not compared with values read from another destination
  act(() => value().onChange({ path: "/other" }))
  act(() => value().read())
  await answer(hits(4000, "20"))
  expect(value().rows[0].cells[0]?.rate).toBe("")
})

it("a failure becomes a reason and the same operation retries", async () => {
  const { value, answer } = show(pod(annotated))
  act(() => value().read())
  await answer({
    kind: "refused",
    code: null,
    error: "connection refused",
    retryable: false,
  })
  expect(value().pods?.[0].error).toBe("connection refused")
  expect(value().blocked).toBeNull()
  act(() => value().read())
  await answer(hits(1, "1"))
  expect(value().pods?.[0].error).toBe("")
})

it("cancelling returns to the previous result without waiting for arrival", async () => {
  const { value, answer } = show(pod(annotated))
  act(() => value().read())
  await answer(hits(1000, "10"))
  act(() => value().read())
  act(() => value().cancel())
  await waitFor(() => expect(value().busy).toBe(false))
  expect(value().rows[0].cells[0]?.value).toBe("10")
})

it("shows why it cannot be read before sending", () => {
  const { value } = show()
  expect(value().blocked).toBe("Enter a port from 1 to 65535")
  act(() => value().onChange({ port: "80", path: "x" }))
  expect(value().blocked).toBe("The path must start with /")
  expect(show(pod(annotated, "Pending")).value().blocked).toBe(
    "This pod is not running",
  )
  const https = show(pod({ ...annotated, "prometheus.io/scheme": "https" }))
  expect(https.value().blocked).toContain("uses HTTPS")
  act(() => https.value().onChange({ port: "9001" }))
  expect(https.value().blocked).toBeNull()
})

it("for a workload, reads each running Pod and returns the done count", async () => {
  const row = (name: string, phase = "Running") => ({
    name,
    object: { metadata: { uid: `uid-${name}` }, status: { phase } },
  })
  const workload = {
    kind: "Deployment",
    metadata: { uid: "d1" },
    spec: {
      selector: { matchLabels: { app: "web" } },
      template: {
        metadata: { annotations: annotated },
        spec: { containers: [{ name: "app" }] },
      },
    },
  }
  const { value, answer, podAppMetrics } = show(workload, {
    target: { kind: WORKLOAD_KIND, namespace: "shop", name: "web" },
    podTable: { rows: [row("b"), row("a"), row("c", "Pending")] },
  } as unknown as Partial<DetailContext>)
  act(() => value().read())
  expect(value().progress).toEqual({ done: 0, total: 2 })
  await answer(hits(1, "1"))
  expect(value()).toMatchObject({
    busy: true,
    progress: { done: 1, total: 2 },
    pods: null,
  })
  await answer(hits(1, "2"))
  expect(value().pods?.map(({ name }) => name)).toEqual(["a", "b"])
  expect(value().rows[0].cells.map((cell) => cell?.value)).toEqual(["1", "2"])
  expect(podAppMetrics).toHaveBeenCalledTimes(2)
})
