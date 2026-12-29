import { act, cleanup, renderHook } from "@testing-library/react"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import {
  REFERENCE_CHECK_DELAY_MS,
  useReferenceProblems,
} from "@/adapter/in/hooks/useReferenceProblems"
import { parseManifest } from "@/domain/manifest"
import type { ClusterApi } from "@/port/cluster-api"

beforeEach(() => {
  vi.useFakeTimers()
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

const brief = (reason: string) => reason
const podOf = (secrets: string[], note = "a") => `apiVersion: v1
kind: Pod
metadata:
  name: web
  annotations:
    note: ${note}
spec:
  containers:
    - name: app
      envFrom:
${secrets.map((name) => `        - secretRef:\n            name: ${name}`).join("\n")}
`

function setup(
  code: (name: string) => number | null = () => 404,
  retryable = false,
) {
  const calls: string[] = []
  const api = {
    readObject: async () => {
      throw new Error("not used")
    },
    checkSecret: async (_: string, namespace: string, name: string) => {
      calls.push(`${namespace}/${name}`)
      const refused = code(name)
      return refused === null
        ? { kind: "read" as const, readAt: 1, missing: [] }
        : {
            kind: "refused" as const,
            code: refused,
            error: `code ${refused} for ${name}`,
            retryable,
          }
    },
  } as unknown as ClusterApi
  const refusals = new Map<string, string>()
  const { result, rerender } = renderHook(
    ({
      text,
      active,
      reloads,
    }: {
      text: string
      active: boolean
      reloads: number
    }) =>
      useReferenceProblems(api, "c1", {
        problems: [],
        manifest: parseManifest(text).value,
        text,
        namespace: "shop",
        active,
        reconnects: 0,
        reloads,
        refusals,
        brief,
      }),
    { initialProps: { text: podOf(["db"]), active: false, reloads: 0 } },
  )
  return {
    calls,
    result,
    show: (text: string, active = true, reloads = 0) =>
      rerender({ text, active, reloads }),
    tick: (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms)),
  }
}

it("does not check until 1 second after editing starts, and does not ask about names while typing", async () => {
  const { calls, result, show, tick } = setup()
  await tick(5_000)
  expect(calls).toEqual([])
  for (const name of ["d", "db", "db-"]) {
    show(podOf([name]))
    await tick(REFERENCE_CHECK_DELAY_MS - 1)
  }
  show(podOf(["db-main"]))
  await tick(REFERENCE_CHECK_DELAY_MS)
  expect(calls).toEqual(["shop/db-main"])
  expect(result.current).toEqual([
    expect.objectContaining({
      severity: "warning",
      message: 'Secret "db-main" was not found in namespace shop.',
      startLine: 12,
    }),
  ])
})

it("does not re-read while the set of references is the same, even when typing other lines or passing through unparseable half-written states", async () => {
  const { calls, result, show, tick } = setup()
  show(podOf(["db"]))
  await tick(REFERENCE_CHECK_DELAY_MS)
  show(podOf(["db"], "b"))
  await tick(REFERENCE_CHECK_DELAY_MS)
  expect(result.current).toHaveLength(1)
  show(`${podOf(["db"])}  broken: [`)
  expect(result.current).toEqual([])
  await tick(REFERENCE_CHECK_DELAY_MS)
  show(podOf(["db"], "c"))
  await tick(REFERENCE_CHECK_DELAY_MS)
  expect(result.current).toHaveLength(1)
  expect(calls).toEqual(["shop/db"])
})

it("remembers a 403 for one Secret without resending, and reads other Secrets", async () => {
  const { calls, result, show, tick } = setup((name) =>
    name === "locked" ? 403 : null,
  )
  show(podOf(["locked", "open"]))
  await tick(REFERENCE_CHECK_DELAY_MS)
  expect(calls).toEqual(["shop/locked", "shop/open"])
  expect(result.current).toEqual([
    expect.objectContaining({
      severity: "info",
      message:
        'Could not check Secret "locked" in namespace shop: code 403 for locked',
    }),
  ])
  show(podOf(["locked", "open", "new"]))
  await tick(REFERENCE_CHECK_DELAY_MS)
  expect(calls.slice(2)).toEqual(["shop/open", "shop/new"])
  expect(result.current).toHaveLength(1)
})

it.each(["creating something in this tab", "returning to the YAML tab"])(
  "%s checks again, and the warning goes away after the missing object is created",
  async (how) => {
    let made = false
    const { calls, result, show, tick } = setup(() => (made ? null : 404))
    show(podOf(["db"]))
    await tick(REFERENCE_CHECK_DELAY_MS)
    expect(result.current).toHaveLength(1)
    made = true
    if (how.startsWith("YAML")) {
      show(podOf(["db"]), false)
      show(podOf(["db"]))
    } else show(podOf(["db"]), true, 1)
    await tick(0)
    expect(result.current).toEqual([])
    expect(calls).toEqual(["shop/db", "shop/db"])
  },
)

it("checks again after a while for failures that may pass with waiting, and stops once passed", async () => {
  let code: number | null = 503
  const { calls, result, show, tick } = setup(() => code, true)
  show(podOf(["db"]))
  await tick(REFERENCE_CHECK_DELAY_MS)
  expect(result.current[0].message).toMatch(/^Could not check/)
  code = null
  await tick(30_000)
  await tick(0)
  expect(result.current).toEqual([])
  await tick(120_000)
  expect(calls).toHaveLength(2)
})

it("does not resend a 403 on a recheck either", async () => {
  const { calls, show, tick } = setup(() => 403)
  show(podOf(["db"]))
  await tick(REFERENCE_CHECK_DELAY_MS)
  show(podOf(["db"]), true, 1)
  await tick(0)
  expect(calls).toHaveLength(1)
})

it("rechecks and removes the finding on return after creating the reference in another app", async () => {
  let found = false
  const { calls, result, show, tick } = setup(() => (found ? null : 404))
  show(podOf(["db"]))
  await tick(REFERENCE_CHECK_DELAY_MS)
  expect(result.current).toHaveLength(1)
  found = true
  act(() => void window.dispatchEvent(new Event("focus")))
  await tick(0)
  expect(result.current).toEqual([])
  expect(calls).toHaveLength(2)
  // While off screen, does not read even on returning.
  show(podOf(["db"]), false)
  act(() => void window.dispatchEvent(new Event("focus")))
  await tick(0)
  expect(calls).toHaveLength(2)
})
