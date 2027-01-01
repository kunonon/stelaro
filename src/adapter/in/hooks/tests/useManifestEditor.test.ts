import { act, cleanup, renderHook } from "@testing-library/react"
import { useState } from "react"
import { afterEach, describe, expect, it, vi } from "vitest"
import { failureText } from "@/adapter/in/components/manifest-failure"
import { useManifestEditor } from "@/adapter/in/hooks/useManifestEditor"
import { NAMESPACE_CHECK_DELAY_MS } from "@/adapter/in/hooks/useResourceSearch"
import type { ChangeOutcome } from "@/domain/change"
import { uidOf } from "@/domain/overview"
import { RefusedError } from "@/domain/refused"
import { RESOURCE_CATEGORIES } from "@/domain/resource"
import type { ApplyMode, ClusterApi } from "@/port/cluster-api"

afterEach(cleanup)

// The port methods the hook uses. The kind query is used only when scope is passed for creation.
type Api = Pick<
  ClusterApi,
  "applyManifest" | "listApiResources" | "getResource" | "readSchema"
>

const CONFIG_MAP = {
  apiVersion: "v1",
  kind: "ConfigMap",
  metadata: { name: "a", namespace: "default", resourceVersion: "7" },
  data: { color: "red" },
}

// Used only when checking whether a create went through.
const unread: ClusterApi["getResource"] = async () => {
  throw "getResource is not faked"
}

// Check-only requests (dry-run) are accepted with the version as sent. Other requests are passed to
// apply.
const portOf = (apply: ClusterApi["applyManifest"]): Api => ({
  readSchema: () => new Promise(() => {}),
  listApiResources: async () => null,
  getResource: unread,
  applyManifest: async (connectionId, manifest, mode, dryRun) =>
    dryRun
      ? { kind: "done", warnings: [], object: manifest }
      : apply(connectionId, manifest, mode),
})

// Fake port that records what was requested to be applied. Check-only requests are not included.
function fakeApply() {
  const applied: { manifest: unknown; mode: ApplyMode }[] = []
  const api = portOf(async (_connectionId, manifest, mode) => {
    applied.push({ manifest, mode })
    return { kind: "done", warnings: [], object: manifest }
  })
  return { api, applied }
}

type Rendered = {
  current: ReturnType<typeof useManifestEditor>
}
// Checks, then saves. If rejected at the check, save does nothing.
async function reviewAndSave(result: Rendered) {
  await act(() => result.current.check())
  await act(() => result.current.save())
}
const reasonOf = (result: Rendered) => result.current.failure?.reason ?? ""

it("does not pass to the port text with errors, or text whose kind or name was changed", async () => {
  const { api, applied } = fakeApply()
  const { result } = renderHook(() =>
    useManifestEditor(api, "c1", "update", CONFIG_MAP, () => {}),
  )

  act(() => result.current.setText("kind: [oops\n"))
  await reviewAndSave(result)
  expect(result.current.hasErrors).toBe(true)
  expect(reasonOf(result)).toBe("Fix the errors in the manifest first")

  act(() => result.current.revert())
  expect(result.current.dirty).toBe(false)
  expect(reasonOf(result)).toBe("")
  act(() =>
    result.current.setText(result.current.text.replace("name: a", "name: b")),
  )
  await reviewAndSave(result)
  expect(reasonOf(result)).toContain("cannot be changed here")

  expect(applied).toEqual([])
})

it("passes the written text as is on creation", async () => {
  const { api, applied } = fakeApply()
  const template = {
    apiVersion: "v1",
    kind: "ConfigMap",
    metadata: { name: "" },
  }
  const saved: unknown[] = []
  const { result } = renderHook(() =>
    useManifestEditor(api, "c1", "create", template, (object) =>
      saved.push(object),
    ),
  )
  // While the name is empty, it is an error and cannot be saved.
  expect(result.current.hasErrors).toBe(true)

  act(() =>
    result.current.setText(
      result.current.text.replace('name: ""', "name: new"),
    ),
  )
  await act(() => result.current.save())

  const manifest = {
    apiVersion: "v1",
    kind: "ConfigMap",
    metadata: { name: "new" },
  }
  expect(applied).toEqual([{ manifest, mode: "create" }])
  expect(saved).toEqual([manifest])
})

it("does not call onSaved after saving when removed mid-save, and only requests recording of the saved version", async () => {
  let finish: () => void = () => {}
  const api = portOf(
    (_connectionId, manifest) =>
      new Promise((resolve) => {
        finish = () => resolve({ kind: "done", warnings: [], object: manifest })
      }),
  )
  const saved: unknown[] = []
  const recorded: unknown[] = []
  const { result, unmount } = renderHook(() =>
    useManifestEditor(
      api,
      "c1",
      "update",
      CONFIG_MAP,
      (object) => saved.push(object),
      { onRecorded: (_, before, after) => recorded.push({ before, after }) },
    ),
  )
  act(() => result.current.setText(result.current.text.replace("red", "blue")))

  await act(() => result.current.check())
  act(() => void result.current.save())
  unmount()
  await act(async () => finish())

  expect(saved).toEqual([])
  expect(recorded).toEqual([
    { before: CONFIG_MAP, after: { ...CONFIG_MAP, data: { color: "blue" } } },
  ])
})

it("takes the new text every time the source resource changes (re-read, after save) when there are no changes", () => {
  const { api } = fakeApply()
  const { result, rerender } = renderHook(
    ({ source }: { source: unknown }) =>
      useManifestEditor(api, "c1", "update", source, () => {}),
    { initialProps: { source: CONFIG_MAP as unknown } },
  )
  rerender({
    source: {
      ...CONFIG_MAP,
      metadata: { ...CONFIG_MAP.metadata, resourceVersion: "8" },
    },
  })

  expect(result.current.dirty).toBe(false)
  expect(result.current.text).toContain('resourceVersion: "8"')
})

it("decides whether it can be saved by changes without errors for replacement, and by no errors for creation", () => {
  const { api } = fakeApply()
  const update = renderHook(() =>
    useManifestEditor(api, "c1", "update", CONFIG_MAP, () => {}),
  )
  expect(update.result.current.canSave).toBe(false)
  act(() =>
    update.result.current.setText(
      update.result.current.text.replace("red", "blue"),
    ),
  )
  expect(update.result.current.canSave).toBe(true)
  act(() => update.result.current.setText("kind: [oops\n"))
  expect(update.result.current.canSave).toBe(false)

  // On creation, the unchanged template can be created if it has no errors.
  const create = renderHook(() =>
    useManifestEditor(
      api,
      "c1",
      "create",
      { apiVersion: "v1", kind: "ConfigMap", metadata: { name: "new" } },
      () => {},
    ),
  )
  expect(create.result.current.dirty).toBe(false)
  expect(create.result.current.canSave).toBe(true)
})

