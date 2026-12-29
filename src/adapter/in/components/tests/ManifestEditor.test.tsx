import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react"
import { type Ref, useImperativeHandle } from "react"
import { afterEach, describe, expect, it, vi } from "vitest"
import {
  ManifestEditor,
  type ManifestEditorProps,
} from "@/adapter/in/components/ManifestEditor"
import type {
  ManifestFailure,
  ReviewView,
} from "@/adapter/in/hooks/useManifestEditor"
import type { ForecastInput, ManifestForecasts } from "@/domain/forecast"
import type { ManifestProblem } from "@/domain/manifest"

const editor = vi.hoisted(() => ({
  goTo: vi.fn(),
  focus: vi.fn(),
  position: () => ({ line: 3, column: 7 }),
  replace: vi.fn(),
}))

// The real editor cannot be rendered in jsdom, so replace it with a textarea.
vi.mock("@/adapter/in/ui/code-editor", () => ({
  CodeEditor: (props: {
    ref?: Ref<unknown>
    value: string
    readOnly?: boolean
    markers?: { message: string }[]
  }) => {
    useImperativeHandle(props.ref, () => editor)
    return (
      <textarea
        aria-label="Manifest"
        value={props.value}
        readOnly={props.readOnly}
        data-markers={props.markers?.map(({ message }) => message).join()}
        onChange={() => {}}
      />
    )
  },
}))
vi.mock("@/adapter/in/ui/diff-viewer", () => ({
  default: (props: { original: string; modified: string }) => (
    <pre data-testid="diff">{`${props.original}=>${props.modified}`}</pre>
  ),
}))

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

const props = (
  overrides: Partial<ManifestEditorProps>,
): ManifestEditorProps => ({
  text: "kind: Pod\n",
  problems: [],
  readOnly: false,
  colorScheme: "dark",
  canSave: true,
  dirty: true,
  busy: null,
  failure: null,
  saveLabel: "Save",
  onChange: () => {},
  onSave: () => {},
  onRevert: () => {},
  ...overrides,
})

const failure = (changes: Partial<ManifestFailure>): ManifestFailure => ({
  stage: "check",
  reason: "data: Invalid value",
  rejected: true,
  conflict: false,
  replaced: false,
  canSkip: false,
  readError: "",
  stale: false,
  problems: [],
  ...changes,
})

const button = (name: string) =>
  screen.getByRole<HTMLButtonElement>("button", { name })

it("counts the summary per severity, written singular for 1 and plural for 2 or more", () => {
  const problem = (severity: "error" | "warning") => ({
    severity,
    message: "bad",
    startLine: 1,
    startColumn: 1,
    endLine: 1,
    endColumn: 2,
  })
  render(
    <ManifestEditor
      {...props({
        problems: [problem("error"), problem("warning"), problem("warning")],
      })}
    />,
  )
  expect(screen.getByText("1 error, 2 warnings")).toBeTruthy()
})

it("the Problems list can be focused and scrolled by keyboard", () => {
  render(
    <ManifestEditor
      {...props({
        problems: [
          {
            severity: "error",
            message: "bad",
            startLine: 1,
            startColumn: 1,
            endLine: 1,
            endColumn: 2,
          },
        ],
      })}
    />,
  )
  expect(screen.getByLabelText("Problems").getAttribute("tabindex")).toBe("0")
})

it("shows the reason after fixing rejected text faintly with a prefix, without re-announcing it", () => {
  const { rerender } = render(
    <ManifestEditor {...props({ failure: failure({}) })} />,
  )
  expect(screen.getByRole("alert").textContent).toBe(
    "Not saved. The API server rejected this manifest: data: Invalid value",
  )

  rerender(<ManifestEditor {...props({ failure: failure({ stale: true }) })} />)
  expect(screen.queryByRole("alert")).toBeNull()
  const stale = screen.getByText("Last check was rejected: data: Invalid value")
  expect(stale.className).toContain("text-muted-foreground")
})

