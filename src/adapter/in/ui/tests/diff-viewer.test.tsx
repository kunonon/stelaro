import { cleanup, render } from "@testing-library/react"
import { afterEach, expect, it, vi } from "vitest"

const fake = vi.hoisted(() => ({
  created: [] as Record<string, unknown>[],
  // Those not yet cleaned up.
  alive: new Set<string>(),
  theme: "",
  updated: [] as Record<string, unknown>[],
}))

vi.mock("monaco-editor/editor/editor.worker.js?worker", () => ({
  default: class {},
}))
vi.mock("monaco-editor/features/register.all.js", () => ({}))
vi.mock("monaco-editor/languages/definitions/yaml/register.js", () => ({}))
vi.mock("monaco-editor/editor/editor.api.js", () => ({
  editor: {
    createDiffEditor: (
      _host: HTMLElement,
      options: Record<string, unknown>,
    ) => {
      fake.created.push(options)
      fake.alive.add("editor")
      return {
        setModel: () => {},
        updateOptions: (options: Record<string, unknown>) =>
          fake.updated.push(options),
        dispose: () => fake.alive.delete("editor"),
      }
    },
    createModel: (text: string) => {
      fake.alive.add(text)
      return { dispose: () => fake.alive.delete(text) }
    },
    setTheme: (theme: string) => {
      fake.theme = theme
    },
  },
}))

import DiffViewer from "@/adapter/in/ui/diff-viewer"

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

it("creates it read-only, without ignoring indentation differences, and collapsing unchanged parts", () => {
  render(
    <DiffViewer
      original="a"
      modified="b"
      originalLabel="Current version"
      modifiedLabel="After saving"
      colorScheme="light"
    />,
  )
  expect(fake.created[0]).toMatchObject({
    ignoreTrimWhitespace: false,
    hideUnchangedRegions: { enabled: true },
    renderIndicators: true,
    readOnly: true,
    originalEditable: false,
    // Lets keyboard focus leave with Tab.
    tabFocusMode: true,
    originalAriaLabel: "Current version",
    modifiedAriaLabel: "After saving",
  })
  expect(fake.theme).toBe("vs")
})

it("cleans up the previous editor and bodies when the body changes and on unmount", () => {
  const view = (modified: string) => (
    <DiffViewer
      original="a"
      modified={modified}
      originalLabel="Before"
      modifiedLabel="After"
    />
  )
  const { rerender, unmount } = render(view("b"))
  rerender(view("c"))
  expect([...fake.alive].sort()).toEqual(["a", "c", "editor"])
  unmount()
  expect([...fake.alive]).toEqual([])
})

it("decides side-by-side from the width, and does not change it while hidden with width 0", () => {
  let resize = (_width: number) => {}
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(callback: (entries: unknown[]) => void) {
        resize = (width) => callback([{ contentRect: { width } }])
      }
      observe() {}
      disconnect() {}
    },
  )
  render(
    <DiffViewer
      original="a"
      modified="b"
      originalLabel="Before"
      modifiedLabel="After"
    />,
  )
  expect(fake.created[fake.created.length - 1]).toMatchObject({
    useInlineViewWhenSpaceIsLimited: false,
  })
  for (const width of [1300, 0, 1300, 900]) resize(width)
  expect(fake.updated).toEqual([
    { renderSideBySide: true },
    { renderSideBySide: true },
    { renderSideBySide: false },
  ])
})
