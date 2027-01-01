import { act, cleanup, renderHook } from "@testing-library/react"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { CRD_CHECK_MS } from "@/adapter/in/hooks/useKindReload"
import { useManifestImport } from "@/adapter/in/hooks/useManifestImport"
import type { ChangeOutcome } from "@/domain/change"
import { RESOURCE_KINDS } from "@/domain/resource"
import { READ_ONLY, type WriteAccess } from "@/domain/write-access"
import type { ClusterApi } from "@/port/cluster-api"

beforeEach(() => vi.useFakeTimers())
afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

const WRITABLE: WriteAccess = {
  kind: "writable",
  scope: { kind: "all" },
  until: null,
}
const map = (name: string, namespace = "app", more = "") =>
  `apiVersion: v1\nkind: ConfigMap\nmetadata:\n  name: ${name}\n  namespace: ${namespace}\n${more}`
const join = (...parts: string[]) => parts.join("---\n")
const rejected = (code: number, error: string): ChangeOutcome => ({
  kind: "rejected",
  code,
  error,
  conflict: false,
  replaced: false,
  changed: false,
  causes: [],
})
const nameOf = (manifest: unknown) =>
  (manifest as { metadata: { name: string } }).metadata.name

// Returns the answer for a name in answers, and otherwise the created object.
function show(
  text: string,
  {
    answers = {},
    access = WRITABLE,
  }: {
    answers?: Record<string, ChangeOutcome | string | Promise<ChangeOutcome>>
    access?: WriteAccess
  } = {},
) {
  const sent: string[] = []
  const applyManifest = vi.fn<ClusterApi["applyManifest"]>(
    async (_id, manifest) => {
      sent.push(nameOf(manifest))
      const answer = answers[nameOf(manifest)]
      if (typeof answer === "string") throw answer
      return answer ?? { kind: "done", object: manifest, warnings: [] }
    },
  )
  const readObject = vi.fn<ClusterApi["readObject"]>(async () => ({
    kind: "read",
    readAt: 1,
    object: {
      status: { conditions: [{ type: "Established", status: "True" }] },
    },
  }))
  const listApiResources = vi.fn(async () => null)
  const onCreated = vi.fn()
  const onOpen = vi.fn()
  const { result, rerender, unmount } = renderHook(
    (props: { text: string; access: WriteAccess }) =>
      useManifestImport(
        { applyManifest, readObject, listApiResources },
        "c",
        props.text,
        {
          access: props.access,
          kinds: RESOURCE_KINDS,
          kindsUnread: false,
          defaultNamespace: "default",
          contextSetsNamespace: false,
          locate: (manifest) => () => onOpen(nameOf(manifest)),
          onCreated,
        },
      ),
    { initialProps: { text, access } },
  )
  return {
    sent,
    answers,
    applyManifest,
    readObject,
    listApiResources,
    onCreated,
    onOpen,
    unmount,
    view: () => result.current,
    states: () =>
      result.current.rows.map(({ label, state }) => `${label}: ${state}`),
    notes: (at: number) =>
      result.current.rows[at].notes.map(({ tone, text }) => `${tone} ${text}`),
    set: (text: string, access = WRITABLE) => rerender({ text, access }),
    create: async (ms = 0) => {
      act(() => result.current.create())
      await act(() => vi.advanceTimersByTimeAsync(ms))
    },
  }
}

it("creates them one at a time in the order written, marked as the same batch, and reports them together at the end", async () => {
  const shown = show(join(map("one"), "# only a comment\n", map("two")))
  expect(shown.view().summary).toBe("2 resources, 1 empty document skipped")
  expect(shown.view().dirty).toBe(true)
  await shown.create()

  expect(shown.sent).toEqual(["one", "two"])
  const batches = shown.applyManifest.mock.calls.map((call) => call[4])
  expect(batches[0]).toMatchObject({ label: "Create 2 resources" })
  expect(batches[1]).toEqual(batches[0])
  expect(shown.applyManifest.mock.calls[0].slice(2, 4)).toEqual([
    "create",
    false,
  ])
  expect(shown.states()).toEqual([
    "ConfigMap one: created",
    "ConfigMap two: created",
  ])
  expect(shown.onCreated).toHaveBeenCalledTimes(1)
  expect(shown.onCreated.mock.calls[0][0].map(nameOf)).toEqual(["one", "two"])
  expect(shown.view().result).toMatchObject({
    tone: "done",
    text: "Created 2 resources",
  })
  expect(shown.view().blocked).toBe("There is nothing left to create")
  expect(shown.view().dirty).toBe(false)
})

