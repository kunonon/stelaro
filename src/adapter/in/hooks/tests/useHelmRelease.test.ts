import { act, cleanup, renderHook } from "@testing-library/react"
import { afterEach, expect, it } from "vitest"
import { useHelmRelease } from "@/adapter/in/hooks/useHelmRelease"
import { RESOURCE_KINDS } from "@/domain/resource"

afterEach(cleanup)

const revision = (version: number) => ({
  metadata: {
    name: `web.v${version}`,
    namespace: "store",
    uid: `u${version}`,
    labels: {
      owner: "helm",
      name: "web",
      version: String(version),
      status: version === 3 ? "deployed" : "superseded",
    },
  },
})
const resource = (kind: string, name: string, rest: object = {}) => ({
  apiVersion: kind === "Deployment" ? "apps/v1" : "v1",
  kind,
  namespace: null,
  name,
  hook: null,
  ...rest,
})

type Props = Parameters<typeof useHelmRelease>[0]

function render() {
  const calls: string[] = []
  const read = (rest: object) => ({ kind: "read", readAt: 1, ...rest })
  const api = {
    readObjects: async (
      _: string,
      { plural }: { plural: string },
      options: {
        namespace?: string
        labelSelector?: string
        fieldSelector?: string
        fields: string[]
      },
    ) => {
      if (options.labelSelector)
        return read({
          table: {
            columns: [],
            truncated: false,
            rows: [1, 3, 2].map((version) => ({ object: revision(version) })),
          },
        })
      calls.push(
        `list ${plural} ${options.namespace} ${options.fieldSelector} ${options.fields}`,
      )
      return read({
        table: {
          columns: [],
          truncated: false,
          rows: options.fieldSelector === "metadata.name=kept" ? [{}] : [],
        },
      })
    },
    readObject: async (
      _: string,
      target: { kind: { plural: string }; namespace: string; name: string },
    ) => {
      calls.push(`get ${target.kind.plural} ${target.namespace}/${target.name}`)
      return target.name === "gone"
        ? { kind: "refused", code: 404, error: "not found", retryable: false }
        : target.name === "denied"
          ? { kind: "refused", code: 403, error: "forbidden", retryable: false }
          : read({ object: {} })
    },
    helmRelease: async (
      _: string,
      namespace: string,
      secret: string,
      reveal: boolean,
    ) => {
      calls.push(`release ${namespace}/${secret} ${reveal}`)
      return read({
        problem: null,
        content: {
          namespace: "shop",
          chart: null,
          description: "",
          values: { password: reveal ? "plain" : "<hidden>" },
          // The unmasked read does not return resources.
          resources: reveal
            ? []
            : [
                resource("Deployment", "web"),
                resource("ConfigMap", "gone"),
                resource("ConfigMap", "denied", { namespace: "other" }),
                resource("Secret", "kept"),
                resource("Secret", "lost"),
                resource("Thing", "unknown"),
                resource("Pod", "test", { hook: ["test"] }),
              ],
          unparsed: 0,
        },
      })
    },
    helmCompare: async (
      _: string,
      __: string,
      from: string,
      to: string,
      reveal: boolean,
    ) => {
      calls.push(`compare ${from} ${to} ${reveal}`)
      return read({
        problem: null,
        content: {
          values: [null, null],
          changes: [],
          unchanged: reveal ? 1 : 0,
          unparsed: [0, 0],
        },
      })
    },
  } as unknown as Props["api"]
  const props: Props = {
    api,
    connectionId: "c1",
    namespace: "store",
    name: "web",
    kinds: RESOURCE_KINDS,
    active: true,
    reconnects: 0,
    refusals: new Map(),
    brief: (reason) => reason,
  }
  const { result, rerender } = renderHook(useHelmRelease, {
    initialProps: props,
  })
  const run = async (action: () => void = () => {}) => {
    calls.length = 0
    act(action)
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 5))
    })
    return [...calls]
  }
  const reconnect = (reconnects: number) => rerender({ ...props, reconnects })
  return { result, run, calls, api, reconnect }
}

