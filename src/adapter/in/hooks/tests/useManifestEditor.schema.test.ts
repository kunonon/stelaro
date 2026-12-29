import { act, renderHook, waitFor } from "@testing-library/react"
import { expect, it, vi } from "vitest"
import { useManifestEditor } from "@/adapter/in/hooks/useManifestEditor"
import type { KindDefinitions } from "@/domain/schema"
import { WIDGET } from "@/domain/tests/kind-definitions"
import type { ClusterApi, ReadOutcome } from "@/port/cluster-api"

type Schema = ReadOutcome<KindDefinitions>
const read: Schema = { kind: "read", readAt: 0, ...WIDGET }
const refused = (code: number | null, error = "no"): Schema => ({
  kind: "refused",
  code,
  error,
  retryable: false,
})

const WIDGET_BASE = {
  apiVersion: "example.com/v1",
  kind: "Widget",
  metadata: { name: "" },
}

function apiOf(readSchema: ClusterApi["readSchema"]) {
  return {
    readSchema: vi.fn(readSchema),
    applyManifest: vi.fn<ClusterApi["applyManifest"]>(),
    getResource: vi.fn<ClusterApi["getResource"]>(),
    listApiResources: async () => null,
  }
}

const messages = (problems: { message: string }[]) =>
  problems.map(({ message }) => message)

it("switches to a template listing the required fields when the definitions arrive, and flags the empty fields", async () => {
  const api = apiOf(async () => read)
  const { result } = renderHook(() =>
    useManifestEditor(api, "c", "create", WIDGET_BASE, vi.fn(), {
      described: true,
      expand: true,
    }),
  )
  expect(result.current.text).not.toContain("spec:")
  await waitFor(() => expect(result.current.text).toContain("mode:"))
  expect(result.current.dirty).toBe(false)
  expect(messages(result.current.problems)).toContain(
    "spec.host is required and is still empty",
  )
  expect(result.current.schemaNote).toBeNull()
  expect(api.readSchema).toHaveBeenCalledTimes(1)
  // Writing a value does not stop saving.
  act(() =>
    result.current.setText(
      result.current.text
        .replace('name: ""', "name: a")
        .replace("size:", "sise:"),
    ),
  )
  expect(messages(result.current.problems)).toContain(
    "spec.sise is not a known field of Widget",
  )
  expect(result.current.canSave).toBe(true)
})

it("does not replace the text when the definitions arrive after writing has started", async () => {
  let answer: (schema: Schema) => void = () => {}
  const api = apiOf(() => new Promise((resolve) => (answer = resolve)))
  const { result } = renderHook(() =>
    useManifestEditor(api, "c", "create", WIDGET_BASE, vi.fn(), {
      described: true,
      expand: true,
    }),
  )
  await waitFor(() => expect(api.readSchema).toHaveBeenCalled())
  const mine = `${result.current.text}spec: { mode: Slow }\n`
  act(() => result.current.setText(mine))
  await act(async () => answer(read))
  expect(result.current.text).toBe(mine)
  // Validation applies to the written text.
  expect(messages(result.current.problems)).toContain(
    "spec.mode must be one of Fast, Safe",
  )
})

it("reports the reasons it cannot be read separately, and allows re-reading only when reading failed", async () => {
  const answers = [refused(500, "boom"), refused(404)]
  const api = apiOf(async () => answers.shift() ?? read)
  const { result, rerender } = renderHook(
    ({ reconnects }) =>
      useManifestEditor(api, "c", "create", WIDGET_BASE, vi.fn(), {
        described: true,
        reconnects,
      }),
    { initialProps: { reconnects: 0 } },
  )
  await waitFor(() =>
    expect(result.current.schemaNote?.text).toContain(
      "could not be read: boom",
    ),
  )
  act(() => result.current.schemaNote?.onRetry?.())
  await waitFor(() =>
    expect(result.current.schemaNote?.text).toContain(
      "does not publish definitions for example.com/v1",
    ),
  )
  expect(result.current.schemaNote?.onRetry).toBeUndefined()
  // Reads once more after reconnecting.
  rerender({ reconnects: 1 })
  await waitFor(() => expect(result.current.schemaNote).toBeNull())
  expect(api.readSchema).toHaveBeenCalledTimes(3)
})

it("says so when the CRD does not publish its fields", async () => {
  const api = apiOf(async () => ({
    kind: "read",
    readAt: 0,
    root: null,
    definitions: {},
  }))
  const { result } = renderHook(() =>
    useManifestEditor(api, "c", "create", WIDGET_BASE, vi.fn(), {
      described: true,
    }),
  )
  await waitFor(() =>
    expect(result.current.schemaNote?.text).toContain(
      "does not publish the fields of Widget",
    ),
  )
})

it("does not read until the YAML tab is shown", async () => {
  const api = apiOf(async () => read)
  const { rerender } = renderHook(
    ({ described }) =>
      useManifestEditor(api, "c", "update", WIDGET_BASE, vi.fn(), {
        described,
      }),
    { initialProps: { described: false } },
  )
  await act(() => new Promise((resolve) => setTimeout(resolve, 20)))
  expect(api.readSchema).not.toHaveBeenCalled()
  rerender({ described: true })
  await waitFor(() => expect(api.readSchema).toHaveBeenCalledTimes(1))
})

it("does not stack definition-based findings on lines the API server rejected", async () => {
  const api = apiOf(async () => read)
  api.applyManifest.mockResolvedValue({
    kind: "rejected",
    code: 422,
    error: "Widget is invalid",
    conflict: false,
    replaced: false,
    causes: [{ field: "spec.mode", message: "Unsupported value" }],
  } as never)
  const source = {
    ...WIDGET_BASE,
    metadata: { name: "a" },
    spec: { mode: "Slow", nope: 1, host: "h", size: 1, parts: [] },
  }
  const { result } = renderHook(() =>
    useManifestEditor(api, "c", "create", source, vi.fn(), { described: true }),
  )
  const mode = "spec.mode must be one of Fast, Safe"
  await waitFor(() => expect(messages(result.current.problems)).toContain(mode))
  await act(() => result.current.save())
  expect(result.current.failure?.problems).toHaveLength(1)
  expect(messages(result.current.problems)).not.toContain(mode)
  expect(messages(result.current.problems)).toContain(
    "spec.nope is not a known field of Widget",
  )
  // Once the text changes, the rejected reason's location is no longer used, so it appears again.
  act(() => result.current.setText(`${result.current.text}# x\n`))
  expect(messages(result.current.problems)).toContain(mode)
})

it("does not discard read definitions on an earlier failure arriving after a reconnect, or on a failed re-read", async () => {
  const answers: ((schema: Schema) => void)[] = []
  const api = apiOf(() => new Promise((resolve) => answers.push(resolve)))
  const { result, rerender } = renderHook(
    ({ reconnects }) =>
      useManifestEditor(api, "c", "create", WIDGET_BASE, vi.fn(), {
        described: true,
        expand: true,
        reconnects,
      }),
    { initialProps: { reconnects: 0 } },
  )
  await waitFor(() => expect(answers).toHaveLength(1))
  rerender({ reconnects: 1 })
  await act(async () => answers[1](read))
  expect(result.current.text).toContain("mode:")
  await act(async () => answers[0](refused(null, "timed out")))
  expect(result.current.schemaNote).toBeNull()
  rerender({ reconnects: 2 })
  await act(async () => answers[2](refused(null, "timed out")))
  expect(result.current.schemaNote).toBeNull()
  expect(result.current.text).toContain("mode:")
})