it("shows where it was created and an open button on the result row when there is only one", async () => {
  const shown = show(map("one"))
  await shown.create()
  const { result } = shown.view()
  expect(result?.text).toBe("Created ConfigMap one in app")
  expect(result?.actions?.map(({ label }) => label)).toEqual([
    "Open the resource",
  ])
  result?.actions?.[0].onSelect()
  expect(shown.onOpen).toHaveBeenCalledWith("one")
})

it("stops on rejection, and after a fix sends only what has not been created", async () => {
  const shown = show(join(map("one"), map("two"), map("three")), {
    answers: { two: rejected(422, "two is invalid") },
  })
  await shown.create()
  expect(shown.sent).toEqual(["one", "two"])
  expect(shown.states()).toEqual([
    "ConfigMap one: created",
    "ConfigMap two: failed",
    "ConfigMap three: unsent",
  ])
  expect(shown.view().result).toMatchObject({
    tone: "failed",
    text: "Stopped at ConfigMap two: it was not created",
    detail: "Two is invalid",
  })
  expect(shown.view().summary).toBe(
    "3 resources, 1 created, 1 failed, 1 not created yet",
  )
  expect(shown.notes(1)).toEqual(["error Two is invalid"])
  expect(shown.view().pending).toBe(2)
  // Even if some were created, it counts as unfinished while any remain.
  expect(shown.view().dirty).toBe(true)

  delete shown.answers.two
  shown.set(join(map("one"), map("two", "app", "data: {a: b}\n"), map("three")))
  expect(shown.states()[1]).toBe("ConfigMap two: unsent")
  expect(shown.notes(1)).toEqual(["plain Last attempt: Two is invalid"])
  expect(shown.view().result).toBeNull()
  await shown.create()
  expect(shown.sent).toEqual(["one", "two", "two", "three"])
  expect(shown.view().result?.text).toBe("Created 3 resources")
})

it("sends a document with a fixed name as a new object", async () => {
  const shown = show(map("Bad"), {
    answers: { Bad: rejected(422, "invalid name") },
  })
  await shown.create()
  shown.set(map("good"))
  expect(shown.states()).toEqual(["ConfigMap good: unsent"])
  await shown.create()
  expect(shown.sent).toEqual(["Bad", "good"])
})

it("moves on without overwriting when an object with the same name exists, and does not resend it on continue", async () => {
  const shown = show(join(map("one"), map("two"), map("three")), {
    answers: {
      one: rejected(409, 'configmaps "one" already exists'),
      three: rejected(422, "no"),
    },
  })
  await shown.create()
  expect(shown.sent).toEqual(["one", "two", "three"])
  expect(shown.states()[0]).toBe("ConfigMap one: exists")
  delete shown.answers.three
  await shown.create()
  expect(shown.sent).toEqual(["one", "two", "three", "three"])
  expect(shown.view().result).toMatchObject({
    tone: "done",
    text: "Created 2 resources. 1 already existed and was not changed",
  })

  // Only that one can be sent again, for example after it is deleted.
  delete shown.answers.one
  act(() => shown.view().rows[0].onRetry?.())
  expect(shown.view().pending).toBe(1)
  await shown.create()
  expect(shown.sent.slice(4)).toEqual(["one"])
})

it.each([
  'Operation cannot be fulfilled on resourcequotas "q": the object has been modified',
  'object is being deleted: configmaps "one" already exists',
])(
  "stops as a failure on a 409 other than one for an object with the same name that stays: %s",
  async (error) => {
    const shown = show(join(map("one"), map("two")), {
      answers: { one: rejected(409, error) },
    })
    await shown.create()
    expect(shown.sent).toEqual(["one"])
    expect(shown.states()[0]).toBe("ConfigMap one: failed")
  },
)

