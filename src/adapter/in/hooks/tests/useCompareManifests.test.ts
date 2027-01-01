import { act, cleanup, renderHook } from "@testing-library/react"
import { afterEach, expect, it, vi } from "vitest"
import { useCompareManifests } from "@/adapter/in/hooks/useCompareManifests"
import { encodeText } from "@/domain/base64"
import { RefusedError } from "@/domain/refused"
import { RESOURCE_KINDS, type ResourceRef } from "@/domain/resource"
import type { ClusterApi, ReadOutcome } from "@/port/cluster-api"

afterEach(cleanup)

const refused = (code: number, error: string): ReadOutcome<never> => ({
  kind: "refused",
  code,
  error,
  retryable: false,
})
const missing = refused(404, "not found")
const join = (...parts: string[]) => parts.join("---\n")
const doc = (kind: string, name: string, rest = "", apiVersion = "v1") =>
  `apiVersion: ${apiVersion}\nkind: ${kind}\nmetadata:\n  name: ${name}\n${rest}`

// objects are items in the cluster or rejection answers, looked up by names of the form
// "ConfigMap/app"
function show(
  text: string,
  objects: Record<string, object | ReadOutcome<never>> = {},
) {
  const found = ({ kind, name }: ResourceRef) => objects[`${kind.kind}/${name}`]
  const readObject = vi.fn<ClusterApi["readObject"]>(async (_id, target) => {
    const object = found(target)
    if (object === undefined) return missing
    return "code" in object
      ? (object as ReadOutcome<never>)
      : { kind: "read", readAt: 1, object }
  })
  const getResource = vi.fn<ClusterApi["getResource"]>(async (_id, target) =>
    found(target),
  )
  const checkSecret = vi.fn<ClusterApi["checkSecret"]>(
    async (_id, _namespace, name, keys) =>
      `Secret/${name}` in objects
        ? {
            kind: "read",
            readAt: 1,
            missing: keys.filter((key) => key === "gone"),
          }
        : missing,
  )
  const listApiResources = vi.fn<ClusterApi["listApiResources"]>(
    async (_id, version) =>
      version === "autoscaling/v1"
        ? [
            {
              name: "horizontalpodautoscalers",
              kind: "HorizontalPodAutoscaler",
              namespaced: true,
            },
          ]
        : null,
  )
  const { result, rerender } = renderHook(
    (text: string) =>
      useCompareManifests(
        { readObject, getResource, checkSecret, listApiResources },
        "c",
        text,
        { kinds: RESOURCE_KINDS, defaultNamespace: "team" },
      ),
    { initialProps: text },
  )
  return {
    readObject,
    getResource,
    checkSecret,
    listApiResources,
    view: () => result.current,
    set: (text: string) => rerender(text),
    compare: async () => {
      await act(async () => result.current.compare())
      return result.current.result?.documents ?? []
    },
  }
}

it("marks each document same, different, missing or unreadable, reading nothing until pressed", async () => {
  const shown = show(
    join(
      doc("ConfigMap", "same", "data: {a: b}\n"),
      doc("ConfigMap", "changed", "data: {a: b}\n"),
      doc("ConfigMap", "gone"),
      doc("ConfigMap", "secured"),
      doc("Widget", "w", "", "example.com/v1"),
      "apiVersion: v1\nkind: ConfigMap\n",
    ),
    {
      "ConfigMap/same": {
        apiVersion: "v1",
        kind: "ConfigMap",
        metadata: { name: "same", namespace: "team" },
        data: { a: "b", more: "c" },
      },
      "ConfigMap/changed": {
        apiVersion: "v1",
        kind: "ConfigMap",
        metadata: { name: "changed" },
        data: { a: "x" },
      },
      "ConfigMap/secured": refused(403, "configmaps is forbidden"),
    },
  )
  expect(shown.readObject).not.toHaveBeenCalled()
  const documents = await shown.compare()
  expect(
    documents.map(({ label, state, namespace, reason }) => [
      label,
      state,
      namespace,
      reason,
    ]),
  ).toEqual([
    ["ConfigMap same", "same", "team", ""],
    ["ConfigMap changed", "different", "team", ""],
    ["ConfigMap gone", "missing", "team", ""],
    ["ConfigMap secured", "unread", "team", "Configmaps is forbidden"],
    [
      "Widget w",
      "unread",
      "",
      "The cluster does not have the kind Widget in example.com/v1",
    ],
    ["ConfigMap (no name)", "unread", "team", "metadata.name is required"],
  ])
  expect(documents[0].onlyLive).toEqual(["metadata.namespace", "data.more"])
  expect(documents[1].differences).toEqual([
    { field: "data.a", file: "b", live: "x" },
  ])
  // Only items in the cluster can be opened
  expect(documents.map(({ target }) => target !== null)).toEqual([
    true,
    true,
    false,
    false,
    false,
    false,
  ])
  expect(shown.view().result?.stale).toBe(false)
  shown.set("other: text")
  expect(shown.view().result?.stale).toBe(true)
})

it("reads a document not in the preferred version with its version, asking once per version", async () => {
  const hpa = (name: string) =>
    doc("HorizontalPodAutoscaler", name, "", "autoscaling/v1")
  const shown = show(join(hpa("a"), hpa("b")))
  await shown.compare()
  expect(shown.listApiResources).toHaveBeenCalledTimes(1)
  expect(shown.readObject.mock.calls[0][1]).toMatchObject({
    kind: {
      group: "autoscaling",
      version: "v1",
      plural: "horizontalpodautoscalers",
    },
    namespace: "team",
  })
})