it("clears dirty on a successful save even if the saved result equals the original", async () => {
  // When another request made it the same content after the check. source does not change.
  const { api, applied } = fakeApply()
  const { result } = renderHook(() =>
    useManifestEditor(api, "c1", "update", CONFIG_MAP, () => {}),
  )
  act(() => result.current.setText(result.current.text.replace("red", "blue")))
  expect(result.current.dirty).toBe(true)

  await reviewAndSave(result)

  expect(applied).toHaveLength(1)
  expect(result.current.dirty).toBe(false)
  expect(result.current.text).toContain("color: red")
})

it("takes the new text when the saved result changes the resource", async () => {
  const api = portOf(async () => ({
    kind: "done",
    warnings: [],
    object: {
      ...CONFIG_MAP,
      metadata: { ...CONFIG_MAP.metadata, resourceVersion: "8" },
      data: { color: "blue" },
    },
  }))
  const { result } = renderHook(() => {
    const [source, setSource] = useState<unknown>(CONFIG_MAP)
    return useManifestEditor(api, "c1", "update", source, setSource)
  })
  act(() => result.current.setText(result.current.text.replace("red", "blue")))

  await reviewAndSave(result)

  expect(result.current.dirty).toBe(false)
  expect(result.current.text).toContain('resourceVersion: "8"')
  expect(result.current.text).toContain("color: blue")
})

it("clears the reason from the pre-save check when the text changes, and keeps the cluster's rejection reason", async () => {
  let reject = false
  const api = portOf(async (_connectionId, manifest) => {
    if (reject) throw new Error("spec.data: Invalid value")
    return { kind: "done", warnings: [], object: manifest }
  })
  const { result } = renderHook(() =>
    useManifestEditor(api, "c1", "update", CONFIG_MAP, () => {}),
  )
  const original = result.current.text

  act(() => result.current.setText("kind: [oops\n"))
  await reviewAndSave(result)
  expect(reasonOf(result)).toBe("Fix the errors in the manifest first")
  act(() => result.current.setText(original.replace("red", "blue")))
  expect(reasonOf(result)).toBe("")

  // The cluster's rejection reason stays readable while the text is being fixed.
  reject = true
  await reviewAndSave(result)
  expect(reasonOf(result)).toBe("spec.data: Invalid value")
  act(() => result.current.setText(original.replace("red", "green")))
  expect(reasonOf(result)).toBe("spec.data: Invalid value")
})

it("shows the reason, keeps the text and does not call onSaved for a save the API server rejected", async () => {
  const api = portOf(async () => ({
    kind: "rejected",
    code: 409,
    replaced: false,
    changed: false,
    causes: [],
    error: "the object has been modified",
    conflict: true,
  }))
  const saved: unknown[] = []
  const { result } = renderHook(() =>
    useManifestEditor(api, "c1", "update", CONFIG_MAP, (object) =>
      saved.push(object),
    ),
  )
  const edited = result.current.text.replace("red", "blue")
  act(() => result.current.setText(edited))

  await reviewAndSave(result)

  expect(saved).toEqual([])
  expect(result.current.saving).toBe(false)
  // Shown with the first letter capitalized, like the rejection message.
  expect(reasonOf(result)).toBe("The object has been modified")
  expect(result.current.text).toBe(edited)
  // The rejection reason stays readable while the text is being fixed.
  act(() => result.current.setText(edited.replace("blue", "green")))
  expect(reasonOf(result)).toBe("The object has been modified")
})

describe("masks Secret values", () => {
  const SECRET = {
    apiVersion: "v1",
    kind: "Secret",
    metadata: { name: "db", namespace: "default", resourceVersion: "7" },
    type: "Opaque",
    data: { password: "cGxhaW4=", user: "YWRtaW4=" },
  }

  it("puts no values in the text and accepts no typed text while masked", async () => {
    const { api, applied } = fakeApply()
    const { result } = renderHook(() =>
      useManifestEditor(api, "c1", "update", SECRET, () => {}, {
        maskSecrets: true,
      }),
    )
    expect(result.current.hidden).toBe(true)
    expect(result.current.text).toContain("password: <hidden>")
    expect(result.current.text).not.toContain("cGxhaW4=")
    expect(result.current.problems).toEqual([])
    expect(result.current.canSave).toBe(false)

    act(() => result.current.setText("kind: Secret\n"))
    expect(result.current.dirty).toBe(false)
    await reviewAndSave(result)
    expect(applied).toEqual([])
  })

  it("can rewrite part and save while masked, sends no mask characters, and keeps the change after Reveal", async () => {
    const { api, applied } = fakeApply()
    const { result } = renderHook(() =>
      useManifestEditor(api, "c1", "update", SECRET, () => {}, {
        maskSecrets: true,
      }),
    )
    let error = ""
    act(() => {
      error = result.current.edit((text) => ({
        text: text.replace("YWRtaW4=", "cm9vdA==\n  extra: eA=="),
      }))
    })
    expect(error).toBe("")
    expect(result.current.dirty).toBe(true)
    expect(result.current.text).toContain("extra: <hidden>")
    expect(result.current.text).not.toContain("cm9vdA==")
    act(() => result.current.setText("kind: Secret\n"))
    act(() => result.current.reveal())
    expect(result.current.text).toContain("user: cm9vdA==")

    // If it cannot be rewritten, returns the reason and does not change the text.
    act(() => {
      error = result.current.edit(() => ({ error: "no" }))
    })
    expect(error).toBe("no")
    await reviewAndSave(result)
    expect(applied).toHaveLength(1)
    expect(applied[0].manifest).toMatchObject({
      data: { password: "cGxhaW4=", user: "cm9vdA==", extra: "eA==" },
    })
    expect(JSON.stringify(applied)).not.toContain("<hidden>")
  })

  it("opens the merge screen with values still masked on a conflict while masked", async () => {
    const { api } = fakeApply()
    const newer = {
      ...SECRET,
      metadata: { ...SECRET.metadata, resourceVersion: "8" },
      data: { ...SECRET.data, user: "b3RoZXI=" },
    }
    const { result, rerender } = renderHook(
      ({ source }: { source: unknown }) =>
        useManifestEditor(api, "c1", "update", source, () => {}, {
          maskSecrets: true,
          refresh: async () => newer,
        }),
      { initialProps: { source: SECRET as unknown } },
    )
    act(() => {
      result.current.edit((text) => ({
        text: text.replace("cGxhaW4=", "bmV3"),
      }))
    })
    rerender({ source: newer })
    await act(() => result.current.openMerge())
    expect(result.current.merge?.onReveal).not.toBeNull()
    act(() => result.current.merge?.onMerge())
    expect(result.current.hidden).toBe(true)
    expect(result.current.value).toMatchObject({
      data: { password: "bmV3", user: "b3RoZXI=" },
    })
  })

  it("shows only the reason text, without values or locations, when rejected while masked", async () => {
    const api = portOf(async () => ({ kind: "unanswered", error: "" }))
    api.applyManifest = async () => ({
      kind: "rejected",
      code: 422,
      error: "Secret is invalid",
      conflict: false,
      replaced: false,
      changed: false,
      causes: [{ field: "data.user", message: 'Invalid value: "admin"' }],
    })
    const { result } = renderHook(() =>
      useManifestEditor(api, "c1", "update", SECRET, () => {}, {
        maskSecrets: true,
      }),
    )
    act(() => {
      result.current.edit((text) => ({ text: `${text}immutable: true\n` }))
    })
    await act(() => result.current.check())
    expect(result.current.failure?.problems).toEqual([
      { text: 'data.user: Invalid value: "<hidden>"', problem: null },
    ])
    act(() => result.current.reveal())
    expect(result.current.failure?.problems[0].problem).not.toBeNull()
  })

  it("can edit and save the real text after Reveal, and sends no mask characters", async () => {
    const { api, applied } = fakeApply()
    const { result } = renderHook(() =>
      useManifestEditor(api, "c1", "update", SECRET, () => {}, {
        maskSecrets: true,
      }),
    )
    act(() => result.current.reveal())
    expect(result.current.hidden).toBe(false)
    expect(result.current.text).toContain("password: cGxhaW4=")

    act(() =>
      result.current.setText(
        result.current.text.replace("YWRtaW4=", "cm9vdA=="),
      ),
    )
    await reviewAndSave(result)

    expect(applied).toHaveLength(1)
    expect(JSON.stringify(applied)).not.toContain("<hidden>")
    // Keys that were not edited are also sent with their real values.
    expect(applied[0].manifest).toMatchObject({
      data: { password: "cGxhaW4=", user: "cm9vdA==" },
    })
  })

  it("stays revealed after a re-read", () => {
    const { api } = fakeApply()
    const { result, rerender } = renderHook(
      ({ source }: { source: unknown }) =>
        useManifestEditor(api, "c1", "update", source, () => {}, {
          maskSecrets: true,
        }),
      { initialProps: { source: SECRET as unknown } },
    )
    act(() => result.current.reveal())
    rerender({
      source: {
        ...SECRET,
        metadata: { ...SECRET.metadata, resourceVersion: "8" },
      },
    })
    expect(result.current.hidden).toBe(false)
    expect(result.current.text).toContain("password: cGxhaW4=")
  })
})