it("shows Reload and keep my edits only when passed, pressable even while readonly and not while saving", () => {
  const { rerender } = render(<ManifestEditor {...props({})} />)
  expect(
    screen.queryByRole("button", { name: "Reload and keep my edits" }),
  ).toBeNull()

  const onReload = vi.fn()
  rerender(
    <ManifestEditor
      {...props({ readOnly: true, onReloadKeepingEdits: onReload })}
    />,
  )
  button("Reload and keep my edits").click()
  expect(onReload).toHaveBeenCalledTimes(1)

  rerender(
    <ManifestEditor
      {...props({ busy: "saving", onReloadKeepingEdits: onReload })}
    />,
  )
  // Focus is kept while waiting, so it becomes aria-disabled rather than the disabled attribute.
  expect(button("Reload and keep my edits").getAttribute("aria-disabled")).toBe(
    "true",
  )
})

it("shows the bar and Reveal and disables editing while Secret values are masked", () => {
  const onReveal = vi.fn()
  render(
    <ManifestEditor
      {...props({ hidden: true, canSave: false, dirty: false, onReveal })}
    />,
  )
  expect(screen.getByText("Secret values are hidden.")).toBeTruthy()
  expect(screen.getByText("Values hidden")).toBeTruthy()
  expect(
    screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Manifest" })
      .readOnly,
  ).toBe(true)
  button("Reveal").click()
  expect(onReveal).toHaveBeenCalledTimes(1)
})

const problem = (message: string, startLine = 3): ManifestProblem => ({
  severity: "error",
  message,
  startLine,
  startColumn: 5,
  endLine: startLine,
  endColumn: 9,
})

it.each<[Partial<ManifestFailure>, string]>([
  [{ stage: "local", reason: "Fix it", rejected: false }, "Fix it"],
  [
    { reason: "timed out", rejected: false },
    "Not saved. The check did not finish: timed out",
  ],
  [
    { reason: "modified", conflict: true },
    "Not saved. The resource changed after you loaded it. modified",
  ],
  [
    { reason: "This resource was deleted and created again", replaced: true },
    "Not saved. This resource was deleted and created again",
  ],
  // When the version had advanced at dry-run. Do not write that it was not saved.
  [
    { reason: "It may have saved.", rejected: false, conflict: true },
    "It may have saved.",
  ],
  [
    { stage: "save", reason: "denied" },
    "Not saved. The API server rejected this manifest: denied",
  ],
  // A save timeout may have completed.
  [
    {
      stage: "save",
      reason: "the change may have been applied",
      rejected: false,
    },
    "the change may have been applied",
  ],
  [{ stage: "create", reason: "already exists" }, "already exists"],
])("text for failure reason %j", (changes, expected) => {
  render(<ManifestEditor {...props({ failure: failure(changes) })} />)
  expect(screen.getByRole("alert").textContent).toBe(expected)
})

it.each(["checking", "reading", "saving"] as const)(
  "stops both the text and the actions while waiting for a response (%s)",
  (busy) => {
    render(
      <ManifestEditor
        {...props({
          busy,
          failure: failure({ conflict: true }),
          onReloadKeepingEdits: () => {},
          onSkipCheck: () => {},
        })}
      />,
    )
    const pressable = screen
      .getAllByRole<HTMLButtonElement>("button")
      .filter(
        (entry) =>
          !entry.disabled && entry.getAttribute("aria-disabled") !== "true",
      )
    expect(pressable).toEqual([])
    expect(
      screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Manifest" })
        .readOnly,
    ).toBe(true)
    if (busy !== "reading")
      expect(
        screen.getByText(busy === "saving" ? "Saving…" : "Checking…"),
      ).toBeTruthy()
  },
)

it("shows creating, not saving, while waiting for the create response", () => {
  render(<ManifestEditor {...props({ busy: "saving", saveLabel: "Create" })} />)
  expect(button("Creating…")).toBeTruthy()
})

it("shows ⋯ only when there are items", () => {
  const { rerender } = render(<ManifestEditor {...props({})} />)
  expect(screen.queryByRole("button", { name: "More" })).toBeNull()
  rerender(
    <ManifestEditor
      {...props({ menu: [{ id: "a", label: "Compare with…", select() {} }] })}
    />,
  )
  expect(button("More")).toBeTruthy()
})

