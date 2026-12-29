// Used in App tests in place of components that do not run in jsdom. Loaded from each test file's
// vi.mock.
import { useEffect, useRef } from "react"
import type {
  OpenRenderer,
  TerminalPlace,
  TerminalScreen,
} from "@/adapter/in/ui/terminal-screen"

// In place of the terminal (xterm.js), something that only shows written output and passes typed
// characters and size changes.
// That data-captures-escape is set is checked by the real Terminal's test
// (ui/tests/terminal.test.tsx).
export function Terminal(props: { screen: TerminalScreen } & TerminalPlace) {
  const host = useRef<HTMLDivElement>(null)
  const place = useRef<TerminalPlace>(props)
  place.current = props
  const { screen } = props
  useEffect(() => {
    if (host.current)
      return screen.mount(host.current, () => place.current, openFakeTerminal)
  }, [screen])
  return <div ref={host} data-captures-escape="" />
}

const openFakeTerminal: OpenRenderer = (element, { onData, onResize }) => {
  const section = document.createElement("section")
  section.setAttribute("aria-label", "Terminal output")
  const output = document.createElement("pre")
  section.append(output)
  const input = document.createElement("input")
  input.setAttribute("aria-label", "Terminal input")
  input.addEventListener("change", () => onData(input.value))
  const resize = document.createElement("button")
  resize.textContent = "Resize terminal"
  resize.addEventListener("click", () => onResize(120, 40))
  element.append(section, input, resize)
  return {
    write: (data) => {
      output.textContent +=
        typeof data === "string" ? data : new TextDecoder().decode(data)
    },
    reset: () => {
      output.textContent = ""
    },
    focus: () => {},
    size: () => ({ cols: 100, rows: 30 }),
    setColorScheme: () => {},
    dispose: () => {},
  }
}

// In place of the Monaco diff, something that only puts the two bodies side by side. It is default
// because React.lazy loads it.
export default function DiffViewer(props: {
  original: string
  modified: string
}) {
  return (
    <section aria-label="Diff">
      <pre>{props.original}</pre>
      <pre>{props.modified}</pre>
    </section>
  )
}

// In place of Monaco, an input holding only the body and the number of squiggles
export function CodeEditor(props: {
  value: string
  readOnly?: boolean
  markers?: readonly unknown[]
  onChange?: (value: string) => void
}) {
  return (
    <textarea
      aria-label="Manifest"
      value={props.value}
      readOnly={props.readOnly}
      data-markers={props.markers?.length ?? 0}
      onChange={(event) => props.onChange?.(event.currentTarget.value)}
    />
  )
}