it("reads the latest revision masked, and reads it unmasked only when Reveal is clicked", async () => {
  const { result, run, calls } = render()
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 5))
  })
  expect(calls).toEqual(["release store/web.v3 false"])
  const values = () => result.current.content.value?.values
  expect(result.current.revisions.map(({ revision }) => revision)).toEqual([
    3, 2, 1,
  ])
  expect(values()).toEqual({ password: "<hidden>" })

  expect(await run(() => result.current.content.onReveal())).toEqual([
    "release store/web.v3 true",
  ])
  expect(values()).toEqual({ password: "plain" })
  // Hiding does not wait for a re-read.
  act(() => result.current.content.onHide())
  expect(values()).toEqual({ password: "<hidden>" })

  // Switching to another revision while revealed returns to the masked state. Going back to the
  // original revision does not leave it revealed.
  await run(() => result.current.content.onReveal())
  expect(await run(() => result.current.onSelect("u1"))).toEqual([
    "release store/web.v1 false",
  ])
  expect(values()).toEqual({ password: "<hidden>" })
  expect(await run(() => result.current.onSelect("u3"))).toEqual([
    "release store/web.v3 false",
  ])
  expect(result.current.content.revealed).toBe(false)
})

it("does not claim to be revealing until the Reveal read arrives, and allows requesting again after a failure", async () => {
  const { result, run, calls, api } = render()
  await run()
  const original = api.helmRelease
  let fail = (_: Error) => {}
  api.helmRelease = () =>
    new Promise((_, reject) => {
      fail = reject
    })
  await run(() => result.current.content.onReveal())
  const state = () => {
    const { revealed, revealing, error, value } = result.current.content
    return { revealed, revealing, error, values: value?.values }
  }
  const values = { password: "<hidden>" }
  expect(state()).toEqual({
    revealed: false,
    revealing: true,
    error: "",
    values,
  })
  await run(() => fail(new Error("timed out")))
  expect(state()).toEqual({
    revealed: false,
    revealing: false,
    error: "timed out",
    values,
  })

  api.helmRelease = original
  calls.length = 0
  expect(await run(() => result.current.content.onReveal())).toEqual([
    "release store/web.v3 true",
  ])
  expect(state()).toEqual({
    revealed: true,
    revealing: false,
    error: "",
    values: { password: "plain" },
  })
  // Resources stay as they were when read masked.
  expect(result.current.content.value?.resources).toHaveLength(7)
})

it("does not read unmasked contents on a Refresh after Reveal failed", async () => {
  const { result, run, calls, api } = render()
  await run()
  const original = api.helmRelease
  api.helmRelease = () => Promise.reject(new Error("timed out"))
  await run(() => result.current.content.onReveal())
  expect(result.current.content.error).toBe("timed out")

  api.helmRelease = original
  calls.length = 0
  await run(() => result.current.refresh())
  expect(calls).toContain("release store/web.v3 false")
  expect(calls).not.toContain("release store/web.v3 true")
  expect(result.current.content).toMatchObject({ revealed: false, error: "" })
})