describe("list below the editor", () => {
  const rows = () =>
    within(screen.getByRole("list", { name: "Problems" }))
      .getAllByRole("listitem")
      .map((row) => row.textContent)
  const markers = () =>
    screen.getByRole("textbox", { name: "Manifest" }).dataset.markers

  it("marks API server reasons, moves the cursor when a line with a location is pressed, and underlines the text", () => {
    render(
      <ManifestEditor
        {...props({
          problems: [problem("local", 8)],
          failure: failure({
            reason: 'ConfigMap "a" is invalid. See 2 problems below.',
            problems: [
              {
                text: "spec.a: Required value",
                problem: problem("spec.a: Required value"),
              },
              { text: "spec.b: Bad", problem: null },
            ],
          }),
        })}
      />,
    )
    expect(rows()).toEqual([
      "Error from the server at Ln 3, Col 5: spec.a: Required value",
      "Error from the server: spec.b: Bad",
      "Error at Ln 8, Col 5: local",
    ])
    expect(
      screen.getByText("1 error, 2 problems from the API server"),
    ).toBeTruthy()
    expect(markers()).toBe("local,spec.a: Required value")
    fireEvent.click(
      button("Error from the server at Ln 3, Col 5: spec.a: Required value"),
    )
    expect(editor.goTo).toHaveBeenCalledWith(3, 5)
  })

  it("does not repeat in the list a reason without a location that is already in the text above", () => {
    render(
      <ManifestEditor
        {...props({
          failure: failure({
            reason: "denied: spec.b: Bad",
            problems: [{ text: "spec.b: Bad", problem: null }],
          }),
        })}
      />,
    )
    expect(screen.queryByRole("list", { name: "Problems" })).toBeNull()
  })

  it("removes underlines and line numbers and shows them faintly after the text changes", () => {
    render(
      <ManifestEditor
        {...props({
          failure: failure({
            stale: true,
            problems: [
              { text: "spec.a: Bad", problem: problem("spec.a: Bad") },
            ],
          }),
        })}
      />,
    )
    expect(rows()).toEqual(["Error from the server: spec.a: Bad"])
    expect(screen.getByText(/^Error from the server/).className).toContain(
      "text-muted-foreground",
    )
    expect(markers()).toBe("")
    expect(screen.getByText("No problems")).toBeTruthy()
  })

  it("shows the count and full text of warnings on a successful save, without failure color or alert", () => {
    const { rerender } = render(<ManifestEditor {...props({})} />)
    // Render the announcement container first and put only the text in later.
    const status = screen.getAllByRole("status")[0]
    expect(status.textContent).toBe("")
    rerender(
      <ManifestEditor
        {...props({ savedWarnings: ["spec.a is deprecated"] })}
      />,
    )
    expect(screen.getAllByRole("status")[0]).toBe(status)
    expect(status.textContent).toBe("Saved with 1 warning from the API server")
    expect(
      screen.getAllByText("Saved with 1 warning from the API server"),
    ).toHaveLength(2)
    expect(rows()).toEqual(["Warning from the server: spec.a is deprecated"])
    expect(screen.queryByRole("alert")).toBeNull()
    expect(document.querySelector(".text-destructive")).toBeNull()
  })

  const FORECASTS: ManifestForecasts = {
    state: "ready",
    items: [
      {
        id: "pods",
        group: "recreates",
        tone: "warning",
        text: "Stops all 3 pods",
        details: ["Changed fields: spec.a"],
      },
      { id: "n", group: "counts", tone: "effect", text: "Scales", details: [] },
    ],
  }

  it("collapses the forecast to one line, and swaps the list area for its content when pressed", () => {
    render(
      <ManifestEditor
        {...props({ problems: [problem("local")], forecasts: FORECASTS })}
      />,
    )
    const toggle = button("If you save: 1 effect, 1 warning")
    expect(toggle.getAttribute("aria-expanded")).toBe("false")
    expect(screen.queryByText(/Stops all 3 pods/)).toBeNull()
    expect(toggle.className).toContain("text-warning")
    expect(button("Save").getAttribute("aria-describedby")).toBe(
      screen.getByText("If you save: 1 effect, 1 warning").id,
    )

    fireEvent.click(toggle)
    expect(screen.queryByRole("list", { name: "Problems" })).toBeNull()
    expect(screen.getByText("Warning: Stops all 3 pods")).toBeTruthy()
    expect(screen.getByText("Changed fields: spec.a")).toBeTruthy()
    fireEvent.click(toggle)
    expect(rows()).toHaveLength(1)
  })

  it("opens a requested forecast every time it is requested and announces its arrival, writing create for creation", () => {
    const shown = (runs: number, status: string) => (
      <ManifestEditor
        {...props({
          forecasts: FORECASTS,
          preview: { runs, status },
          saveLabel: "Create",
        })}
      />
    )
    const { rerender } = render(shown(0, ""))
    const toggle = button("If you create: 1 effect, 1 warning")
    expect(toggle.getAttribute("aria-expanded")).toBe("false")
    rerender(shown(1, "Reading"))
    expect(toggle.getAttribute("aria-expanded")).toBe("true")
    expect(screen.getByRole("region", { name: "If you create" })).toBeTruthy()
    expect(
      screen.getAllByRole("status").map(({ textContent }) => textContent),
    ).toContain("Reading")
    // After closing, do not reopen even if the result of the same request arrives.
    fireEvent.click(toggle)
    rerender(shown(1, "Ready"))
    expect(toggle.getAttribute("aria-expanded")).toBe("false")
    rerender(shown(2, "Reading"))
    expect(toggle.getAttribute("aria-expanded")).toBe("true")
  })

  it("switches to the reason list when rejected while the forecast is open, after which the forecast can be opened again", () => {
    const { rerender } = render(
      <ManifestEditor {...props({ forecasts: FORECASTS })} />,
    )
    const toggle = () => button("If you save: 1 effect, 1 warning")
    fireEvent.click(toggle())
    const rejected = props({
      forecasts: FORECASTS,
      failure: failure({
        problems: [{ text: "spec.a: Bad", problem: problem("spec.a: Bad") }],
      }),
    })
    rerender(<ManifestEditor {...rejected} />)
    expect(rows()).toHaveLength(1)
    fireEvent.click(toggle())
    rerender(<ManifestEditor {...rejected} />)
    expect(screen.getByText("Warning: Stops all 3 pods")).toBeTruthy()
  })

  it.each<[Exclude<ForecastInput, object>, string]>([
    ["unchanged", "If you save: no changes"],
    ["invalid", "If you save: fix the errors to see the effects"],
  ])(
    "shows only the reason and disables it while there is no forecast (%s)",
    (state, text) => {
      render(<ManifestEditor {...props({ forecasts: { state } })} />)
      expect(button(text).getAttribute("aria-disabled")).toBe("true")
    },
  )

  it("shows no forecast line for unsupported kinds, and does not use the forecast as the save description while readonly", () => {
    const { rerender } = render(<ManifestEditor {...props({})} />)
    expect(screen.queryByText(/If you save/)).toBeNull()
    rerender(
      <ManifestEditor {...props({ readOnly: true, forecasts: FORECASTS })} />,
    )
    expect(button("Save").getAttribute("aria-describedby")).not.toBe(
      screen.getByText(/If you save/).id,
    )
  })
})