it("keeps the text and base version while changed even if the newest version changes, and takes the newest text when reverted", async () => {
  const { api, applied } = fakeApply()
  const { result, rerender } = renderHook(
    ({ source }: { source: unknown }) =>
      useManifestEditor(api, "c1", "update", source, () => {}),
    { initialProps: { source: CONFIG_MAP as unknown } },
  )
  const edited = result.current.text.replace("red", "blue")
  act(() => result.current.setText(edited))
  const newer = {
    ...CONFIG_MAP,
    metadata: { ...CONFIG_MAP.metadata, resourceVersion: "8" },
    data: { color: "yellow" },
  }
  rerender({ source: newer })
  expect(result.current).toMatchObject({
    text: edited,
    dirty: true,
    outdated: true,
    recreated: false,
  })
  // The version sent is the one from when editing started. The API server guards other people's
  // changes with 409.
  await reviewAndSave(result)
  expect(applied[0].manifest).toMatchObject({
    metadata: { resourceVersion: "7" },
  })

  act(() => result.current.setText(edited))
  rerender({
    source: { ...newer, metadata: { ...newer.metadata, uid: "other" } },
  })
  expect(result.current).toMatchObject({ outdated: false, recreated: true })

  act(() => result.current.revert())
  expect(result.current).toMatchObject({
    dirty: false,
    outdated: false,
    recreated: false,
  })
  expect(result.current.text).toContain("color: yellow")
})

it("does not treat a 409 on creation (same name exists) as a conflict", async () => {
  const api = portOf(async () => ({
    kind: "rejected",
    code: 409,
    replaced: false,
    changed: false,
    causes: [],
    error: "the object has been modified",
    conflict: true,
  }))
  const { result } = renderHook(() =>
    useManifestEditor(
      api,
      "c1",
      "create",
      { apiVersion: "v1", kind: "ConfigMap", metadata: { name: "a" } },
      () => {},
    ),
  )
  await act(() => result.current.save())
  expect(reasonOf(result)).toBe("The object has been modified")
  expect(result.current.failure?.conflict ?? false).toBe(false)
})

describe("shows the rejection reason as a previous result after the text is fixed", () => {
  it("sets errorIsStale when changed from the text the API server rejected, clears it when reverted, and drops the reason on Save and Revert", async () => {
    const { api } = (() => {
      const api = portOf(async () => ({
        kind: "rejected",
        code: 422,
        replaced: false,
        changed: false,
        causes: [],
        error: "data.color: Invalid value",
        conflict: false,
      }))
      return { api }
    })()
    const { result } = renderHook(() =>
      useManifestEditor(api, "c1", "update", CONFIG_MAP, () => {}),
    )
    const rejected = result.current.text.replace("red", "blue")
    act(() => result.current.setText(rejected))
    await reviewAndSave(result)
    expect(result.current.failure?.stale ?? false).toBe(false)

    act(() => result.current.setText(rejected.replace("blue", "green")))
    expect(result.current.failure?.stale ?? false).toBe(true)
    expect(reasonOf(result)).toBe("data.color: Invalid value")
    act(() => result.current.setText(rejected))
    expect(result.current.failure?.stale ?? false).toBe(false)

    // Saving the fixed text gives the result for that text (here it is rejected again).
    const fixed = rejected.replace("blue", "green")
    act(() => result.current.setText(fixed))
    await reviewAndSave(result)
    expect(result.current.failure?.stale ?? false).toBe(false)
    expect(result.current.text).toBe(fixed)

    act(() => result.current.setText(rejected))
    expect(result.current.failure?.stale ?? false).toBe(true)
    act(() => result.current.revert())
    expect(reasonOf(result)).toBe("")
    expect(result.current.failure?.stale ?? false).toBe(false)
  })

  it("does not dim a failure before sending (a string rejection) as a previous result even if the text changes", async () => {
    const error = "the request timed out"
    const api = portOf(async () => {
      throw error
    })
    const { result } = renderHook(() =>
      useManifestEditor(api, "c1", "update", CONFIG_MAP, () => {}),
    )
    act(() =>
      result.current.setText(result.current.text.replace("red", "blue")),
    )
    await reviewAndSave(result)
    act(() =>
      result.current.setText(result.current.text.replace("blue", "green")),
    )
    expect(reasonOf(result)).toBe("The request timed out")
    expect(result.current.failure?.conflict ?? false).toBe(false)
    expect(result.current.failure?.stale ?? false).toBe(false)
  })
})

