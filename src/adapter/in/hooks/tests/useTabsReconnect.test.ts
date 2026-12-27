import { act, cleanup, renderHook } from "@testing-library/react"
import { afterEach, expect, it } from "vitest"
import { useTabs } from "@/adapter/in/hooks/useTabs"
import type { ClientCertificate } from "@/domain/certificate"
import type { ClusterConnection, CredentialProblem } from "@/domain/cluster"
import {
  ConnectFailed,
  connectFailureOf,
  NO_OUTPUT,
} from "@/domain/connect-failure"
import type { ConnectionTarget } from "@/domain/tabs"
import type { AttemptOptions, Reconnected } from "@/port/cluster-api"

afterEach(cleanup)

const TARGET: ConnectionTarget = {
  source: { kind: "default" },
  context: "dev",
  fingerprint: null,
  awsProfile: null,
}
const CONNECTION: ClusterConnection = {
  id: "c1",
  context: "prod",
  server: "https://prod.example.com",
}

const VERSION = { gitVersion: "v1.34.0", major: "1", minor: "34" }

// Certificate newly read by reconnect.
const RENEWED: ClientCertificate = {
  kind: "read",
  notBefore: "2026-01-01T00:00:00Z",
  notAfter: "2027-01-01T00:00:00Z",
}

const NO_LOSS = { hasLoss: () => false, ask: () => {} }

// Fake port with a reconnect whose result can be decided later, and an authentication marker
// subscription to which the test can send lists.
function reconnectApi() {
  const calls: string[] = []
  const attempts: AttemptOptions[] = []
  const answers: { resolve: () => void; reject: (cause: unknown) => void }[] =
    []
  const watch = { emit: (_problems: CredentialProblem[]) => {}, stopped: 0 }
  const api = {
    disconnect: async () => {},
    reconnect: (connectionId: string, options: AttemptOptions = {}) =>
      new Promise<Reconnected>((resolve, reject) => {
        calls.push(connectionId)
        attempts.push(options)
        answers.push({
          resolve: () => resolve({ certificate: RENEWED, version: VERSION }),
          reject,
        })
      }),
    watchUnauthorized: async (
      onChange: (problems: CredentialProblem[]) => void,
    ) => {
      watch.emit = onChange
      onChange([])
      return () => {
        watch.stopped += 1
      }
    },
  }
  return { api, calls, answers, attempts, watch }
}

function renderConnected() {
  const fake = reconnectApi()
  const rendered = renderHook(() => useTabs(fake.api, NO_LOSS))
  const tabId = rendered.result.current.activeId
  act(() => rendered.result.current.connectTab(tabId, CONNECTION, TARGET))
  return { ...fake, ...rendered, tabId }
}

it("a successful reconnect advances the count, and it is pending while waiting", async () => {
  const { result, tabId, calls, answers } = renderConnected()

  act(() => void result.current.reconnectTab(tabId))
  expect(calls).toEqual(["c1"])
  expect(result.current.reconnectOf("c1")).toEqual({
    pending: true,
    error: null,
    output: NO_OUTPUT,
    count: 0,
  })

  await act(async () => answers[0].resolve())
  expect(result.current.reconnectOf("c1")).toEqual({
    pending: false,
    error: null,
    output: NO_OUTPUT,
    count: 1,
    certificate: RENEWED,
  })
  // It may have been updated while connected, so replaces it with the re-read version.
  expect(result.current.tabs[0].connection).toEqual({
    ...CONNECTION,
    version: VERSION,
  })
})

it("a failed reconnect keeps the reason, cleared by the next request", async () => {
  const { result, tabId, answers } = renderConnected()

  act(() => void result.current.reconnectTab(tabId))
  await act(async () =>
    answers[0].reject("The context prod is no longer in the kubeconfig"),
  )
  expect(result.current.reconnectOf("c1")).toEqual({
    pending: false,
    error: connectFailureOf("The context prod is no longer in the kubeconfig"),
    output: NO_OUTPUT,
    count: 0,
  })

  act(() => void result.current.reconnectTab(tabId))
  expect(result.current.reconnectOf("c1").error).toBeNull()
})