describe("review screen", () => {
  const review = (
    changes: Partial<Omit<ReviewView, "content">> = {},
    content: Partial<ReviewView["content"]> = {},
  ): ReviewView => ({
    checked: true,
    warnings: [],
    reason: null,
    ...changes,
    content: {
      before: "a: 1\n",
      after: "a: 2\n",
      changes: [{ label: "a", path: ["a"], before: 1, after: 2, others: [] }],
      serverChanges: [],
      notes: [],
      ...content,
    },
  })
  const page = (overrides: Partial<ManifestEditorProps>) => (
    <ManifestEditor
      {...props({ saveLabel: "Review and save", ...overrides })}
    />
  )

  it("shows in the change reason field that the previous reason remains and can be removed, and locks it while saving", () => {
    const reason = {
      value: "",
      onChange: vi.fn(),
      note: "Saved as an annotation.",
      existing: "INC-1",
      removeExisting: false,
      onRemoveExisting: vi.fn(),
    }
    const { rerender } = render(
      <ManifestEditor {...props({ review: review({ reason }) })} />,
    )
    const input = () =>
      screen.getByRole<HTMLInputElement>("textbox", {
        name: "Reason for change (optional)",
      })
    fireEvent.change(input(), { target: { value: "INC-2" } })
    expect(reason.onChange).toHaveBeenCalledWith("INC-2")
    expect(
      screen.getByText(
        'If you leave this empty, the new revision keeps the existing reason: "INC-1"',
      ),
    ).toBeTruthy()
    // When the field is focused, also announce that the previous reason is applied if empty.
    const describedBy = input().getAttribute("aria-describedby") ?? ""
    expect(
      describedBy
        .split(" ")
        .map((id) => document.getElementById(id)?.textContent)
        .join(" "),
    ).toMatch(/Saved as an annotation.*keeps the existing reason/)
    fireEvent.click(
      screen.getByRole("checkbox", { name: "Remove the existing reason" }),
    )
    expect(reason.onRemoveExisting).toHaveBeenCalledWith(true)
    rerender(
      <ManifestEditor
        {...props({ busy: "saving", review: review({ reason }) })}
      />,
    )
    expect(input().disabled).toBe(true)
  })

  it("lists the diff, warnings, forecasts, and fields changed by the API server, hiding the editor without removing it", async () => {
    const onConfirm = vi.fn()
    render(
      page({
        review: review(
          { warnings: ["old field"] },
          {
            serverChanges: [
              { label: "spec.replicas", text: "sent 3, returned 5" },
            ],
            notes: ["Values in stringData are stored in data (base64)."],
          },
        ),
        forecasts: {
          state: "ready",
          items: [
            {
              id: "x",
              group: "counts",
              tone: "effect",
              text: "Scales",
              details: [],
            },
          ],
        },
        onConfirm,
      }),
    )
    expect(screen.getByRole("heading", { name: "1 field changed" })).toBe(
      document.activeElement,
    )
    expect((await screen.findByTestId("diff")).textContent).toBe(
      "a: 1\n=>a: 2\n",
    )
    for (const text of [
      "- Current version",
      "+ After saving",
      "Warning from the server: old field",
      "Scales",
      "Values in stringData are stored in data (base64).",
    ])
      expect(screen.getByText(text)).toBeTruthy()
    expect(
      screen.getByRole("list", { name: "Changed by the API server" })
        .textContent,
    ).toBe("spec.replicas: sent 3, returned 5")
    expect(screen.getByLabelText("Manifest").closest("[hidden]")).not.toBeNull()
    fireEvent.click(button("Save"))
    expect(onConfirm).toHaveBeenCalledTimes(1)
  })

  it("says so and disables Save when no field changes, keeping the fields changed by the API server", () => {
    render(
      page({
        review: review(
          {},
          {
            changes: [],
            serverChanges: [
              { label: "status.phase", text: "your change is not kept" },
            ],
          },
        ),
      }),
    )
    expect(
      screen.getByText("This manifest makes no changes to the resource."),
    ).toBeTruthy()
    expect(button("Save").disabled).toBe(true)
    expect(screen.queryByTestId("diff")).toBeNull()
    expect(
      screen.getByRole("list", { name: "Changed by the API server" })
        .textContent,
    ).toBe("status.phase: your change is not kept")
  })

  it("states that nothing was checked when opened without checking", () => {
    render(page({ review: review({ checked: false }) }))
    expect(screen.getByText(/^Not checked by the API server\./)).toBeTruthy()
    expect(button("Save").disabled).toBe(false)
  })

  it("keeps the diff and disables only Save when switched to readonly midway", async () => {
    const { rerender } = render(page({ review: review() }))
    rerender(page({ review: review(), readOnly: true }))
    expect(await screen.findByTestId("diff")).toBeTruthy()
    expect(button("Save").getAttribute("aria-disabled")).toBe("true")
    expect(button("Back to editing").disabled).toBe(false)
  })

  it("shows other screens (merge, saved versions) one at a time in the same place as the review screen, and moves focus to the text on close", () => {
    const panel = <p>Merge screen</p>
    const { rerender } = render(page({ panel }))
    expect(screen.getByText("Merge screen")).toBeTruthy()
    expect(screen.queryByRole("textbox", { name: "Manifest" })).toBeNull()
    rerender(page({ panel, review: review() }))
    expect(screen.queryByText("Merge screen")).toBeNull()
    expect(editor.focus).not.toHaveBeenCalled()
    rerender(page({}))
    expect(editor.focus).toHaveBeenCalledTimes(1)
  })

  it("moves focus to the text on return", () => {
    const onCloseReview = vi.fn()
    const { rerender } = render(page({ review: review(), onCloseReview }))
    fireEvent.click(button("Back to editing"))
    expect(onCloseReview).toHaveBeenCalledTimes(1)
    expect(editor.focus).not.toHaveBeenCalled()
    rerender(page({ review: null }))
    expect(editor.focus).toHaveBeenCalledTimes(1)
  })
})