it("reads Secret values only when it exists, keeping only the names of differing keys in the result", async () => {
  const secret = (name: string) =>
    doc("Secret", name, "stringData: {same: mark-same, token: mark-file}\n")
  const shown = show(join(secret("app"), secret("gone")), {
    "Secret/app": {
      apiVersion: "v1",
      kind: "Secret",
      metadata: { name: "app" },
      data: { same: encodeText("mark-same"), token: encodeText("mark-live") },
    },
  })
  const documents = await shown.compare()
  // Existence is checked by requesting the name only
  expect(shown.readObject.mock.calls.map((call) => call[2])).toEqual([
    ["metadata/uid"],
    ["metadata/uid"],
  ])
  expect(shown.getResource.mock.calls.map((call) => call[1].name)).toEqual([
    "app",
  ])
  expect(documents.map(({ state }) => state)).toEqual(["different", "missing"])
  expect(documents[0].differences).toEqual([
    { field: "data.token", file: "Hidden", live: "Hidden" },
  ])
  const kept = JSON.stringify(shown.view().result)
  for (const value of ["mark-same", "mark-file", "mark-live"]) {
    expect(kept).not.toContain(value)
    expect(kept).not.toContain(encodeText(value))
  }
})

it("when a Secret value cannot be read, marks it unreadable with the reason", async () => {
  const shown = show(doc("Secret", "app"), { "Secret/app": {} })
  shown.getResource.mockRejectedValue(new RefusedError(403, "no get"))
  expect((await shown.compare())[0]).toMatchObject({
    state: "unread",
    target: null,
  })
})

const pod = (name: string) =>
  doc(
    "Pod",
    name,
    [
      "spec:",
      "  serviceAccountName: runner",
      "  containers:",
      "  - name: app",
      "    image: nginx:1.27",
      "    env:",
      "    - name: A",
      "      valueFrom: {secretKeyRef: {name: creds, key: gone}}",
      "    envFrom:",
      "    - configMapRef: {name: here}",
      "    - configMapRef: {name: lost}",
      "",
    ].join("\n"),
  )

it("checks each reference once and notes missing keys and presence in the same body", async () => {
  const shown = show(join(pod("one"), pod("two"), doc("ConfigMap", "here")), {
    "Secret/creds": {},
    "ServiceAccount/runner": refused(403, "no access"),
  })
  const [one, two] = await shown.compare()
  expect(
    Object.fromEntries(
      one.references.map(({ label, status, note }) => [label, [status, note]]),
    ),
  ).toEqual({
    "Secret creds": ["found", 'Without the key "gone"'],
    "ConfigMap here": ["missing", "It is in this file."],
    "ConfigMap lost": ["missing", ""],
    "ServiceAccount runner": ["unknown", "No access"],
  })
  expect(two.references).toEqual(one.references)
  expect(shown.checkSecret).toHaveBeenCalledTimes(1)
})

it("shows the done count; cancelling sends no more and ignores answers that arrive", async () => {
  const names = Array.from({ length: 10 }, (_, at) => `m${at}`)
  const shown = show(join(...names.map((name) => doc("ConfigMap", name))))
  const answers: (() => void)[] = []
  shown.readObject.mockImplementation(
    () => new Promise((resolve) => answers.push(() => resolve(missing))),
  )
  await shown.compare()
  expect(shown.view().comparing).toEqual({ done: 0, total: 10 })
  // Pressing twice does not resend
  await shown.compare()
  expect(shown.readObject).toHaveBeenCalledTimes(6)
  await act(async () => answers[0]())
  expect(shown.view().comparing).toEqual({ done: 1, total: 10 })
  expect(shown.readObject).toHaveBeenCalledTimes(7)

  act(() => shown.view().cancel())
  expect(shown.view()).toMatchObject({ comparing: null, cancelled: true })
  await act(async () => {
    for (const answer of answers) answer()
  })
  expect(shown.readObject).toHaveBeenCalledTimes(7)
  expect(shown.view()).toMatchObject({ comparing: null, result: null })

  shown.readObject.mockImplementation(async () => missing)
  expect(await shown.compare()).toHaveLength(10)
  expect(shown.view()).toMatchObject({ comparing: null, cancelled: false })
})

it("cannot read a document with an integer too large to compare, and still compares the other items", async () => {
  const item = (name: string, big: string) =>
    `- {apiVersion: v1, kind: ConfigMap, metadata: {name: ${name}}, big: ${big}}\n`
  const object = (name: string, big: number) => ({
    apiVersion: "v1",
    kind: "ConfigMap",
    metadata: { name },
    big,
  })
  const shown = show(
    `apiVersion: v1\nkind: List\nx: &all\n${item("small", "1")}${item("large", "9007199254740993")}items: *all\n`,
    {
      "ConfigMap/small": object("small", 1),
      "ConfigMap/large": object("large", 2 ** 53),
    },
  )

  const documents = await shown.compare()

  expect(documents.map(({ label, state }) => [label, state])).toEqual([
    ["ConfigMap small", "same"],
    ["ConfigMap large", "unread"],
  ])
  expect(documents[1].reason).toContain("Use kubectl")
})