it("stops with a notice that it may have been created when there is no response, and the same for 5xx", async () => {
  for (const answer of [
    { kind: "unanswered", error: "timed out" } as const,
    rejected(504, "gateway timeout"),
  ]) {
    const shown = show(join(map("one"), map("two")), {
      answers: { one: answer },
    })
    await shown.create()
    expect(shown.sent).toEqual(["one"])
    expect(shown.states()[0]).toBe("ConfigMap one: unconfirmed")
    expect(shown.view().unconfirmed).toBe(
      "Could not confirm whether ConfigMap one was created.",
    )
    // Even if the name is fixed, keeps that what was sent under the old name has not been verified.
    shown.set(map("renamed"))
    expect(shown.view().unconfirmed).toContain("ConfigMap one")
    shown.set(join(map("one"), map("two")))

    shown.answers.one = rejected(409, 'configmaps "one" already exists')
    await shown.create()
    expect(shown.states()).toEqual([
      "ConfigMap one: exists",
      "ConfigMap two: created",
    ])
    expect(shown.notes(0)[0]).toContain(
      "The request that was not answered may have created it.",
    )
    expect(shown.view().unconfirmed).toBeNull()
    cleanup()
  }
})

it("does not send the rest when rejected before sending (such as switching to Read-only midway)", async () => {
  const shown = show(join(map("one"), map("two")), {
    answers: { one: "This tab is read-only" },
  })
  await shown.create()
  expect(shown.sent).toEqual(["one"])
  expect(shown.notes(0)).toEqual(["error This tab is read-only"])
})

it("sends nothing after the one in flight when the pane is closed, and reports what was created", async () => {
  let answer: (outcome: ChangeOutcome) => void = () => {}
  const shown = show(join(map("one"), map("two"), map("three")), {
    answers: {
      two: new Promise((resolve) => {
        answer = resolve
      }),
    },
  })
  await shown.create()
  expect(shown.view().creating).toBe(true)
  expect(shown.view().unconfirmed).toBe(
    "The other 1 resource will not be created.",
  )
  shown.unmount()
  answer({ kind: "done", object: { metadata: { name: "two" } }, warnings: [] })
  await vi.advanceTimersByTimeAsync(0)
  expect(shown.sent).toEqual(["one", "two"])
  expect(shown.onCreated.mock.calls[0][0].map(nameOf)).toEqual(["one", "two"])
})

it("cannot send when Read-only or when there is a document outside the writable scope", async () => {
  const shown = show(join(map("one"), map("two", "other")))
  expect(shown.view().lock).toBeNull()
  shown.set(join(map("one"), map("two", "other")), READ_ONLY)
  expect(shown.view().lock).toContain("read-only")
  await shown.create()
  shown.set(join(map("one"), map("two", "other")), {
    kind: "writable",
    scope: { kind: "namespace", name: "app" },
    until: null,
  })
  expect(shown.view().lock).toBe(
    "Writable only in app. This resource is in other.",
  )
  expect(shown.notes(0)).toEqual([])
  expect(shown.notes(1)).toEqual([
    "error Writable only in app. This resource is in other.",
  ])
  await shown.create()
  expect(shown.sent).toEqual([])
})

it("sends none when any document has errors", async () => {
  const shown = show(join(map("one"), "apiVersion: v1\nkind: ConfigMap\n"))
  expect(shown.view().blocked).toBe("Fix the errors in the manifests first")
  expect(shown.notes(1)).toContain("error Error: metadata.name is required")
  await shown.create()
  expect(shown.sent).toEqual([])
})

const CRD = [
  "apiVersion: apiextensions.k8s.io/v1",
  "kind: CustomResourceDefinition",
  "metadata:",
  "  name: widgets.example.com",
  "spec:",
  "  group: example.com",
  "  names: {kind: Widget, plural: widgets}",
  "",
].join("\n")
const WIDGET =
  "apiVersion: example.com/v1\nkind: Widget\nmetadata:\n  name: w\n  namespace: app\n"

it("waits until a kind from a created CRD is usable before sending its documents, without waiting for other documents", async () => {
  const shown = show(
    join(CRD, map("one"), WIDGET, WIDGET.replace("w\n", "v\n")),
  )
  // Kinds added by a CRD in the same text are not reported even if absent from the list of kinds.
  expect(shown.notes(2)).toEqual([])
  await shown.create()
  expect(shown.sent).toEqual(["widgets.example.com", "one"])
  expect(shown.states()[2]).toBe("Widget w: waiting")
  expect(shown.readObject).not.toHaveBeenCalled()
  await act(() => vi.advanceTimersByTimeAsync(CRD_CHECK_MS))
  // Waits only once.
  expect(shown.readObject).toHaveBeenCalledTimes(1)
  expect(shown.sent.slice(2)).toEqual(["w", "v"])
})

it("reports unknown kinds without refusing them", () => {
  const shown = show(WIDGET)
  expect(shown.view().blocked).toBeNull()
  expect(shown.notes(0)).toEqual([
    "warning Widget (example.com/v1) is not in the list of kinds in this cluster.",
  ])
})