it("moves focus to the text when the button disappears after a reload keeping edits, without moving focus that is elsewhere", () => {
  const onReloadKeepingEdits = () => {}
  const { rerender } = render(
    <ManifestEditor {...props({ onReloadKeepingEdits })} />,
  )
  button("Reload and keep my edits").focus()
  rerender(
    <ManifestEditor {...props({ onReloadKeepingEdits, busy: "reading" })} />,
  )
  expect(document.activeElement).toBe(button("Reload and keep my edits"))
  rerender(<ManifestEditor {...props({})} />)
  expect(editor.focus).toHaveBeenCalledTimes(1)

  rerender(<ManifestEditor {...props({ onReloadKeepingEdits })} />)
  button("Revert").focus()
  rerender(<ManifestEditor {...props({})} />)
  expect(editor.focus).toHaveBeenCalledTimes(1)
})

it("reports that the latest version is being read, and that it was merged", () => {
  const { rerender } = render(
    <ManifestEditor {...props({ busy: "reading" })} />,
  )
  expect(screen.getAllByRole("status")[0].textContent).toBe(
    "Reading the latest version…",
  )
  rerender(<ManifestEditor {...props({ notice: "Merged." })} />)
  expect(screen.getAllByRole("status")[0].textContent).toBe("Merged.")
})