it("does not read unmasked contents until clicked after Reveal failed, even after reconnecting or returning from another view", async () => {
  const { result, run, calls, api, reconnect } = render()
  await run()
  const { helmRelease, helmCompare } = api
  const fail = () => {
    api.helmRelease = () => Promise.reject(new Error("timed out"))
    api.helmCompare = (...args) =>
      args[4] ? Promise.reject(new Error("timed out")) : helmCompare(...args)
  }
  const recover = () => Object.assign(api, { helmRelease, helmCompare })
  const plain: string[] = []
  const step = async (action: () => void) => {
    await run(action)
    plain.push(...calls.filter((call) => call.endsWith(" true")))
  }

  fail()
  await step(() => result.current.content.onReveal())
  expect(result.current.content).toMatchObject({
    revealing: false,
    error: "timed out",
  })
  recover()
  await step(() => result.current.onViewChange("history"))
  await step(() => result.current.onViewChange("values"))
  await step(() => reconnect(1))
  expect(plain).toEqual([])
  expect(result.current.content).toMatchObject({ revealed: false, error: "" })

  const [to, from] = result.current.revisions ?? []
  await step(() => result.current.comparison.onCompare(from, to))
  fail()
  await step(() => result.current.comparison.onReveal())
  expect(result.current.comparison.error).toBe("timed out")
  recover()
  await step(() => reconnect(2))
  expect(plain).toEqual([])
  expect(result.current.comparison.revealed).toBe(false)

  // Pressing again reads it.
  await step(() => result.current.content.onReveal())
  expect(plain).toHaveLength(1)
  expect(result.current.content.revealed).toBe(true)
})

it("advances the completed count while checking existence", async () => {
  const { result, run, api } = render()
  await run()
  const waiting: (() => void)[] = []
  const original = api.readObject
  api.readObject = async (...args) => {
    await new Promise<void>((resolve) => waiting.push(resolve))
    return original(...args)
  }
  await run(() => result.current.onViewChange("resources"))
  const total = result.current.existence.progress.total
  expect(result.current.existence).toMatchObject({
    loading: true,
    progress: { done: total - waiting.length, total },
  })
  expect(waiting.length).toBeGreaterThan(0)
  await run(() => {
    for (const release of waiting) release()
  })
  expect(result.current.existence).toMatchObject({
    loading: false,
    progress: { done: total, total },
  })
})

it("checks existence only for the latest revision, when Resources is opened", async () => {
  const { result, run } = render()
  await run()
  expect(await run(() => result.current.onViewChange("resources"))).toEqual([
    "get deployments shop/web",
    "get configmaps shop/gone",
    "get configmaps other/denied",
    // Does not read the body of a Secret.
    "list secrets shop metadata.name=kept metadata/name",
    "list secrets shop metadata.name=lost metadata/name",
  ])
  const states = [...(result.current.existence.checks ?? [])].map(
    ([at, { state }]) => [at, state],
  )
  // Unknown kinds (5) and hooks (6) are not checked.
  expect(states).toEqual([
    [0, "found"],
    [1, "missing"],
    [2, "unknown"],
    [3, "found"],
    [4, "missing"],
  ])
  const later = await run(() => result.current.onSelect("u2"))
  expect(later).toEqual(["release store/web.v2 false"])
})

it("compares only when clicked, and reads masked at first", async () => {
  const { result, run } = render()
  expect((await run()).some((call) => call.startsWith("compare"))).toBe(false)
  const [latest, second, first] = result.current.revisions
  expect(
    await run(() => result.current.comparison.onCompare(first, latest)),
  ).toEqual(["compare web.v1 web.v3 false"])
  expect(await run(() => result.current.comparison.onReveal())).toEqual([
    "compare web.v1 web.v3 true",
  ])
  expect(result.current.comparison.value?.unchanged).toBe(1)
  // Changing to another pair returns to the masked state.
  expect(
    await run(() => result.current.comparison.onCompare(second, latest)),
  ).toEqual(["compare web.v2 web.v3 false"])
})

it("re-reads when Compare is clicked again for the same pair after the comparison failed", async () => {
  const { result, run, calls, api } = render()
  await run()
  const original = api.helmCompare
  api.helmCompare = async () => {
    throw new Error("timed out")
  }
  const [to, from] = result.current.revisions
  await run(() => result.current.comparison.onCompare(from, to))
  expect(result.current.comparison.error).toBe("timed out")

  api.helmCompare = original
  calls.length = 0
  expect(
    await run(() => result.current.comparison.onCompare(from, to)),
  ).toHaveLength(1)
  expect(result.current.comparison.error).toBe("")
  expect(result.current.comparison.value).not.toBeNull()
})