describe("where a text with no namespace is created", () => {
  const widgetBody = (namespaceLine = "") =>
    `apiVersion: example.com/v1\nkind: Widget\nmetadata:\n  name: w\n${namespaceLine}`
  const kinds = RESOURCE_CATEGORIES.flatMap((category) => category.kinds)
  const scope = {
    defaultNamespace: "team-a",
    contextSetsNamespace: true,
    kinds,
  }

  afterEach(() => {
    vi.useRealTimers()
  })

  it("decides kinds listed in scope.kinds without asking, and asks once per group/version for others after typing finishes", async () => {
    vi.useFakeTimers()
    const asked: string[] = []
    const api: Api = {
      ...fakeApply().api,
      getResource: unread,
      listApiResources: async (_connectionId, groupVersion) => {
        asked.push(groupVersion)
        return [{ name: "widgets", kind: "Widget", namespaced: true }]
      },
    }
    const { result } = renderHook(() =>
      useManifestEditor(
        api,
        "c1",
        "create",
        { apiVersion: "v1", kind: "ConfigMap", metadata: { name: "a" } },
        () => {},
        { scope },
      ),
    )
    // ConfigMap is in kinds and is namespaced.
    expect(result.current.problems.map((problem) => problem.severity)).toEqual([
      "warning",
    ])
    expect(result.current.problems[0].message).toContain('"team-a" namespace')

    act(() => result.current.setText(widgetBody()))
    // Unknown while asking.
    expect(result.current.problems.map((problem) => problem.severity)).toEqual([
      "info",
    ])
    await act(() => vi.advanceTimersByTimeAsync(NAMESPACE_CHECK_DELAY_MS))
    expect(asked).toEqual(["example.com/v1"])
    expect(result.current.problems.map((problem) => problem.severity)).toEqual([
      "warning",
    ])

    // The same group/version is not asked twice. Writing a namespace hides it.
    act(() => result.current.setText(widgetBody("  namespace: shop\n")))
    expect(result.current.problems).toEqual([])
    act(() => result.current.setText(widgetBody()))
    await act(() => vi.advanceTimersByTimeAsync(NAMESPACE_CHECK_DELAY_MS))
    expect(asked).toEqual(["example.com/v1"])
    expect(result.current.problems.map((problem) => problem.severity)).toEqual([
      "warning",
    ])
    // Warnings do not stop saving.
    expect(result.current.canSave).toBe(true)
  })

  it("leaves it unknown when the query cannot be read", async () => {
    vi.useFakeTimers()
    const api: Api = {
      ...fakeApply().api,
      getResource: unread,
      listApiResources: async () => {
        throw "Could not reach the API server"
      },
    }
    const { result } = renderHook(() =>
      useManifestEditor(api, "c1", "create", null, () => {}, { scope }),
    )
    act(() => result.current.setText(widgetBody()))
    await act(() => vi.advanceTimersByTimeAsync(NAMESPACE_CHECK_DELAY_MS))
    expect(result.current.problems.map((problem) => problem.severity)).toEqual([
      "info",
    ])
  })
})

