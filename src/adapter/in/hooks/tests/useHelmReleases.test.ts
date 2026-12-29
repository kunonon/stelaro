import { act, cleanup, renderHook } from "@testing-library/react"
import { afterEach, expect, it } from "vitest"
import { useHelmReleases } from "@/adapter/in/hooks/useHelmReleases"

afterEach(cleanup)

const revision = (name: string, version = 1, namespace = "shop") => ({
  metadata: {
    name: `${name}.v${version}`,
    namespace,
    uid: `${namespace}/${name}.v${version}`,
    labels: {
      owner: "helm",
      name,
      version: String(version),
      status: "deployed",
    },
  },
})
const refused = (error: string, code = 403) => ({
  kind: "refused",
  code,
  error,
  retryable: false,
})

type Props = Parameters<typeof useHelmReleases>[0]

function render(answers: {
  secrets: unknown[]
  list?: unknown
  denied?: string[]
  hold?: boolean
}) {
  const lists: unknown[] = []
  const charts: string[] = []
  // While `hold` is true, keeps the chart version responses pending.
  const release: (() => void)[] = []
  const api = {
    readObjects: async (_: string, __: unknown, options: unknown) => {
      lists.push(options)
      const { namespace } = options as { namespace?: string }
      return (
        answers.list ?? {
          kind: "read",
          readAt: 1,
          table: {
            columns: [],
            truncated: false,
            rows: (answers.secrets as ReturnType<typeof revision>[])
              .filter(
                ({ metadata }) =>
                  !namespace || metadata.namespace === namespace,
              )
              .map((object) => ({ object })),
          },
        }
      )
    },
    helmChart: async (_: string, namespace: string, secret: string) => {
      charts.push(`${namespace}/${secret}`)
      if (answers.hold)
        await new Promise<void>((resolve) => release.push(resolve))
      return answers.denied?.includes(namespace)
        ? refused("secrets is forbidden")
        : {
            kind: "read",
            readAt: 1,
            content: { name: secret, version: "1.0", appVersion: null },
            problem: null,
          }
    },
  } as unknown as Props["api"]
  const initialProps: Props = {
    api,
    connectionId: "c1",
    active: true,
    scope: null,
    reconnects: 0,
    changes: 0,
    refusals: new Map(),
    brief: (reason) => reason,
  }
  const hook = renderHook(useHelmReleases, { initialProps })
  const settle = () =>
    act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 5))
    })
  return {
    result: hook.result,
    settle,
    lists,
    charts,
    release,
    update: async (next: Partial<Props>) => {
      Object.assign(initialProps, next)
      hook.rerender({ ...initialProps })
      await settle()
    },
  }
}

const textOf = (notes: { text: string }[]) =>
  notes.map(({ text }) => text).join("\n")

it("builds the list from labels only, and reads chart versions of the latest revisions only", async () => {
  const { result, settle, lists, charts } = render({
    secrets: [revision("web", 1), revision("web", 2), revision("api")],
  })
  await settle()
  expect(lists).toEqual([
    {
      namespace: undefined,
      labelSelector: "owner=helm",
      // Including anything outside metadata would put the Secret body in the rows.
      fields: expect.arrayContaining(["metadata/labels"]),
    },
  ])
  const { fields } = lists[0] as { fields: string[] }
  expect(fields.every((field) => field.startsWith("metadata/"))).toBe(true)
  expect(charts).toEqual(["shop/api.v1", "shop/web.v2"])
  expect(result.current.charts.get("shop/web.v2")).toMatchObject({
    state: "read",
    chart: { version: "1.0" },
  })
  expect(textOf(result.current.notes)).toContain("ConfigMaps or SQL")
})

it("reads chart versions of only the added revisions on a refresh", async () => {
  const answers = { secrets: [revision("web", 1)] }
  const { settle, charts, update, lists } = render(answers)
  await settle()
  answers.secrets = [revision("web", 1), revision("web", 2), revision("api")]
  await update({ changes: 1 })
  expect(lists).toHaveLength(2)
  expect(charts).toEqual(["shop/web.v1", "shop/api.v1", "shop/web.v2"])
})