it("shows the source and destination of passed text above the text", () => {
  const { rerender } = render(<ManifestEditor {...props({})} />)
  expect(screen.queryByRole("region", { name: "About this manifest" })).toBe(
    null,
  )
  rerender(<ManifestEditor {...props({ notes: ["Fields removed: status"] })} />)
  expect(
    screen.getByRole("region", { name: "About this manifest" }).textContent,
  ).toBe("Fields removed: status")
})

describe("definitions and examples", () => {
  const examplesOf = (
    changes: Partial<NonNullable<ManifestEditorProps["examples"]>> = {},
  ) => ({
    disabled: null,
    onOpen: vi.fn(),
    view: null,
    place: vi.fn(() => ({
      range: { startLine: 1, startColumn: 1, endLine: 1, endColumn: 2 },
      text: "new",
    })),
    ...changes,
  })
  const view = (
    examples: Partial<
      NonNullable<
        NonNullable<
          NonNullable<ManifestEditorProps["examples"]>["view"]
        >["examples"]
      >
    >,
  ) => ({
    label: "spec.class",
    kind: "Ingress",
    error: "",
    onClose: vi.fn(),
    examples: {
      values: [
        {
          key: null,
          value: "traefik",
          count: 3,
          names: [
            { namespace: "shop", name: "web" },
            { namespace: null, name: "b" },
          ],
        },
      ],
      more: 0,
      withheld: 0,
      long: 0,
      read: 4,
      truncated: false,
      incomplete: null,
      namespace: null,
      ...examples,
    },
  })

  it("Examples under ⋯ passes the cursor position", async () => {
    const examples = examplesOf()
    const copy = {
      id: "copy",
      label: "Create a copy…",
      disabled: null,
      select: vi.fn(),
    }
    render(<ManifestEditor {...props({ examples, menu: [copy] })} />)
    fireEvent.click(screen.getByRole("button", { name: "More" }))
    const item = await screen.findByRole("menuitem", { name: "Examples…" })
    // Listed after the other items.
    expect(
      screen.getAllByRole("menuitem").map(({ textContent }) => textContent),
    ).toEqual(["Create a copy…", "Examples…"])
    fireEvent.click(item)
    await vi.waitFor(() => expect(examples.onOpen).toHaveBeenCalledWith(3, 7))
  })

  it("lists examples with counts and names of resources using them, and inserts into the text and closes when chosen", () => {
    const examples = examplesOf({ view: view({}) })
    const { rerender } = render(<ManifestEditor {...props({ examples })} />)
    expect(screen.getByRole("heading").textContent).toBe(
      "Examples of spec.class",
    )
    expect(document.activeElement).toBe(screen.getByRole("heading"))
    expect(
      screen.getByText("Read 4 Ingress resources in the cluster."),
    ).toBeDefined()
    expect(screen.getByRole("listitem").textContent).toContain(
      "Used by 3 resources: shop/web, b, and 1 more",
    )
    fireEvent.click(screen.getByRole("button", { name: "Use traefik" }))
    expect(editor.replace).toHaveBeenCalledWith(
      { startLine: 1, startColumn: 1, endLine: 1, endColumn: 2 },
      "new",
    )
    expect(examples.view?.onClose).toHaveBeenCalled()
    // On return, show where it was inserted.
    rerender(<ManifestEditor {...props({ examples: examplesOf() })} />)
    expect(editor.goTo).toHaveBeenCalledWith(3, 7)
  })

  it("states the range read and what is missing, and cannot be chosen while readonly", () => {
    const examples = examplesOf({
      view: view({
        namespace: "shop",
        truncated: true,
        withheld: 2,
        incomplete: "timed out",
        more: 1,
      }),
    })
    render(<ManifestEditor {...props({ examples, readOnly: true })} />)
    for (const text of [
      /in shop only, because listing the whole cluster is not allowed/,
      /more resources that were not read/,
      /could not be read: timed out/,
      /Not shown: 2 values that may be secret/,
      /Not shown: 1 less common value/,
    ])
      expect(screen.getByText(text)).toBeDefined()
    fireEvent.click(screen.getByRole("button", { name: "Use traefik" }))
    expect(editor.replace).not.toHaveBeenCalled()
  })

  it("shows below why it cannot be checked against the definition, and allows re-reading if it could not be read", () => {
    const onRetry = vi.fn()
    const { rerender } = render(
      <ManifestEditor {...props({ schemaNote: { text: "No definitions" } })} />,
    )
    expect(
      screen.getByText("No definitions").closest('[role="status"]'),
    ).not.toBeNull()
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull()
    rerender(
      <ManifestEditor
        {...props({ schemaNote: { text: "Failed", onRetry } })}
      />,
    )
    fireEvent.click(screen.getByRole("button", { name: "Try again" }))
    expect(onRetry).toHaveBeenCalled()
    // The pressed button disappears, so move to the text.
    expect(editor.focus).toHaveBeenCalled()
  })
})

