import { act, render } from "@testing-library/react"
import { useState } from "react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const created = vi.hoisted(() => ({
  options: [] as {
    cursorBlink: boolean
    minimumContrastRatio: number
    linkHandler?: { activate: (event: unknown, text: string) => void }
  }[],
  opened: [] as HTMLElement[],
  // The created xterm, the functions passed to onData, onResize, onBell and
  // attachCustomKeyEventHandler, the number of dispose calls,
  // the selected text, the number of times the selection was cleared, and the pasted text.
  instances: [] as {
    options: { theme?: { background: string } }
    data: (text: string) => void
    resize: (size: { cols: number; rows: number }) => void
    bell: () => void
    key: (event: KeyboardEvent) => boolean
    disposed: number
    selection: string
    cleared: number
    pasted: string[]
  }[],
  fits: 0,
}))

vi.mock("@xterm/addon-fit", () => ({
  FitAddon: class {
    fit() {
      created.fits += 1
    }
  },
}))
vi.mock("@xterm/xterm", () => ({
  Terminal: class {
    cols = 80
    rows = 24
    options: { theme?: { background: string } } = {}
    instance = {
      options: this.options,
      data: (_text: string) => {},
      resize: (_size: { cols: number; rows: number }) => {},
      bell: () => {},
      key: (_event: KeyboardEvent) => true,
      disposed: 0,
      selection: "",
      cleared: 0,
      pasted: [] as string[],
    }
    constructor(options: {
      cursorBlink: boolean
      minimumContrastRatio: number
      theme: { background: string }
    }) {
      created.options.push(options)
      this.options.theme = options.theme
      created.instances.push(this.instance)
    }
    loadAddon() {}
    open(host: HTMLElement) {
      created.opened.push(host)
    }
    onData(callback: (text: string) => void) {
      this.instance.data = callback
      return { dispose() {} }
    }
    onResize(callback: (size: { cols: number; rows: number }) => void) {
      this.instance.resize = callback
      return { dispose() {} }
    }
    onBell(callback: () => void) {
      this.instance.bell = callback
      return { dispose() {} }
    }
    attachCustomKeyEventHandler(handler: (event: KeyboardEvent) => boolean) {
      this.instance.key = handler
    }
    hasSelection() {
      return this.instance.selection !== ""
    }
    getSelection() {
      return this.instance.selection
    }
    clearSelection() {
      this.instance.selection = ""
      this.instance.cleared += 1
    }
    paste(text: string) {
      this.instance.pasted.push(text)
    }
    dispose() {
      this.instance.disposed += 1
    }
  },
}))
vi.mock("@xterm/xterm/css/xterm.css", () => ({}))

import { Terminal, terminalKeyAction } from "@/adapter/in/ui/terminal"
import {
  createTerminalScreen,
  type TerminalPlace,
} from "@/adapter/in/ui/terminal-screen"

// Creates one screen and places it on behalf of the terminal's owner.
function Owned(
  props: TerminalPlace & {
    colorScheme: "dark" | "light"
    onData?: (text: string) => void
    onResize?: (cols: number, rows: number) => void
  },
) {
  const { onData = () => {}, onResize = () => {}, ...place } = props
  const [screen] = useState(() => createTerminalScreen({ onData, onResize }))
  return <Terminal screen={screen} {...place} />
}

const stubReducedMotion = (reduce: boolean) =>
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: reduce && query === "(prefers-reduced-motion: reduce)",
  }))

beforeEach(() => {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  )
})