it("keeps the previous rows and says they are stale when a refresh fails", async () => {
  const answers: Parameters<typeof render>[0] = {
    secrets: [revision("web", 1)],
  }
  const { result, settle, update } = render(answers)
  await settle()
  const { readAt } = result.current
  answers.list = refused("secrets is forbidden")
  await update({ changes: 1 })
  expect(result.current.releases).toHaveLength(1)
  expect(result.current.readAt).toBe(readAt)
  expect(textOf(result.current.notes)).toMatch(
    /Could not refresh the Helm releases\. Showing what was read at .+\. The cluster said: secrets is forbidden/,
  )
  // If reading fails after changing the scope, rows of the previous scope are not shown.
  await update({ scope: "shop" })
  expect(result.current.releases).toBeNull()
  answers.list = undefined
  await update({ changes: 2 })
  expect(textOf(result.current.notes)).not.toContain("Could not refresh")
})

it("does not say there are no releases when the list cannot be read", async () => {
  const { result, settle, charts } = render({
    secrets: [],
    list: refused("secrets is forbidden"),
  })
  await settle()
  expect(result.current.releases).toBeNull()
  expect(result.current.error).toBe(true)
  expect(textOf(result.current.notes)).toContain(
    "Can't tell which Helm releases exist. The cluster said: secrets is forbidden",
  )
  expect(charts).toEqual([])
})

it("does not send the rest in a refused namespace, and re-reads on Refresh and on reconnect", async () => {
  const many = Array.from({ length: 30 }, (_, at) => revision(`r${at + 10}`))
  const answers = {
    secrets: [...many, revision("z", 1, "blog")],
    denied: ["shop"],
  }
  const { result, settle, charts, update } = render(answers)
  await settle()
  // Up to the ones sent concurrently (6).
  expect(charts.filter((name) => name.startsWith("shop/"))).toHaveLength(6)
  expect(charts).toContain("blog/z.v1")
  expect(result.current.charts.get("shop/r39.v1")?.state).toBe("failed")
  expect(textOf(result.current.notes)).toContain(
    "Chart versions can't be read in shop. The cluster said: secrets is forbidden",
  )
  // Re-reading the list alone does not send them again.
  charts.length = 0
  await update({ changes: 1 })
  expect(charts).toEqual([])

  answers.denied = []
  act(() => result.current.refresh())
  await settle()
  expect(charts).toHaveLength(30)
  expect(result.current.charts.get("shop/r39.v1")?.state).toBe("read")
  expect(textOf(result.current.notes)).not.toContain("can't be read")

  answers.denied = ["shop"]
  answers.secrets.push(revision("late"))
  await update({ changes: 2 })
  answers.denied = []
  charts.length = 0
  await update({ reconnects: 1 })
  expect(charts).toEqual(["shop/late.v1"])
})

it("cancels what has not been sent yet when the scope changes or the UI is hidden", async () => {
  const answers = {
    secrets: [
      ...Array.from({ length: 20 }, (_, at) => revision(`r${at + 10}`)),
      revision("z", 1, "blog"),
    ],
    hold: true,
  }
  const { result, settle, charts, update, release } = render(answers)
  await settle()
  expect(charts).toHaveLength(6)
  await update({ scope: "blog" })
  answers.hold = false
  await act(async () => {
    for (const go of release) go()
  })
  await settle()
  // Only the 6 already sent and 1 in the current scope.
  expect(charts).toHaveLength(7)
  expect(result.current.releases?.map(({ key }) => key)).toEqual(["blog/z"])
  expect(
    result.current.releases?.map(
      ({ latest }) => result.current.charts.get(latest.uid)?.state,
    ),
  ).toEqual(["read"])

  // While hidden, does not read even if the scope changes.
  await update({ active: false, scope: null })
  expect(charts).toHaveLength(7)
  await update({ active: true })
  expect(charts).toHaveLength(21)
})

it("reads chart versions 100 at a time", async () => {
  const { result, settle, charts } = render({
    secrets: Array.from({ length: 130 }, (_, at) => revision(`r${at + 100}`)),
  })
  await settle()
  expect(charts).toHaveLength(100)
  const { action } =
    result.current.notes.find(({ id }) => id === "waiting") ?? {}
  expect(action?.label).toBe("Load 30 more")
  act(() => action?.onSelect())
  await settle()
  expect(charts).toHaveLength(130)
  expect(result.current.notes.some(({ id }) => id === "waiting")).toBe(false)
})
