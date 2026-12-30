import { act, cleanup, renderHook, waitFor } from "@testing-library/react"
import { afterEach, expect, it } from "vitest"
import { useNamedPicker } from "@/adapter/in/hooks/tests/named-picker"
import type { KubeconfigSource } from "@/domain/cluster"
import type { LaunchRequest } from "@/domain/launch"

afterEach(cleanup)

function renderLaunched(launch: LaunchRequest) {
  const loaded: KubeconfigSource[] = []
  const calls = { connect: 0, auto: 0 }
  const unused = async (): Promise<never> => {
    throw new Error("unused")
  }
  const api = {
    listContexts: async (source: KubeconfigSource) => {
      loaded.push(source)
      return {
        contexts: ["dev", "staging"].map((name) => ({
          name,
          server: null,
          current: name === "dev",
          command: "aws eks get-token",
        })),
        missing: null,
        skipped: [],
      }
    },
    listRestoredContexts: unused,
    listFolderContexts: unused,
    listAwsProfiles: unused,
    waitUntilReachable: unused,
    disconnect: unused,
    connect: async () => {
      calls.connect += 1
      return unused()
    },
  }
  const desktop = { pickKubeconfigFile: unused, pickKubeconfigFolder: unused }
  const autoConnect = {
    enqueue: () => {
      calls.auto += 1
    },
  }
  const view = renderHook(() =>
    useNamedPicker(
      api,
      desktop,
      () => {},
      () => {},
      autoConnect,
      null,
      undefined,
      launch,
    ),
  )
  return { ...view, loaded, calls }
}

it("preselects the passed target and executes nothing until Connect is pressed", async () => {
  const { result, loaded, calls } = renderLaunched({
    kubeconfig: "/a:/b",
    context: "staging",
    namespace: "payments",
  })
  await waitFor(() => expect(result.current.selected).toBe("staging"))
  expect(loaded).toEqual([{ kind: "file", path: "/a:/b" }])
  expect(result.current.mode).toBe("file")
  expect(result.current.path).toBe("/a:/b")
  expect(result.current.restoreNotice).toBe("")
  expect(result.current.launchNamespace).toBe("payments")
  // Selecting another target does not use the passed namespace
  act(() => result.current.select("dev"))
  expect(result.current.launchNamespace).toBeNull()
  expect(calls).toEqual({ connect: 0, auto: 0 })
})

it("when the passed context is missing, reports it without preselecting another target", async () => {
  const { result } = renderLaunched({
    kubeconfig: null,
    context: "stagng",
    namespace: null,
  })
  await waitFor(() => expect(result.current.restoreNotice).not.toBe(""))
  expect(result.current.restoreNotice).toContain(
    '"stagng" given on the command',
  )
  expect(result.current.selected).toBe("")
})

it("selects the current-context when no context is written", async () => {
  const { result } = renderLaunched({
    kubeconfig: "/a",
    context: null,
    namespace: "payments",
  })
  await waitFor(() => expect(result.current.selected).toBe("dev"))
  expect(result.current.launchNamespace).toBe("payments")
})
