import { act, renderHook, waitFor } from "@testing-library/react"
import { expect, it, vi } from "vitest"
import {
  runningPod,
  service,
  sliceKind,
  traceCluster,
} from "@/adapter/in/hooks/tests/trace-cluster"
import { useConnectionTest } from "@/adapter/in/hooks/useConnectionTest"
import type { DetailWorkContext } from "@/adapter/in/hooks/useDetailWorks"
import type { RunOutcome } from "@/domain/container-run"
import { POD_KIND } from "@/domain/resource"
import type { ClusterApi } from "@/port/cluster-api"

const web = runningPod("shop/web", { app: "web" }, "10.0.0.1")
const caller = {
  ...runningPod("shop/caller", {}, "10.0.0.9"),
  status: {
    phase: "Running",
    containerStatuses: [{ name: "app", state: { running: {} } }],
  },
}
const items = [
  web,
  ...service(
    "shop/web",
    {
      clusterIP: "10.43.0.5",
      selector: { app: "web" },
      ports: [
        { name: "dns", port: 53, protocol: "UDP" },
        { port: 80, targetPort: 8080 },
      ],
    },
    [web],
  ),
]
const connected: RunOutcome = {
  kind: "finished",
  readAt: 0,
  exitCode: 0,
  stdout: "@ nc\n~ 1.00\nopen\n= 0\n~ 1.00\n",
  stderr: "",
  truncated: false,
}

function setup(host = "") {
  const { api } = traceCluster(items)
  const answers: ((outcome: RunOutcome) => void)[] = []
  const testConnection = vi.fn<ClusterApi["testConnection"]>(
    () =>
      new Promise((resolve) => {
        answers.push(resolve)
      }),
  )
  const { result } = renderHook(() =>
    useConnectionTest(
      {
        api: { ...api, testConnection },
        connectionId: "c",
        target: { kind: POD_KIND, namespace: "shop", name: "caller" },
        object: caller,
        active: true,
        readOnly: false,
        kinds: [sliceKind],
        kindList: { unread: false, error: "", failed: [] },
        brief: (reason: string) => reason,
      } as unknown as DetailWorkContext,
      host,
    ),
  )
  const answer = (outcome: RunOutcome) =>
    act(async () => answers.shift()?.(outcome))
  return { result, testConnection, answer }
}

const states = (result: ReturnType<typeof setup>["result"]) =>
  result.current.rows?.map(({ state }) => state)

it("reads the Service and shows the steps, running nothing until pressed", async () => {
  const { result, testConnection } = setup("web.shop.svc.cluster.local")
  expect(result.current.service).toBe("web")
  act(() => result.current.onFind())
  expect(result.current.finding).toBe(true)
  await waitFor(() => expect(result.current.plan).not.toBeNull())
  expect(result.current.plan).toMatchObject({
    port: 80,
    container: "app",
    checks: [
      { command: "getent hosts web.shop.svc" },
      { command: "nc -z -vv -w 5 10.43.0.5 80" },
      { command: "nc -z -vv -w 5 10.0.0.1 8080" },
    ],
  })
  expect(testConnection).not.toHaveBeenCalled()
})

it("runs one at a time, showing progress while waiting and not allowing a second press", async () => {
  const { result, testConnection, answer } = setup("web")
  act(() => result.current.onFind())
  await waitFor(() => expect(result.current.plan).not.toBeNull())
  act(() => result.current.onRun())
  expect(result.current.progress).toEqual({ done: 0, total: 3 })
  expect(result.current.blocked).toBe("The test is running")
  expect(states(result)).toEqual(["running", "waiting", "waiting"])
  act(() => result.current.onRun())
  expect(testConnection).toHaveBeenCalledTimes(1)
  await answer({
    kind: "notStarted",
    code: null,
    error: "exec is forbidden",
    noShell: false,
  })
  expect(states(result)).toEqual(["notTested", "running", "waiting"])
  expect(result.current.rows?.[0].evidence).toEqual(["exec is forbidden"])
  expect(result.current.progress).toEqual({ done: 1, total: 3 })
  await answer(connected)
  await answer(connected)
  expect(states(result)).toEqual(["notTested", "ok", "ok"])
  expect(result.current.progress).toBeNull()
  expect(result.current.blocked).toBeNull()
  expect(testConnection.mock.calls[1].slice(1, 3)).toEqual([
    {
      namespace: "shop",
      pod: "caller",
      uid: "uid-shop/caller",
      container: "app",
    },
    { kind: "connect", host: "10.43.0.5", port: 80 },
  ])
})

it("stopping waits for the running one's result and does not run the rest", async () => {
  const { result, testConnection, answer } = setup("web")
  act(() => result.current.onFind())
  await waitFor(() => expect(result.current.plan).not.toBeNull())
  act(() => result.current.onRun())
  act(() => result.current.onStop())
  expect(result.current.stopping).toBe(true)
  expect(testConnection.mock.calls[0][4].aborted).toBe(true)
  await answer({
    kind: "stopped",
    reason: "cancelled",
    stopped: true,
    stdout: "",
    stderr: "",
    truncated: false,
  })
  expect(states(result)).toEqual(["notRun", "notRun", "notRun"])
  expect(testConnection).toHaveBeenCalledTimes(1)
  expect(result.current.progress).toBeNull()
})

it("a missing Service and an unreadable name become reasons, and an external name is not suggested", async () => {
  const { result } = setup("example.com")
  expect(result.current.service).toBe("")
  act(() => result.current.onServiceChange("http://web"))
  act(() => result.current.onFind())
  expect(result.current.problem).toContain("Enter the name of a Service")
  act(() => result.current.onServiceChange("nope.other"))
  expect(result.current.problem).toBe("")
  act(() => result.current.onFind())
  await waitFor(() =>
    expect(result.current.error).toBe(
      "There is no Service nope in namespace other.",
    ),
  )
  expect(result.current.plan).toBeNull()
})