it("dismissReconnectError clears the failure reason without changing the count", async () => {
  const { result, tabId, answers } = renderConnected()

  act(() => void result.current.reconnectTab(tabId))
  await act(async () => answers[0].resolve())
  act(() => void result.current.reconnectTab(tabId))
  await act(async () => answers[1].reject("exec timed out"))
  expect(result.current.reconnectOf("c1").error?.message).toBe("exec timed out")

  act(() => result.current.dismissReconnectError(tabId))
  expect(result.current.reconnectOf("c1")).toEqual({
    pending: false,
    error: null,
    output: NO_OUTPUT,
    count: 1,
    certificate: RENEWED,
  })
})

it("discards a result arriving after cancel and uses only the result of the re-pressed attempt", async () => {
  const { result, tabId, answers } = renderConnected()

  act(() => void result.current.reconnectTab(tabId))
  act(() => result.current.cancelReconnect(tabId))
  expect(result.current.reconnectOf("c1").pending).toBe(false)
  await act(async () => answers[0].reject("exec timed out"))
  expect(result.current.reconnectOf("c1")).toEqual({
    pending: false,
    error: null,
    output: NO_OUTPUT,
    count: 0,
  })

  act(() => void result.current.reconnectTab(tabId))
  await act(async () => answers[1].resolve())
  expect(result.current.reconnectOf("c1").count).toBe(1)
})

it("discards the reconnect result of a closed tab and leaves no state", async () => {
  const { result, tabId, answers } = renderConnected()

  act(() => void result.current.reconnectTab(tabId))
  act(() => result.current.closeTab(tabId))
  await act(async () => answers[0].resolve())
  expect(result.current.reconnectOf("c1")).toEqual({
    pending: false,
    error: null,
    output: NO_OUTPUT,
    count: 0,
  })
})

it("appends auth command text during reconnect, and on failure keeps the stage and last few lines", async () => {
  const { result, tabId, answers, attempts } = renderConnected()
  act(() => void result.current.reconnectTab(tabId))
  act(() => attempts[0].onOutput?.("open the "))
  act(() => attempts[0].onOutput?.("browser\n"))
  expect(result.current.reconnectOf("c1").output.text).toBe(
    "open the browser\n",
  )

  const failure = {
    ...connectFailureOf("auth exec command failed"),
    stage: "authCommand" as const,
    output: "session expired",
  }
  await act(async () => answers[0].reject(new ConnectFailed(failure)))
  expect(result.current.reconnectOf("c1").error).toEqual(failure)
  expect(result.current.reconnectOf("c1").output).toBe(NO_OUTPUT)
})

it("cancelling or closing the tab also ends the running auth command", () => {
  const { result, tabId, attempts } = renderConnected()
  act(() => void result.current.reconnectTab(tabId))
  act(() => result.current.cancelReconnect(tabId))
  expect(attempts[0].signal?.aborted).toBe(true)

  act(() => void result.current.reconnectTab(tabId))
  expect(attempts[1].signal?.aborted).toBe(false)
  act(() => result.current.closeTab(tabId))
  expect(attempts[1].signal?.aborted).toBe(true)
})

it("receives connections with unusable credentials by subscription, and unsubscribes on stop", async () => {
  const { result, watch, unmount } = renderConnected()
  await act(async () => {})
  expect(result.current.credentialProblems.size).toBe(0)

  const stopped = (reason: string): CredentialProblem => ({
    connectionId: "c1",
    kind: "signInRequired",
    reason,
  })
  act(() => watch.emit([{ connectionId: "c1", kind: "rejected" }]))
  expect(result.current.credentialProblems.get("c1")?.kind).toBe("rejected")
  // Even for the same connection, re-renders when the reason changes.
  act(() => watch.emit([stopped("timed out")]))
  act(() => watch.emit([stopped("exit status: 3")]))
  expect(result.current.credentialProblems.get("c1")).toEqual(
    stopped("exit status: 3"),
  )
  act(() => watch.emit([]))
  expect(result.current.credentialProblems.size).toBe(0)

  expect(result.current.unauthorizedWatchError).toBe("")

  unmount()
  await act(async () => {})
  expect(watch.stopped).toBe(1)
})

it("returns the reason if the authentication refusal subscription cannot start", async () => {
  const fake = reconnectApi()
  const api = {
    ...fake.api,
    watchUnauthorized: async () => {
      throw "channel closed"
    },
  }
  const { result } = renderHook(() => useTabs(api, NO_LOSS))
  await act(async () => {})
  expect(result.current.unauthorizedWatchError).toBe("channel closed")
})