afterEach(() => {
  created.options.length = 0
  created.opened.length = 0
  created.instances.length = 0
  created.fits = 0
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe("Terminal", () => {
  it("opens xterm in an inner element without padding (FitAddon does not subtract the parent's padding)", () => {
    const { container } = render(<Owned colorScheme="light" />)
    const outer = container.firstElementChild as HTMLElement
    const host = created.opened[0]
    const frame = host.parentElement as HTMLElement
    expect(frame.parentElement).toBe(outer)
    expect(outer.className).toContain("px-2")
    for (const inner of [host, frame])
      expect(inner.className).not.toMatch(/\bp[xytblr]?-/)
  })

  it("does not blink the cursor when reduced motion is set", () => {
    stubReducedMotion(true)
    render(<Owned colorScheme="dark" />)
    expect(created.options[0].cursorBlink).toBe(false)
  })

  it("blinks the cursor when reduced motion is not set", () => {
    stubReducedMotion(false)
    render(<Owned colorScheme="dark" />)
    expect(created.options[0].cursorBlink).toBe(true)
  })

  it("sets a minimum contrast ratio to correct hard-to-read colors", () => {
    render(<Owned colorScheme="light" />)
    expect(created.options[0].minimumContrastRatio).toBe(4.5)
  })

  it("puts data-captures-escape on the outer element", () => {
    const { container } = render(<Owned colorScheme="dark" />)
    const outer = container.firstElementChild as HTMLElement
    expect(outer.hasAttribute("data-captures-escape")).toBe(true)
  })

  it("passes xterm input and size changes to the terminal's owner", () => {
    const onData = vi.fn()
    const onResize = vi.fn()
    render(<Owned colorScheme="dark" onData={onData} onResize={onResize} />)
    act(() => created.instances[0].data("ls"))
    act(() => created.instances[0].resize({ cols: 120, rows: 40 }))
    expect(onData).toHaveBeenCalledWith("ls")
    expect(onResize).toHaveBeenCalledWith(120, 40)
  })

  it("moving elsewhere keeps xterm; operations and colors switch to the new place. The owner discards it", () => {
    const onBell = vi.fn()
    const screen = createTerminalScreen({
      onData: () => {},
      onResize: () => {},
      onBell,
    })
    const places = [vi.fn(), vi.fn()].map((leave) => ({
      onLeave: leave,
      onLink: vi.fn(),
      onCopy: vi.fn(),
    }))
    const at = (index: number) => (
      <Terminal
        key={index}
        screen={screen}
        colorScheme={index === 0 ? "dark" : "light"}
        onLeave={places[index].onLeave}
        onLink={places[index].onLink}
        clipboard={{
          keys: "linux",
          onCopy: places[index].onCopy,
          onPaste: async () => `from ${index}`,
        }}
      />
    )
    const { rerender, unmount, container } = render(at(0))
    rerender(at(1))
    expect(created.instances).toHaveLength(1)
    const terminal = created.instances[0]
    expect(container.contains(created.opened[0])).toBe(true)
    expect(terminal.options.theme?.background).toBe("#ffffff")
    terminal.bell()
    expect(onBell).toHaveBeenCalledTimes(1)
    terminal.selection = "selected"
    terminal.key(keyEvent("keydown", "X", { shiftKey: true }))
    terminal.key(keyEvent("keydown", "C", { shiftKey: true }))
    created.options[0].linkHandler?.activate({}, "https://example.com")
    for (const act of ["onLeave", "onLink", "onCopy"] as const) {
      expect(places[0][act]).not.toHaveBeenCalled()
      expect(places[1][act]).toHaveBeenCalledTimes(1)
    }
    // While detached, no place's operation is called.
    unmount()
    expect(terminal.disposed).toBe(0)
    terminal.key(keyEvent("keydown", "X", { shiftKey: true }))
    expect(places[1].onLeave).toHaveBeenCalledTimes(1)
    screen.dispose()
    expect(terminal.disposed).toBe(1)
  })

  it("changes the color scheme without recreating xterm when colorScheme changes", () => {
    const { rerender } = render(<Owned colorScheme="dark" />)
    const terminal = created.instances[0]
    expect(terminal.options.theme?.background).toBe("#0a0a0a")
    rerender(<Owned colorScheme="light" />)
    expect(created.instances).toHaveLength(1)
    expect(terminal.options.theme?.background).toBe("#ffffff")
  })

  it("does not fit columns while the frame size is 0", () => {
    // jsdom's clientWidth and clientHeight are 0.
    render(<Owned colorScheme="dark" />)
    expect(created.fits).toBe(0)

    const size = { value: 100 }
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockImplementation(
      () => size.value,
    )
    vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockImplementation(
      () => size.value,
    )
    render(<Owned colorScheme="dark" />)
    expect(created.fits).toBe(1)
  })

  it("Ctrl+Shift+X calls onLeave and is not sent to the shell. Ctrl+X is sent to the shell", () => {
    const onLeave = vi.fn()
    render(<Owned colorScheme="dark" onLeave={onLeave} />)
    const terminal = created.instances[0]

    const leave = keyEvent("keydown", "X", { shiftKey: true })
    expect(terminal.key(leave)).toBe(false)
    expect(leave.defaultPrevented).toBe(true)
    // Nor is keyup sent. The operation happens once, on keydown.
    expect(terminal.key(keyEvent("keyup", "X", { shiftKey: true }))).toBe(false)
    expect(onLeave).toHaveBeenCalledTimes(1)
    expect(terminal.key(keyEvent("keydown", "x"))).toBe(true)
  })

  it("Shift+Cmd+PageDown is not passed to xterm and the default is not stopped (reaches the app menu)", () => {
    render(<Owned colorScheme="dark" />)
    const terminal = created.instances[0]

    const menu = new KeyboardEvent("keydown", {
      key: "PageDown",
      code: "PageDown",
      metaKey: true,
      shiftKey: true,
      cancelable: true,
    })
    expect(terminal.key(menu)).toBe(false)
    expect(menu.defaultPrevented).toBe(false)
  })

  it("with linux keys, Ctrl+Shift+C copies, Ctrl+Shift+V pastes, and Ctrl+C and Ctrl+V go to the shell", async () => {
    const onCopy = vi.fn()
    render(
      <Owned
        colorScheme="dark"
        clipboard={{ keys: "linux", onCopy, onPaste: async () => "pasted" }}
      />,
    )
    const terminal = created.instances[0]
    terminal.selection = "selected"

    expect(terminal.key(keyEvent("keydown", "C", { shiftKey: true }))).toBe(
      false,
    )
    expect(onCopy).toHaveBeenCalledWith("selected")
    // Copy on linux keeps the selection.
    expect(terminal.selection).toBe("selected")
    const paste = keyEvent("keydown", "V", { shiftKey: true })
    expect(terminal.key(paste)).toBe(false)
    // Do not stack it on the webview's default paste.
    expect(paste.defaultPrevented).toBe(true)
    await vi.waitFor(() => expect(terminal.pasted).toEqual(["pasted"]))
    expect(terminal.key(keyEvent("keydown", "c"))).toBe(true)
    expect(terminal.key(keyEvent("keydown", "v"))).toBe(true)
  })

  it("with windows keys, Ctrl+C with a selection copies and clears it, else goes to the shell. Ctrl+V pastes", async () => {
    const onCopy = vi.fn()
    render(
      <Owned
        colorScheme="dark"
        clipboard={{ keys: "windows", onCopy, onPaste: async () => "pasted" }}
      />,
    )
    const terminal = created.instances[0]
    terminal.selection = "selected"

    expect(terminal.key(keyEvent("keydown", "c"))).toBe(false)
    expect(onCopy).toHaveBeenCalledWith("selected")
    expect(terminal.cleared).toBe(1)
    // With no selection, send it to the shell as the Ctrl+C that stops a command.
    expect(terminal.key(keyEvent("keydown", "c"))).toBe(true)
    expect(onCopy).toHaveBeenCalledTimes(1)
    expect(terminal.key(keyEvent("keydown", "v"))).toBe(false)
    await vi.waitFor(() => expect(terminal.pasted).toEqual(["pasted"]))
  })

  it("does not put an unreadable paste into the terminal", async () => {
    const onPaste = vi.fn(async () => null)
    render(
      <Owned
        colorScheme="dark"
        clipboard={{ keys: "linux", onCopy: () => {}, onPaste }}
      />,
    )
    const terminal = created.instances[0]

    terminal.key(keyEvent("keydown", "V", { shiftKey: true }))
    await vi.waitFor(() => expect(onPaste).toHaveBeenCalled())
    expect(terminal.pasted).toEqual([])
  })

  it("without clipboard (macOS), does not receive copy and paste keys", () => {
    render(<Owned colorScheme="dark" />)
    const terminal = created.instances[0]
    terminal.selection = "selected"

    expect(terminal.key(keyEvent("keydown", "C", { shiftKey: true }))).toBe(
      true,
    )
    expect(terminal.key(keyEvent("keydown", "V", { shiftKey: true }))).toBe(
      true,
    )
  })

  it("pressing a link passes the URL to the latest onLink", () => {
    const onLink = vi.fn()
    render(<Owned colorScheme="dark" onLink={onLink} />)

    created.options[0].linkHandler?.activate({}, "https://example.com")
    expect(onLink).toHaveBeenCalledWith("https://example.com")
  })
})

describe("terminalKeyAction", () => {
  const stroke = (key: string, code: string, modifiers: object = {}) => ({
    key,
    code,
    ctrlKey: true,
    shiftKey: false,
    altKey: false,
    metaKey: false,
    ...modifiers,
  })

  it("does not receive when Alt or Meta is held", () => {
    expect(
      terminalKeyAction(
        stroke("X", "KeyX", { shiftKey: true, altKey: true }),
        "linux",
        false,
      ),
    ).toBeNull()
    expect(
      terminalKeyAction(
        stroke("c", "KeyC", { metaKey: true }),
        "windows",
        true,
      ),
    ).toBeNull()
  })

  it("treats PageUp and PageDown with only Cmd and Shift as menu keys. Other combinations are unchanged", () => {
    const page = (key: string, modifiers: object) =>
      terminalKeyAction(
        stroke(key, key, { ctrlKey: false, ...modifiers }),
        "linux",
        false,
      )
    for (const key of ["PageUp", "PageDown"]) {
      expect(page(key, { metaKey: true, shiftKey: true })).toBe("menu")
      // Plain Shift+PageUp remains the terminal's history scroll.
      expect(page(key, { shiftKey: true })).toBeNull()
      expect(page(key, { metaKey: true })).toBeNull()
      expect(page(key, { ctrlKey: true, shiftKey: true })).toBeNull()
      expect(
        page(key, { metaKey: true, shiftKey: true, altKey: true }),
      ).toBeNull()
    }
  })

  it("looks at the key position on non-Latin layouts", () => {
    expect(
      terminalKeyAction(stroke("Ч", "KeyX", { shiftKey: true }), null, false),
    ).toBe("leave")
  })
})

// The key event xterm passes to attachCustomKeyEventHandler (Ctrl is held).
function keyEvent(
  type: string,
  key: string,
  modifiers: { shiftKey?: boolean } = {},
) {
  return new KeyboardEvent(type, {
    key,
    code: `Key${key.toUpperCase()}`,
    ctrlKey: true,
    cancelable: true,
    ...modifiers,
  })
}
