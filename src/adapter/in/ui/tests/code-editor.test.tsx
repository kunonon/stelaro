import { cleanup, fireEvent, render } from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

// The registered hover and completion providers.
type Provider = Record<
  string,
  (model: unknown, position: { lineNumber: number; column: number }) => unknown
>

// A fake Monaco. Like the real one, setValue fires the change subscription after changing the
// contents.
const fake = vi.hoisted(() => {
  const state = {
    value: "",
    listener: null as null | (() => void),
    setValue: null as null | ReturnType<typeof import("vitest").vi.fn>,
    restoreViewState: null as null | ReturnType<typeof import("vitest").vi.fn>,
    updateOptions: null as null | ReturnType<typeof import("vitest").vi.fn>,
    setModelMarkers: null as null | ReturnType<typeof import("vitest").vi.fn>,
    setTheme: null as null | ReturnType<typeof import("vitest").vi.fn>,
    model: { dispose() {}, getValue: () => state.value },
    hover: { isHoverVisible: false },
    trigger: null as null | ReturnType<typeof import("vitest").vi.fn>,
    executeEdits: null as null | ReturnType<typeof import("vitest").vi.fn>,
    setPosition: null as null | ReturnType<typeof import("vitest").vi.fn>,
    hoverProvider: null as null | Provider,
    completionProvider: null as null | Provider,
  }
  return state
})

vi.mock("monaco-editor/editor/editor.worker.js?worker", () => ({
  default: class {},
}))
vi.mock("monaco-editor/features/register.all.js", () => ({}))
vi.mock("monaco-editor/languages/definitions/yaml/register.js", () => ({}))
vi.mock("monaco-editor/editor/editor.api.js", () => {
  fake.setValue = vi.fn((value: string) => {
    fake.value = value
    fake.listener?.()
  })
  fake.restoreViewState = vi.fn()
  fake.updateOptions = vi.fn()
  fake.setModelMarkers = vi.fn()
  fake.setTheme = vi.fn()
  fake.trigger = vi.fn()
  fake.executeEdits = vi.fn()
  fake.setPosition = vi.fn()
  return {
    MarkerSeverity: { Error: 8, Warning: 4, Info: 2 },
    languages: {
      CompletionItemKind: { Property: 9 },
      registerHoverProvider: (_: string, provider: Provider) => {
        fake.hoverProvider = provider
      },
      registerCompletionItemProvider: (_: string, provider: Provider) => {
        fake.completionProvider = provider
      },
    },
    editor: {
      create: (_host: HTMLElement, options: { value: string }) => {
        fake.value = options.value
        return {
          getValue: () => fake.value,
          setValue: fake.setValue,
          saveViewState: () => "view",
          restoreViewState: fake.restoreViewState,
          updateOptions: fake.updateOptions,
          getModel: () => fake.model,
          getContribution: () => fake.hover,
          getPosition: () => ({ lineNumber: 2, column: 5 }),
          setPosition: fake.setPosition,
          pushUndoStop() {},
          trigger: fake.trigger,
          executeEdits: fake.executeEdits,
          onDidChangeModelContent: (listener: () => void) => {
            fake.listener = listener
            return { dispose() {} }
          },
          dispose() {},
        }
      },
      setModelMarkers: fake.setModelMarkers,
      setTheme: fake.setTheme,
    },
  }
})

import { createRef } from "react"
import { CodeEditor, type CodeEditorHandle } from "@/adapter/in/ui/code-editor"
import type { EditorAssist } from "@/adapter/in/ui/editor-assist"

beforeEach(() => {
  fake.listener = null
  fake.setValue?.mockClear()
  fake.updateOptions?.mockClear()
  fake.setModelMarkers?.mockClear()
  fake.setTheme?.mockClear()
})

// If the editor of a previous test remains, it keeps running with fake.listener and fake.value
// shared, so remove it every time.
afterEach(() => {
  cleanup()
})