describe("confirmation before saving", () => {
  const rejected = (code: number, causes: Cause[] = []): ChangeOutcome => ({
    kind: "rejected",
    code,
    replaced: false,
    changed: false,
    causes,
    error: "the server said no",
    conflict: code === 409,
  })
  type Cause = { field: string; message: string }
  // Records requests in order and returns outcomes one at a time from the front. Accepts when they
  // run out.
  const scripted = (...outcomes: (ChangeOutcome | string)[]) => {
    const sent: { manifest: unknown; dryRun: boolean }[] = []
    const api: Api = {
      readSchema: () => new Promise(() => {}),
      getResource: unread,
      listApiResources: async () => null,
      applyManifest: async (_connectionId, manifest, _mode, dryRun = false) => {
        sent.push({ manifest, dryRun })
        const outcome = outcomes.shift()
        if (typeof outcome === "string") throw outcome
        return outcome ?? { kind: "done", warnings: [], object: manifest }
      },
    }
    return { api, sent }
  }
  const EDITED = { ...CONFIG_MAP, data: { color: "blue" } }
  // A read that returns the newest versions in order. Values other than Error also go into source,
  // as in the detail pane. Strings and RefusedError are failures.
  const render = (
    api: Api,
    {
      saved = [],
      reads = [],
      secret = false,
      source: first = CONFIG_MAP,
    }: {
      saved?: unknown[]
      reads?: unknown[]
      secret?: boolean
      source?: unknown
    } = {},
  ) => {
    const asked: unknown[] = []
    const view = renderHook(() => {
      const [source, setSource] = useState<unknown>(first)
      const editor = useManifestEditor(
        api,
        "c1",
        "update",
        source,
        (object, warnings, before) => {
          saved.push({ object, warnings, before })
          setSource(object)
        },
        {
          maskSecrets: secret,
          refresh: async () => {
            const next = reads.length > 1 ? reads.shift() : reads[0]
            asked.push(next)
            if (typeof next === "string" || next instanceof RefusedError)
              throw next
            if (uidOf(next) === uidOf(source)) setSource(next)
            return next
          },
        },
      )
      return { ...editor, setSource }
    })
    if (secret) act(() => view.result.current.reveal())
    act(() =>
      view.result.current.setText(
        view.result.current.text.replace("red", "blue"),
      ),
    )
    return { ...view, asked }
  }

  it("shows the dry-run result, and on save sends exactly the object that was checked", async () => {
    const saved: unknown[] = []
    const { api, sent } = scripted()
    const { result } = render(api, { saved })

    // save before checking sends nothing.
    await act(() => result.current.save())
    expect(sent).toEqual([])

    await act(() => result.current.check())
    expect(sent.map(({ dryRun }) => dryRun)).toEqual([true])
    expect(saved).toEqual([])
    expect(result.current.review).toMatchObject({ checked: true })
    expect(
      result.current.review?.content.changes.map(({ label }) => label),
    ).toEqual(["data.color"])
    // The question before closing does not say "saving".
    expect(result.current.saving).toBe(false)

    await act(() => result.current.save())
    expect(sent.map(({ dryRun }) => dryRun)).toEqual([true, false])
    expect(sent[1].manifest).toBe(sent[0].manifest)
    // Also passes the version before saving (used to revert).
    expect(saved).toEqual([
      { object: sent[1].manifest, warnings: [], before: CONFIG_MAP },
    ])
    expect(result.current.review).toBeNull()
    expect(result.current.dirty).toBe(false)
  })

  it("shows the confirmation screen but sends no save when no field changes", async () => {
    const { api, sent } = scripted({
      kind: "done",
      warnings: [],
      object: CONFIG_MAP,
    })
    const { result } = render(api)
    await reviewAndSave(result)

    expect(sent).toHaveLength(1)
    expect(result.current.review?.content.changes).toEqual([])
    // The reason an edit does not remain can be read.
    expect(result.current.review?.content.serverChanges).toEqual([
      { label: "data.color", text: "your change is not kept" },
    ])
  })

  it.each([
    ["no response", { kind: "unanswered", error: "timed out" } as const, true],
    ["500", rejected(500), true],
    ["400", rejected(400), true],
    ["403", rejected(403), false],
    ["422", rejected(422), false],
    ["409", rejected(409), false],
    ["failure before sending", "this tab is read-only", false],
  ])(
    "allows proceeding without a check only for failures where the check could not run (%s)",
    async (_, outcome, canSkip) => {
      const { api, sent } = scripted(outcome)
      const { result } = render(api)
      await act(() => result.current.check())
      expect(result.current.review).toBeNull()
      expect(result.current.failure).toMatchObject({ stage: "check", canSkip })

      if (!canSkip) return
      await act(() => result.current.check({ skip: true }))
      expect(sent).toHaveLength(1)
      expect(result.current.review).toMatchObject({ checked: false })
      await act(() => result.current.save())
      expect(sent.map(({ dryRun }) => dryRun)).toEqual([true, false])
    },
  )

  it.each([
    [429, false],
    [400, true],
    [403, true],
    [422, true],
  ])(
    "whether the text counts as rejected when save returns %i (%s)",
    async (code, isRejected) => {
      const { api } = scripted(
        { kind: "done", warnings: [], object: EDITED },
        rejected(code),
      )
      const { result } = render(api)
      await reviewAndSave(result)
      expect(result.current.failure).toMatchObject({
        stage: "save",
        rejected: isRejected,
        canSkip: false,
      })
      expect(result.current.unconfirmed).toBeNull()
    },
  )

  it.each([500, 503, 408])(
    "does not count it as a failure when save returns %i, and offers a way to check, noting it may have been saved",
    async (code) => {
      const { api } = scripted(
        { kind: "done", warnings: [], object: EDITED },
        rejected(code),
      )
      const { result } = render(api)
      await reviewAndSave(result)
      expect(result.current.failure).toBeNull()
      expect(result.current.unconfirmed?.reason).toContain(
        "may have been applied",
      )
      expect(result.current.dirty).toBe(true)
    },
  )

  it("withdraws the way to proceed without checking when the text changes", async () => {
    const { api } = scripted(rejected(400))
    const { result } = render(api)
    await act(() => result.current.check())
    act(() =>
      result.current.setText(result.current.text.replace("blue", "green")),
    )
    expect(result.current.failure).toMatchObject({
      canSkip: false,
      stale: true,
    })
  })

  it("attaches to per-field reasons their location in the rejected text", async () => {
    const { api } = scripted(
      rejected(422, [{ field: "data.color", message: "Invalid value" }]),
    )
    const { result } = render(api)
    await act(() => result.current.check())
    const [problem] = result.current.failure?.problems ?? []
    expect(problem.text).toBe("data.color: Invalid value")
    expect(
      result.current.text.split("\n")[(problem.problem?.startLine ?? 0) - 1],
    ).toBe("  color: blue")
  })

  it("returns to the text and keeps the edits when the save after the check conflicts", async () => {
    const saved: unknown[] = []
    const { api, sent } = scripted(
      { kind: "done", warnings: [], object: EDITED },
      rejected(409),
    )
    const { result } = render(api, { saved, reads: [NEWER] })
    await reviewAndSave(result)
    expect(sent).toHaveLength(2)
    expect(saved).toEqual([])
    expect(result.current.review).toBeNull()
    expect(result.current.failure).toMatchObject({
      stage: "save",
      conflict: true,
    })
    expect(result.current.text).toContain("color: blue")
  })
  it("shows no diff and reports that it may have been saved when the version differs from the one sent", async () => {
    const { api } = scripted({
      kind: "done",
      warnings: [],
      object: {
        ...EDITED,
        metadata: { ...EDITED.metadata, resourceVersion: "8" },
      },
    })
    const { result } = render(api)
    await act(() => result.current.check())
    expect(result.current.review).toBeNull()
    expect(result.current.failure).toMatchObject({
      reason:
        "The API server may have saved this manifest instead of only checking it.",
      // Offers a way to read the newest version.
      conflict: true,
      canSkip: false,
    })
  })

  it("accepts no edit, Revert, save or re-read while waiting for the check", async () => {
    let finish = () => {}
    const { api: base } = scripted()
    const applyManifest = vi.fn(
      (_connectionId: string, manifest: unknown) =>
        new Promise<ChangeOutcome>((resolve) => {
          finish = () =>
            resolve({ kind: "done", warnings: [], object: manifest })
        }),
    )
    const { result } = render({ ...base, applyManifest })
    const edited = result.current.text
    act(() => void result.current.check())
    expect(result.current).toMatchObject({
      busy: "checking",
      saving: false,
    })
    act(() => {
      result.current.setText("typed while checking")
      result.current.revert()
      void result.current.openMerge()
      void result.current.save()
      void result.current.check()
    })
    expect(result.current.text).toBe(edited)
    expect(applyManifest).toHaveBeenCalledTimes(1)

    await act(async () => finish())
    expect(result.current.busy).toBeNull()
    expect(result.current.review?.checked).toBe(true)
  })

  it("shows the result even if the newest version changes during the check, because the edit's base version does not change", async () => {
    let finish = () => {}
    const { api: base } = scripted()
    const { result } = render({
      ...base,
      applyManifest: (_connectionId, manifest) =>
        new Promise((resolve) => {
          finish = () =>
            resolve({ kind: "done", warnings: [], object: manifest })
        }),
    })
    act(() => void result.current.check())
    act(() => result.current.setSource(NEWER))
    await act(async () => finish())
    expect(result.current.review?.content.changes).toHaveLength(1)
    expect(result.current.busy).toBeNull()
  })

  it("keeps the edits after returning to the text", async () => {
    const { api } = scripted()
    const { result } = render(api)
    await act(() => result.current.check())
    act(() => result.current.closeReview())
    expect(result.current.review).toBeNull()
    expect(result.current.text).toContain("color: blue")
  })

  const RECREATED =
    "This resource was deleted and created again. Revert your changes, then refresh to see the new one"

  it.each<[string, ChangeOutcome[]]>([
    ["check", []],
    ["save", [{ kind: "done", warnings: [], object: EDITED }]],
  ])(
    "does not treat it as a conflict when recreated under the same name and %s is rejected (re-reading cannot save), and guides to revert and re-read",
    async (_, before) => {
      const replaced: ChangeOutcome = {
        kind: "rejected",
        code: 409,
        replaced: true,
        changed: false,
        causes: [],
        error: "StorageError: invalid object, Code: 4",
        conflict: false,
      }
      const { api } = scripted(...before, replaced)
      const { result } = render(api)
      await act(() => result.current.check())
      await act(() => result.current.save())
      expect(result.current.review).toBeNull()
      expect(result.current.failure).toMatchObject({
        conflict: false,
        replaced: true,
        canSkip: false,
        reason: RECREATED,
      })
      expect(result.current.text).toContain("color: blue")
    },
  )

  const version = (
    resourceVersion: string,
    more: Record<string, unknown> = {},
  ) => ({
    ...CONFIG_MAP,
    metadata: { ...CONFIG_MAP.metadata, resourceVersion },
    ...more,
  })
  const NEWER = version("8", { data: { color: "red", size: "big" } })
  const labels = (items: { label: string }[] = []) =>
    items.map(({ label }) => label)

  it("reads the newest version once on a conflict and shows the merge screen, changing neither the text nor the version sent until merged", async () => {
    const { api, sent } = scripted(rejected(409))
    const { result, asked } = render(api, { reads: [NEWER] })
    const { text } = result.current
    await act(() => result.current.check())
    expect(asked).toHaveLength(1)
    expect(sent).toHaveLength(1)
    expect(result.current.busy).toBeNull()
    expect(labels(result.current.merge?.both)).toEqual([])
    expect(labels(result.current.merge?.theirs)).toEqual(["data.size"])
    expect(labels(result.current.merge?.mine)).toEqual(["data.color"])
    expect(result.current.text).toBe(text)

    // The edits remain after closing, and the same screen can be opened again. Sending as is gets
    // rejected for the old version again.
    act(() => result.current.merge?.onClose())
    expect(result.current.merge).toBeNull()
    expect(result.current.failure?.conflict).toBe(true)
    await act(() => result.current.openMerge())
    act(() => result.current.merge?.onMerge())
    expect(result.current.merge).toBeNull()
    expect(result.current.failure).toBeNull()
    expect(result.current.notice).toContain("Merged with the latest version")
    // Unedited fields become the newest, and save sends nothing.
    expect(result.current.text).toBe(
      text
        .replace('resourceVersion: "7"', 'resourceVersion: "8"')
        .concat("  size: big\n"),
    )
    expect(sent).toHaveLength(1)

    await reviewAndSave(result)
    expect(sent[2].manifest).toEqual({
      ...NEWER,
      data: { color: "blue", size: "big" },
    })
  })

  it("does not merge until every field changed by both is chosen, and on another conflict compares only later changes from the merged version", async () => {
    const { api } = scripted(rejected(409), rejected(409))
    const yellow = version("8", { data: { color: "yellow" } })
    const { result } = render(api, {
      reads: [yellow, version("9", { data: { color: "yellow", size: "s" } })],
    })
    await act(() => result.current.check())
    const [item] = result.current.merge?.both ?? []
    expect(item).toMatchObject({ base: "red", mine: "blue", theirs: "yellow" })
    act(() => result.current.merge?.onMerge())
    expect(result.current.merge).not.toBeNull()

    act(() => result.current.merge?.onChoose(item, "mine"))
    act(() => result.current.merge?.onMerge())
    expect(result.current.text).toContain("color: blue")

    await act(() => result.current.check())
    expect(labels(result.current.merge?.both)).toEqual([])
    expect(labels(result.current.merge?.theirs)).toEqual(["data.size"])
  })

  it("clears the reason and allows retrying when a choice is changed after a failed merge", async () => {
    // A field the text merged in with << cannot be removed even if the other side removed it.
    const source = version("7", { data: { color: "red", gone: "1" } })
    const { api } = scripted()
    const { result } = render(api, {
      source,
      reads: [version("8", { data: { color: "yellow" } })],
    })
    act(() =>
      result.current.setText(
        result.current.text.replace(
          /\ndata:[\s\S]*$/,
          '\ndata:\n  <<: { gone: "1" }\n  color: blue\n',
        ),
      ),
    )
    await act(() => result.current.openMerge())
    const [item] = result.current.merge?.both ?? []
    act(() => result.current.merge?.onChoose(item, "mine"))
    act(() => result.current.merge?.onMerge())
    expect(result.current.merge?.blocked).toBe(
      "These versions could not be merged automatically.",
    )
    act(() => result.current.merge?.onChoose(item, "theirs"))
    expect(result.current.merge?.blocked).toBe("")
  })

  it("asks to choose again when a value in the newest version or the text changes after choosing", async () => {
    const { api } = scripted(rejected(409))
    const { result } = render(api, {
      reads: [version("8", { data: { color: "yellow" } })],
    })
    await act(() => result.current.check())
    const [item] = result.current.merge?.both ?? []
    act(() => result.current.merge?.onChoose(item, "theirs"))
    expect(result.current.merge?.choices.get(item.key)).toBe("theirs")
    // The choices remain even if only the version advances.
    act(() =>
      result.current.setSource(version("9", { data: { color: "yellow" } })),
    )
    expect(result.current.merge?.choices.size).toBe(1)
    act(() =>
      result.current.setSource(version("10", { data: { color: "green" } })),
    )
    expect(result.current.merge?.choices.size).toBe(0)
  })

  it("rebases on the newest version and checks again once when the other change is only to controller fields such as status, leaving the text", async () => {
    const source = version("7", { status: { seen: 1 } })
    const latest = version("8", { status: { seen: 2 } })
    const saved: unknown[] = []
    const { api, sent } = scripted(rejected(409))
    const { result } = render(api, { source, saved, reads: [latest] })
    const { text } = result.current
    await act(() => result.current.check())
    expect(result.current.merge).toBeNull()
    expect(result.current.failure).toBeNull()
    expect(result.current.text).toBe(text)
    expect(sent[1].manifest).toEqual({ ...latest, data: { color: "blue" } })
    // A change that reverts to the old status does not appear in the diff either.
    expect(labels(result.current.review?.content.changes)).toEqual([
      "data.color",
    ])
    await act(() => result.current.save())
    expect(sent[2].manifest).toBe(sent[1].manifest)
    expect(saved).toMatchObject([{ before: latest }])
  })

  it("shows the merge screen if the recheck also conflicts, and does not overwrite a user-edited status with the recheck", async () => {
    const source = version("7", { status: { seen: 1 } })
    const reads = [
      version("8", { status: { seen: 2 } }),
      version("9", { status: { seen: 3 } }),
    ]
    const twice = scripted(rejected(409), rejected(409))
    const { result } = render(twice.api, { source, reads: [...reads] })
    await act(() => result.current.check())
    expect(twice.sent).toHaveLength(2)
    expect(result.current.merge).toMatchObject({
      both: [],
      theirs: [],
      unlisted: true,
    })

    const once = scripted(rejected(409))
    const edited = render(once.api, { source, reads: [...reads] })
    act(() =>
      edited.result.current.setText(
        edited.result.current.text.replace("seen: 1", "seen: 5"),
      ),
    )
    await act(() => edited.result.current.check())
    expect(once.sent).toHaveLength(1)
    expect(labels(edited.result.current.merge?.both)).toEqual(["status.seen"])
  })

  it("does not resend when the newest status holds an integer too large to keep exactly", async () => {
    const source = version("7", { status: { seen: 1 } })
    const latest = version("8", { status: { seen: 2 ** 53 } })
    const { api, sent } = scripted(rejected(409))
    const { result } = render(api, { source, reads: [latest] })
    await act(() => result.current.check())
    expect(sent).toHaveLength(1)
    expect(result.current.merge).not.toBeNull()
  })

  it("does not resend automatically on a save conflict even if only controller fields differ", async () => {
    const { api, sent } = scripted(
      { kind: "done", warnings: [], object: EDITED },
      rejected(409),
    )
    const { result } = render(api, {
      reads: [version("8", { status: { seen: 2 } })],
    })
    await reviewAndSave(result)
    expect(sent).toHaveLength(2)
    expect(result.current.merge).not.toBeNull()
  })

  it.each<[string, unknown, Record<string, unknown>]>([
    [
      "recreated as a different object",
      { ...NEWER, metadata: { ...NEWER.metadata, uid: "other" } },
      { conflict: false, replaced: true, reason: RECREATED },
    ],
    [
      "deleted",
      new RefusedError(404, 'configmaps "a" not found'),
      {
        conflict: false,
        reason: "Not saved. This resource no longer exists.",
      },
    ],
    [
      "at the same version (rejected for another reason)",
      CONFIG_MAP,
      { conflict: false, reason: "The server said no" },
    ],
    [
      "unreadable",
      "timed out",
      {
        conflict: true,
        readError: "Could not read the latest version: Timed out",
      },
    ],
  ])(
    "shows no merge screen and keeps the edits when the newest version read after a conflict is %s",
    async (_, latest, failure) => {
      const { api } = scripted(rejected(409))
      const reads = [latest]
      const { result } = render(api, { reads })
      await act(() => result.current.check())
      expect(result.current.merge).toBeNull()
      expect(result.current.busy).toBeNull()
      expect(result.current.failure).toMatchObject(failure)
      expect(result.current.text).toContain("color: blue")

      if (failure.conflict !== true) return
      // Once it can be read again, the previous failure reason is not kept.
      reads[0] = NEWER
      await act(() => result.current.openMerge())
      expect(result.current.failure?.readError).toBe("")
      expect(result.current.merge).not.toBeNull()
    },
  )

  it("can merge when an outside change is noticed even before a save is rejected, and shows the reason while the text has errors", async () => {
    const { api } = scripted()
    const { result } = render(api, { reads: [NEWER] })
    act(() => result.current.setSource(NEWER))
    expect(result.current.outdated).toBe(true)
    const { text } = result.current
    act(() => result.current.setText("kind: [oops\n"))
    await act(() => result.current.openMerge())
    expect(result.current.merge).toBeNull()
    expect(result.current.failure?.readError).toBe(
      "Fix the errors in the manifest first",
    )
    // Once fixed, the reason is not kept.
    act(() => result.current.setText(text))
    expect(result.current.failure).toBeNull()
    await act(() => result.current.openMerge())
    expect(labels(result.current.merge?.theirs)).toEqual(["data.size"])
    // Closing does not count as rejected, and it keeps saying that it changed.
    act(() => result.current.merge?.onClose())
    expect(result.current.failure).toBeNull()
    expect(result.current.outdated).toBe(true)
  })

  it.each<[string, unknown, string]>([
    [
      "recreated",
      { ...NEWER, metadata: { ...NEWER.metadata, uid: "other" } },
      "This resource was deleted and created again. Your edits were made to the old one. Revert them, then refresh to see the new one.",
    ],
    [
      "deleted",
      new RefusedError(404, "not found"),
      "This resource no longer exists.",
    ],
  ])(
    "writes neither rejected nor not saved when the newest version, read without sending anything, is %s",
    async (_, latest, text) => {
      const { api, sent } = scripted()
      const { result } = render(api, { reads: [latest] })
      act(() => result.current.setSource(NEWER))
      await act(() => result.current.openMerge())
      expect(sent).toEqual([])
      expect(
        result.current.failure && failureText(result.current.failure),
      ).toBe(text)
    },
  )

  it("does not say it was rebased when it changes again after merging, and does not prompt to save if no edits remain", async () => {
    const { api } = scripted(rejected(409))
    const { result } = render(api, { reads: [NEWER] })
    await act(() => result.current.check())
    expect(result.current.merge?.refused).toBe(true)
    act(() => result.current.merge?.onMerge())
    expect(result.current.notice).toContain("Merged with the latest version")
    act(() => result.current.setSource(version("9", { data: { a: "1" } })))
    expect(result.current.notice).toBe("")

    const same = version("8", { data: { color: "blue" } })
    const second = render(api, { reads: [same] })
    act(() => second.result.current.setSource(same))
    await act(() => second.result.current.openMerge())
    // An entry point that has not tried saving does not say it was not saved.
    expect(second.result.current.merge?.refused).toBe(false)
    act(() => second.result.current.merge?.onMerge())
    expect(second.result.current.notice).toBe(
      "No edits are left after merging.",
    )
  })

  it("keeps a save with no response until verified, even if the text is reverted or the next check is started", async () => {
    const { api } = scripted(
      { kind: "done", warnings: [], object: EDITED },
      { kind: "unanswered", error: "timed out" },
    )
    const { result } = render(api)
    await reviewAndSave(result)
    expect(result.current.unconfirmed).not.toBeNull()
    act(() => result.current.revert())
    expect(result.current.unconfirmed).not.toBeNull()
    act(() => result.current.setText(result.current.text.replace("red", "z")))
    await act(() => result.current.check())
    expect(result.current.unconfirmed).not.toBeNull()
    // Once the next save completes, the previous result is not needed.
    await act(() => result.current.save())
    expect(result.current.unconfirmed).toBeNull()
  })

  it("does not merge text with anchors, and can keep the text while basing it on the newest version", async () => {
    const { api, sent } = scripted(rejected(409))
    const { result } = render(api, { reads: [NEWER] })
    const text = result.current.text
      .replace("blue", "&c blue")
      .concat("  copy: *c\n")
    act(() => result.current.setText(text))
    await act(() => result.current.check())
    expect(result.current.merge?.blocked).toContain("YAML anchors")
    act(() => result.current.merge?.onMerge())
    expect(result.current.text).toBe(text)

    act(() => result.current.merge?.onKeepText())
    expect(result.current.merge).toBeNull()
    expect(result.current.text).toBe(
      text.replace('resourceVersion: "7"', 'resourceVersion: "8"'),
    )
    await act(() => result.current.check())
    // Removing the other side's change appears in the confirmation diff.
    expect(labels(result.current.review?.content.changes)).toEqual([
      "data.color",
      "data.size",
      "data.copy",
    ])
    expect(sent[1].manifest).toMatchObject({
      metadata: { resourceVersion: "8" },
    })
  })

  it("in a Secret, conflicts a key written in stringData with the same data key changed by the other side", async () => {
    const secret = (resourceVersion: string, password: string) => ({
      apiVersion: "v1",
      kind: "Secret",
      metadata: { name: "db", namespace: "default", resourceVersion },
      data: { password },
    })
    const { api } = scripted(rejected(409))
    const { result } = render(api, {
      secret: true,
      source: secret("7", "b2xk"),
      reads: [secret("8", "bmV3")],
    })
    act(() =>
      result.current.setText(
        `${result.current.text}stringData:\n  password: mine\n`,
      ),
    )
    await act(() => result.current.check())
    const [item] = result.current.merge?.both ?? []
    expect(item.label).toBe("data.password")
    act(() => result.current.merge?.onChoose(item, "theirs"))
    act(() => result.current.merge?.onMerge())
    expect(result.current.text).toContain("password: bmV3")
    expect(result.current.text).not.toContain("stringData")
  })

  it("does not use the result that arrives when closed while reading the newest version", async () => {
    const { api } = scripted(rejected(409))
    let finish = (_: unknown) => {}
    const { result, unmount } = renderHook(() =>
      useManifestEditor(api, "c1", "update", CONFIG_MAP, () => {}, {
        refresh: () =>
          new Promise((resolve) => {
            finish = resolve
          }),
      }),
    )
    act(() => result.current.setText(result.current.text.replace("red", "x")))
    await act(async () => void result.current.check())
    // While reading, neither editing nor saving is accepted.
    expect(result.current.busy).toBe("reading")
    act(() => result.current.revert())
    expect(result.current.dirty).toBe(true)
    unmount()
    await act(async () => finish(NEWER))
    expect(result.current.merge).toBeNull()
  })

  it("passes warnings to the confirmation screen and after saving, and clears them on the next edit", async () => {
    const saved: unknown[] = []
    const done = (warning: string): ChangeOutcome => ({
      kind: "done",
      warnings: [warning],
      object: EDITED,
    })
    const { api } = scripted(done("old field"), done("still old"))
    const { result } = render(api, { saved })
    await act(() => result.current.check())
    expect(result.current.review?.warnings).toEqual(["old field"])
    await act(() => result.current.save())
    expect(saved).toMatchObject([{ object: EDITED, warnings: ["still old"] }])
    expect(result.current.savedWarnings).toEqual(["still old"])

    act(() => result.current.setText(`${result.current.text}# note\n`))
    expect(result.current.savedWarnings).toEqual([])
  })

  it("makes the change passed to the forecast the written text while editing and the returned value while confirming", async () => {
    const returned = { ...EDITED, data: { color: "blue", added: "x" } }
    const { api } = scripted({ kind: "done", warnings: [], object: returned })
    const { result } = render(api)
    expect(result.current.change).toMatchObject({
      before: CONFIG_MAP,
      after: EDITED,
      checked: false,
    })
    await act(() => result.current.check())
    expect(result.current.change).toMatchObject({
      after: returned,
      checked: true,
    })
    act(() => result.current.closeReview())
    act(() => result.current.setText("kind: [oops\n"))
    expect(result.current.change).toBe("invalid")
    act(() => result.current.revert())
    expect(result.current.change).toBe("unchanged")
    // Comments and status do not count as fields that a save changes.
    act(() => result.current.setText(`${result.current.text}status: {a: 1}\n`))
    expect(result.current.change).toBe("unchanged")
  })

  it("decides the forecast's mid-rollout check by the newest status, not the status when editing started", () => {
    const { api } = scripted()
    const { result } = render(api, {
      source: version("7", { status: { seen: 1 } }),
    })
    act(() => result.current.setSource(version("8", { status: { seen: 2 } })))
    expect(result.current.change).toMatchObject({
      before: { ...CONFIG_MAP, status: { seen: 2 } },
    })
    // A status-only difference is reconciled at check time, so it does not report that it changed.
    expect(result.current.outdated).toBe(false)
  })
})

