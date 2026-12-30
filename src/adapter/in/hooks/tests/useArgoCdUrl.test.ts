import { act, cleanup, renderHook } from "@testing-library/react"
import { afterEach, expect, it } from "vitest"
import { useArgoCdUrl } from "@/adapter/in/hooks/useArgoCdUrl"
import type { ClusterApi } from "@/port/cluster-api"

afterEach(cleanup)

type Outcome = Awaited<ReturnType<ClusterApi["readObject"]>>

const APP = { namespace: "argocd", name: "web", controllerNamespace: "argocd" }

const read = (data: unknown): Outcome => ({
  kind: "read",
  readAt: 0,
  object: { data },
})
const refused = (code: number, error: string): Outcome => ({
  kind: "refused",
  code,
  error,
  retryable: false,
})

async function ask(outcome: Outcome, app = APP) {
  const { result } = renderHook(() =>
    useArgoCdUrl({ readObject: async () => outcome }, "c1"),
  )
  let answer: unknown
  await act(async () => {
    answer = await result.current.read(app)
  })
  return answer
}

it("when it cannot be opened, returns the reason without credentials written in the URL", async () => {
  const where = "the ConfigMap argocd-cm in namespace argocd"
  const problem = (reason: string) => ({
    problem: `Can't open Argo CD: ${reason}`,
  })
  expect(
    await ask(read({}), { ...APP, controllerNamespace: "" }),
  ).toMatchObject({
    problem: expect.stringContaining("status.controllerNamespace"),
  })
  expect(await ask(refused(404, "not found"))).toEqual(
    problem(`${where} was not found.`),
  )
  expect(await ask(refused(403, "configmaps is forbidden"))).toEqual(
    problem(`could not read ${where}: configmaps is forbidden`),
  )
  expect(await ask(read({}))).toEqual(problem(`${where} has no url.`))
  expect(await ask(read({ url: "ssh://user:secret@h.example" }))).toEqual(
    problem(`the url in ${where} is not an http or https URL.`),
  )
  expect(await ask(read({ url: "https://user:secret@h.example" }))).toEqual({
    url: "https://h.example/applications/web",
  })
})

it("discards the answer of a cancelled read", async () => {
  let answer: (outcome: Outcome) => void = () => {}
  const { result } = renderHook(() =>
    useArgoCdUrl(
      {
        readObject: () =>
          new Promise<Outcome>((resolve) => {
            answer = resolve
          }),
      },
      "c1",
    ),
  )
  let pending: Promise<unknown> = Promise.resolve()
  act(() => {
    pending = result.current.read(APP)
  })
  expect(result.current.reading).toBe(true)
  act(() => result.current.withdraw())
  expect(result.current.reading).toBe(false)
  await act(async () => {
    answer(read({ url: "https://h.example" }))
    expect(await pending).toBeNull()
  })
})