describe("CodeEditor", () => {
  it("passes marker rows, columns and severity converted to Monaco names", () => {
    render(
      <CodeEditor
        value="a: 1"
        markers={[
          {
            startLine: 2,
            startColumn: 3,
            endLine: 4,
            endColumn: 5,
            message: "bad",
            severity: "warning",
          },
        ]}
      />,
    )
    expect(fake.setModelMarkers).toHaveBeenLastCalledWith(
      fake.model,
      "stelaro",
      [
        {
          startLineNumber: 2,
          startColumn: 3,
          endLineNumber: 4,
          endColumn: 5,
          message: "bad",
          severity: 4,
        },
      ],
    )
  })

  it("does not call setValue when value equals the editor contents", () => {
    const { rerender } = render(<CodeEditor value="a: 1" />)
    rerender(<CodeEditor value="a: 1" />)
    expect(fake.setValue).not.toHaveBeenCalled()
  })

  it("calls setValue when the parent changes value, and does not call onChange", () => {
    const onChange = vi.fn()
    const { rerender } = render(<CodeEditor value="a: 1" onChange={onChange} />)
    rerender(<CodeEditor value="b: 2" onChange={onChange} />)
    expect(fake.setValue).toHaveBeenCalledWith("b: 2")
    // Do not move the reading position.
    expect(fake.restoreViewState).toHaveBeenCalledWith("view")
    expect(onChange).not.toHaveBeenCalled()
  })

  it("reports the user's edits with onChange", () => {
    const onChange = vi.fn()
    render(<CodeEditor value="a: 1" onChange={onChange} />)
    fake.value = "a: 12"
    fake.listener?.()
    expect(onChange).toHaveBeenCalledWith("a: 12")
  })

  it("applies changes of readOnly and aria-label with updateOptions", () => {
    const { rerender } = render(
      <CodeEditor value="" readOnly={false} aria-label="One" />,
    )
    fake.updateOptions?.mockClear()
    rerender(<CodeEditor value="" readOnly aria-label="Two" />)
    expect(fake.updateOptions).toHaveBeenCalledWith({ readOnly: true })
    expect(fake.updateOptions).toHaveBeenCalledWith({ ariaLabel: "Two" })
  })

  it("builds the hover from the current body and position, and passes it as written", () => {
    const hover = vi.fn<EditorAssist["hover"]>(() => ({
      range: { startLine: 1, startColumn: 1, endLine: 1, endColumn: 2 },
      lines: ["a: string", "[x](https://e.com) <b>"],
    }))
    const { rerender } = render(<CodeEditor value="a: 1" />)
    const ask = () =>
      fake.hoverProvider?.provideHover(fake.model, { lineNumber: 1, column: 2 })
    expect(ask()).toBeUndefined()
    rerender(
      <CodeEditor value="a: 1" assist={{ hover, complete: () => null }} />,
    )
    // Passes the typed text even with the body from before React re-renders.
    fake.value = "a: 12"
    expect(ask()).toEqual({
      range: {
        startLineNumber: 1,
        startColumn: 1,
        endLineNumber: 1,
        endColumn: 2,
      },
      contents: [
        { value: "a\\: string" },
        { value: "\\[x\\]\\(https\\:\\/\\/e\\.com\\) \\<b\\>" },
      ],
    })
    expect(hover).toHaveBeenCalledWith("a: 12", 1, 2)
  })

  it("lists completions in the order passed", () => {
    const range = { startLine: 1, startColumn: 1, endLine: 1, endColumn: 1 }
    const item = (label: string) => ({
      label,
      insert: `${label}: `,
      filter: label,
      detail: "string",
      info: "",
    })
    render(
      <CodeEditor
        value=""
        assist={{
          hover: () => null,
          complete: () => ({ range, items: [item("b"), item("a")] }),
        }}
      />,
    )
    const found = fake.completionProvider?.provideCompletionItems(fake.model, {
      lineNumber: 1,
      column: 1,
    }) as { suggestions: { insertText: string; sortText: string }[] }
    const { suggestions } = found
    expect(
      [...suggestions]
        .sort((a, b) => a.sortText.localeCompare(b.sortText))
        .map(({ insertText }) => insertText),
    ).toEqual(["b: ", "a: "])
  })

  it("Escape while a hover is shown closes only the hover and is not passed to the surrounding pane", () => {
    const outside = vi.fn()
    const { container } = render(
      // biome-ignore lint/a11y/noStaticElementInteractions: a container to see whether it reaches outside
      <div onKeyDown={outside}>
        <CodeEditor value="" />
      </div>,
    )
    const inner = container.firstElementChild?.firstElementChild as HTMLElement
    fake.hover.isHoverVisible = true
    fireEvent.keyDown(inner, { key: "Escape" })
    expect(fake.trigger).toHaveBeenCalledWith(
      "stelaro",
      "editor.action.hideHover",
      null,
    )
    expect(outside).not.toHaveBeenCalled()
    fake.hover.isHoverVisible = false
    fireEvent.keyDown(inner, { key: "Escape" })
    expect(outside).toHaveBeenCalledTimes(1)
  })

  it("Escape that ends an IME conversion does not close the hover", () => {
    const outside = vi.fn()
    const { container } = render(
      // biome-ignore lint/a11y/noStaticElementInteractions: a container to see whether it reaches outside
      <div onKeyDown={outside}>
        <CodeEditor value="" />
      </div>,
    )
    const inner = container.firstElementChild?.firstElementChild as HTMLElement
    fake.hover.isHoverVisible = true
    fireEvent.keyDown(inner, { key: "Escape", keyCode: 229 })
    fake.hover.isHoverVisible = false
    expect(fake.trigger).not.toHaveBeenCalled()
    expect(outside).toHaveBeenCalledTimes(1)
  })

  it("replace replaces the range and moves the cursor after it", () => {
    const ref = createRef<CodeEditorHandle>()
    render(<CodeEditor ref={ref} value="a: 1" />)
    expect(ref.current?.position()).toEqual({ line: 2, column: 5 })
    const range = { startLine: 1, startColumn: 4, endLine: 1, endColumn: 5 }
    ref.current?.replace(range, "22")
    expect(fake.executeEdits).toHaveBeenCalledWith("stelaro", [
      {
        range: {
          startLineNumber: 1,
          startColumn: 4,
          endLineNumber: 1,
          endColumn: 5,
        },
        text: "22",
      },
    ])
    expect(fake.setPosition).toHaveBeenLastCalledWith({
      lineNumber: 1,
      column: 6,
    })
    ref.current?.replace(range, "\n  b: 1")
    expect(fake.setPosition).toHaveBeenLastCalledWith({
      lineNumber: 2,
      column: 7,
    })
  })

  it("converts colorScheme to a Monaco theme name and sets it", () => {
    const { rerender } = render(<CodeEditor value="" colorScheme="dark" />)
    expect(fake.setTheme).toHaveBeenLastCalledWith("vs-dark")
    rerender(<CodeEditor value="" colorScheme="light" />)
    expect(fake.setTheme).toHaveBeenLastCalledWith("vs")
  })
})
