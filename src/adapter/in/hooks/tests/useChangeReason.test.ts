import { act, cleanup, renderHook } from "@testing-library/react"
import { afterEach, expect, it } from "vitest"
import { useManifestEditor } from "@/adapter/in/hooks/useManifestEditor"
import type { ChangeOutcome } from "@/domain/change"
import type { ClusterApi } from "@/port/cluster-api"

afterEach(cleanup)

const CAUSE = "kubernetes.io/change-cause"
const deployment = (image: string, cause?: string, version = "7") => ({
  apiVersion: "apps/v1",
  kind: "Deployment",
  metadata: {
    name: "web",
    namespace: "shop",
    uid: "u1",
    resourceVersion: version,
    annotations: { team: "a", ...(cause && { [CAUSE]: cause }) },
  },
  spec: {
    replicas: 1,
    template: { spec: { containers: [{ name: "app", image }] } },
  },
})

function setup(source: object) {
  const sent: Record<string, Record<string, Record<string, unknown>>>[] = []
  const answers: (() => ChangeOutcome)[] = []
  const latest = { object: source }
  const api: Pick<
    ClusterApi,
    "applyManifest" | "listApiResources" | "getResource" | "readSchema"
  > = {
    readSchema: () => new Promise(() => {}),
    listApiResources: async () => null,
    getResource: async () => latest.object,
    applyManifest: async (_, manifest, __, dryRun) => {
      if (dryRun) return { kind: "done", warnings: [], object: manifest }
      sent.push(manifest as never)
      return (
        answers.shift()?.() ?? { kind: "done", warnings: [], object: manifest }
      )
    },
  }
  // Like the detail pane, the saved object becomes the next base
  const keep = (saved: unknown) => {
    latest.object = saved as object
    rerender({ source: latest.object })
  }
  const { result, rerender } = renderHook(
    ({ source }) =>
      useManifestEditor(api, "c1", "update", source, (saved) => keep(saved), {
        refresh: async () => {
          rerender({ source: latest.object })
          return latest.object
        },
      }),
    { initialProps: { source } },
  )
  const reason = () => {
    const reason = result.current.review?.reason
    if (!reason) throw new Error("there is no reason field")
    return reason
  }
  return {
    result,
    sent,
    answers,
    latest,
    reason,
    edit: (from: string, to: string) =>
      act(() => result.current.setText(result.current.text.replace(from, to))),
    check: () => act(() => result.current.check()),
    save: () => act(() => result.current.save()),
    type: (text: string) => act(() => reason().onChange(text)),
    causes: () => sent.map(({ metadata }) => metadata.annotations[CAUSE]),
  }
}

it("asks only on saves that change the template, and includes the written reason in the same save", async () => {
  const view = setup(deployment("web:1"))
  view.edit("replicas: 1", "replicas: 2")
  await view.check()
  expect(view.result.current.review?.reason).toBeNull()
  act(() => view.result.current.closeReview())

  view.edit("web:1", "web:2")
  await view.check()
  expect(view.reason()).toMatchObject({ value: "", existing: "" })
  view.type("  INC-1 ")
  await view.save()
  expect(view.causes()).toEqual(["INC-1"])
  expect(view.sent[0].metadata.annotations.team).toBe("a")
  // Does not carry into the next save
  view.edit("web:2", "web:3")
  await view.check()
  expect(view.reason()).toMatchObject({ value: "", existing: "INC-1" })
})

it("the previous reason stays if untouched, is removed if chosen and replaced if written", async () => {
  const saveWith = async (
    act: (view: ReturnType<typeof setup>) => void,
  ): Promise<unknown> => {
    const view = setup(deployment("web:1", "old reason"))
    view.edit("web:1", "web:2")
    await view.check()
    expect(view.reason().existing).toBe("old reason")
    act(view)
    await view.save()
    return view.causes()[0]
  }
  expect(await saveWith(() => {})).toBe("old reason")
  expect(
    await saveWith(({ reason }) => act(() => reason().onRemoveExisting(true))),
  ).toBeUndefined()
  expect(await saveWith(({ type }) => type("new"))).toBe("new")
})

it("an annotation rewritten in the body becomes the field's initial value", async () => {
  const view = setup(deployment("web:1", "old reason"))
  view.edit("web:1", "web:2")
  view.edit("old reason", "typed in YAML")
  await view.check()
  expect(view.reason()).toMatchObject({
    value: "typed in YAML",
    existing: "",
  })
  await view.save()
  expect(view.causes()).toEqual(["typed in YAML"])
})

it("emptying a body-rewritten annotation in the field shows that the body's reason remains; choosing removes it", async () => {
  for (const [remove, saved] of [
    [false, "typed in YAML"],
    [true, undefined],
  ] as const) {
    const view = setup(deployment("web:1", "old reason"))
    view.edit("web:1", "web:2")
    view.edit("old reason", "typed in YAML")
    await view.check()
    view.type("")
    expect(view.reason()).toMatchObject({
      value: "",
      existing: "typed in YAML",
    })
    act(() => view.reason().onRemoveExisting(remove))
    await view.save()
    expect(view.causes()).toEqual([saved])
  }
})

it("a typed reason survives returning to edit and merging after a conflict, and vanishes on discarding changes", async () => {
  const view = setup(deployment("web:1"))
  view.edit("web:1", "web:2")
  await view.check()
  view.type("INC-1")
  act(() => view.result.current.closeReview())
  view.edit("web:2", "web:3")
  await view.check()
  expect(view.reason().value).toBe("INC-1")

  view.answers.push(() => ({
    kind: "rejected",
    code: 409,
    error: "modified",
    conflict: true,
    replaced: false,
    changed: false,
    causes: [],
  }))
  view.latest.object = {
    ...deployment("web:1", undefined, "8"),
    spec: { ...deployment("web:1").spec, replicas: 5 },
  }
  await view.save()
  expect(view.result.current.review).toBeNull()
  act(() => view.result.current.merge?.onMerge())
  await view.check()
  expect(view.reason().value).toBe("INC-1")
  await view.save()
  expect(view.causes()).toEqual(["INC-1", "INC-1"])
  expect(view.sent[1].spec.replicas).toBe(5)

  view.edit("web:3", "web:4")
  await view.check()
  view.type("INC-2")
  act(() => view.result.current.revert())
  view.edit("web:3", "web:5")
  await view.check()
  expect(view.reason().value).toBe("")
})

it("an unanswered save is found done by comparing with the state including the reason", async () => {
  const view = setup(deployment("web:1"))
  view.edit("web:1", "web:2")
  await view.check()
  view.type("INC-1")
  view.answers.push(() => ({ kind: "unanswered", error: "timed out" }))
  await view.save()
  const applied = deployment("web:2", "INC-1", "8")
  view.latest.object = {
    ...applied,
    metadata: {
      ...applied.metadata,
      managedFields: [
        {
          manager: "stelaro",
          operation: "Update",
          apiVersion: "apps/v1",
          time: "2026-12-23T00:00:00Z",
          fieldsV1: { "f:metadata": {} },
        },
      ],
    },
  }
  await act(async () => view.result.current.unconfirmed?.onCheck())
  expect(view.result.current.unconfirmed?.checked?.result.answer).toBe(
    "applied",
  )
})