it("shows on the row that a document without a namespace is created in the default namespace, and asks only about unknown kinds", async () => {
  const shown = show(
    join(
      "apiVersion: v1\nkind: ConfigMap\nmetadata:\n  name: one\n",
      "apiVersion: v1\nkind: Namespace\nmetadata:\n  name: app\n",
      "apiVersion: example.com/v1\nkind: Widget\nmetadata:\n  name: w\n",
    ),
  )
  expect(shown.view().rows.map(({ namespace }) => namespace)).toEqual([
    "default",
    "",
    // Unknown whether the kind is namespaced.
    null,
  ])
  expect(shown.notes(0)[0]).toContain("metadata.namespace is not set")
  await act(() => vi.advanceTimersByTimeAsync(1_000))
  expect(shown.listApiResources.mock.calls).toEqual([["c", "example.com/v1"]])
})

it("sends text exported from a cluster with the server fields removed, and lists the removed fields on the row", async () => {
  const shown = show(
    `apiVersion: v1\nkind: List\nitems:\n- apiVersion: v1\n  kind: ConfigMap\n  metadata:\n    name: one\n    namespace: app\n    resourceVersion: "5"\n    uid: u1\n  data: {a: b}\n`,
  )
  expect(shown.notes(0)).toEqual([
    "plain Fields removed before sending: metadata.resourceVersion, metadata.uid",
  ])
  await shown.create()
  expect(shown.applyManifest.mock.calls[0][1]).toEqual({
    apiVersion: "v1",
    kind: "ConfigMap",
    metadata: { name: "one", namespace: "app" },
    data: { a: "b" },
  })
})

it("does not send a document even if its text is edited after it was created, and says it will not be sent", async () => {
  const shown = show(map("one"))
  await shown.create()
  shown.set(map("one", "app", "data: {a: b}\n"))
  expect(shown.states()).toEqual(["ConfigMap one: created"])
  expect(shown.notes(0)[0]).toContain("These edits are not sent")
  expect(shown.view().pending).toBe(0)
  expect(shown.view().dirty).toBe(true)
})

it("removes Secret values from API server warnings and reasons", async () => {
  const secret = (name: string) =>
    `apiVersion: v1\nkind: Secret\nmetadata:\n  name: ${name}\n  namespace: app\nstringData:\n  token: mark-secret\n`
  const shown = show(join(secret("one"), secret("two")), {
    answers: {
      one: { kind: "done", object: {}, warnings: ["saw mark-secret"] },
      two: rejected(400, "bad value mark-secret"),
    },
  })
  await shown.create()
  expect(shown.notes(0)).toEqual([
    "warning Warning from the server: saw <hidden>",
  ])
  expect(shown.notes(1)).toEqual(["error Bad value <hidden>"])
})

it("does not send the previous text until the split catches up with the current text", async () => {
  const applyManifest = vi.fn<ClusterApi["applyManifest"]>(
    async (_id, manifest) => ({ kind: "done", object: manifest, warnings: [] }),
  )
  const seen: { text: string; view: ReturnType<typeof useManifestImport> }[] =
    []
  const { rerender } = renderHook(
    (text: string) => {
      const view = useManifestImport(
        { applyManifest, readObject: vi.fn(), listApiResources: vi.fn() },
        "c",
        text,
        {
          access: WRITABLE,
          kinds: RESOURCE_KINDS,
          kindsUnread: false,
          defaultNamespace: "default",
          contextSetsNamespace: false,
          locate: () => null,
          onCreated: () => {},
        },
      )
      seen.push({ text, view })
      return view
    },
    { initialProps: map("old") },
  )
  rerender(map("new"))
  const behind = seen.filter(
    ({ text, view }) =>
      text === map("new") && view.rows[0].label.includes("old"),
  )
  expect(behind.length).toBeGreaterThan(0)
  for (const { view } of behind) {
    expect(view.blocked).toBe("Reading the manifests…")
    await act(async () => view.create())
  }
  expect(applyManifest).not.toHaveBeenCalled()
  expect(seen[seen.length - 1].view.blocked).toBeNull()
})

it("creates nothing while a document holds an integer too large to keep exactly", async () => {
  const shown = show(
    join(map("one"), map("two", "app", "big: 9007199254740993\n")),
  )
  await shown.create()

  expect(shown.view().blocked).not.toBe("")
  expect(shown.applyManifest).not.toHaveBeenCalled()
})