it("shows that a manager may revert, on both the editor and the review screen without blocking the save, also for kinds without forecasts", () => {
  const reverts = [
    {
      id: "reverts:a",
      group: "reverts" as const,
      tone: "effect" as const,
      text: "Argo CD application shop may revert this change (self-heal is on)",
      details: ["Changed fields it set: data.a"],
    },
    {
      id: "reverts:checking",
      group: "reverts" as const,
      tone: "note" as const,
      text: "Checking what manages this resource…",
      details: [],
      reading: true as const,
    },
  ]
  const { rerender } = render(<ManifestEditor {...props({ reverts })} />)
  expect(
    screen.getByRole("list", { name: "What may undo this change" }).textContent,
  ).toBe(
    "Argo CD application shop may revert this change (self-heal is on)Changed fields it set: data.a",
  )
  expect(button("Save").disabled).toBe(false)
  rerender(
    <ManifestEditor
      {...props({
        reverts,
        review: {
          checked: true,
          warnings: [],
          reason: null,
          content: {
            before: "a",
            after: "b",
            notes: [],
            serverChanges: [],
            changes: [{ label: "data.a" }],
          },
        } as unknown as ManifestEditorProps["review"],
      })}
    />,
  )
  const effects = screen.getByRole("list", { name: "Effects of saving" })
  expect(effects.textContent).toContain("may revert this change")
  // Also show on the review screen that checking is not finished.
  expect(effects.textContent).toContain("Checking what manages this resource…")
})