it("clears the reason for rejecting a create before sending (outside the writable scope and so on) when the text changes", async () => {
  const api = portOf(async () => {
    throw "this tab can change only namespace team-a"
  })
  const { result } = renderHook(() =>
    useManifestEditor(api, "c1", "create", CONFIG_MAP, () => {}),
  )
  await act(() => result.current.save())
  expect(reasonOf(result)).toBe("This tab can change only namespace team-a")
  act(() => result.current.setText(result.current.text.replace("red", "blue")))
  expect(reasonOf(result)).toBe("")
})

describe("integers too large to keep exactly", () => {
  const manifest = (maxBytes: string, id: string, note = "a") =>
    `apiVersion: v1\nkind: ConfigMap\nmetadata:\n  name: a\n  namespace: default\nspec:\n  maxBytes: ${maxBytes}\n  id: ${id}\n  note: ${note}\n`

  it.each([
    ["as written", "9223372036854775807", "9007199254740993"],
    ["already rounded", "9223372036854776000", "9007199254740992"],
  ])("are neither checked nor saved (%s)", async (_, maxBytes, id) => {
    const applyManifest = vi.fn<ClusterApi["applyManifest"]>()
    const { result } = renderHook(() =>
      useManifestEditor(
        { ...portOf(applyManifest), applyManifest },
        "c1",
        "update",
        CONFIG_MAP,
        () => {},
      ),
    )
    act(() => result.current.setText(manifest(maxBytes, id, "b")))

    await reviewAndSave(result)

    expect(result.current.problems.map(({ startLine }) => startLine)).toEqual([
      7, 8,
    ])
    expect(reasonOf(result)).toBe("Fix the errors in the manifest first")
    expect(applyManifest).not.toHaveBeenCalled()
  })

  it("are errors in a loaded resource, whose values are already rounded", async () => {
    const applyManifest = vi.fn<ClusterApi["applyManifest"]>()
    const source = { ...CONFIG_MAP, spec: { maxBytes: 2 ** 63, note: "a" } }
    const { result } = renderHook(() =>
      useManifestEditor(
        { ...portOf(applyManifest), applyManifest },
        "c1",
        "update",
        source,
        () => {},
      ),
    )
    act(() =>
      result.current.setText(result.current.text.replace("note: a", "note: b")),
    )

    await reviewAndSave(result)

    expect(result.current.hasErrors).toBe(true)
    expect(applyManifest).not.toHaveBeenCalled()
  })

  it("are not created", async () => {
    const applyManifest = vi.fn<ClusterApi["applyManifest"]>()
    const { result } = renderHook(() =>
      useManifestEditor(
        { ...portOf(applyManifest), applyManifest },
        "c1",
        "create",
        CONFIG_MAP,
        () => {},
      ),
    )
    act(() => result.current.setText(manifest("9223372036854775807", "1", "b")))

    await act(() => result.current.save())

    expect(reasonOf(result)).toBe("Fix the errors in the manifest first")
    expect(applyManifest).not.toHaveBeenCalled()
  })
})
