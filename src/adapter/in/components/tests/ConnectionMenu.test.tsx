import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react"
import { type ComponentProps, useState } from "react"
import { afterEach, expect, it, vi } from "vitest"
import { ConnectionMenu } from "@/adapter/in/components/ConnectionMenu"

afterEach(cleanup)

const IDENTITY = { note: "", error: "", loading: false, onRetry: () => {} }

type Props = ComponentProps<typeof ConnectionMenu>
const props = (extra: Partial<Props> = {}): Props => ({
  title: "dev",
  connectionId: "c1",
  entries: [],
  details: [],
  identity: IDENTITY,
  open: false,
  onOpenChange: () => {},
  onCopy: async () => {},
  ...extra,
})

// Parent that holds whether it is open (in place of App).
function Menu(extra: Partial<Props>) {
  const [open, setOpen] = useState(false)
  return (
    <ConnectionMenu {...props({ ...extra, open, onOpenChange: setOpen })} />
  )
}

const DETAILS = [
  { label: "Server", value: "https://10.0.0.5:6443" },
  { label: "Version", value: "v1.33.4" },
]

const openMenu = async () => {
  fireEvent.click(screen.getByRole("button", { name: "dev" }))
  return screen.findByRole("menu")
}

it("actions are listed after Connection Details", async () => {
  const select = vi.fn()
  render(<Menu entries={[{ id: "access", label: "My Access", select }]} />)
  const menu = await openMenu()
  const items = within(menu).getAllByRole("menuitem")
  expect(items.map((item) => item.textContent)).toEqual([
    "Connection Details…",
    "My Access",
  ])
  fireEvent.click(items[1])
  await waitFor(() => expect(select).toHaveBeenCalledOnce())
})

it("Connection Details opens from the first item and can be copied per row. Closing returns to the connection name", async () => {
  const onCopy = vi.fn<(text: string) => Promise<void>>(async () => {})
  render(
    <Menu
      entries={[{ id: "access", label: "My Access", select: () => {} }]}
      details={DETAILS}
      onCopy={onCopy}
    />,
  )
  const menu = await openMenu()
  const [first] = within(menu).getAllByRole("menuitem")
  expect(first.textContent).toBe("Connection Details…")
  fireEvent.click(first)

  const popup = await screen.findByRole("dialog", {
    name: "Connection Details",
  })
  expect(within(popup).getByText("https://10.0.0.5:6443")).toBeTruthy()
  fireEvent.click(within(popup).getByRole("button", { name: "Copy Version" }))
  await waitFor(() =>
    expect(within(popup).getByRole("status").textContent).toBe(
      "Copied Version",
    ),
  )
  expect(onCopy).toHaveBeenCalledExactlyOnceWith("v1.33.4")

  onCopy.mockRejectedValueOnce(new Error("no display"))
  fireEvent.click(within(popup).getByRole("button", { name: "Copy Server" }))
  await waitFor(() =>
    expect(within(popup).getByRole("status").textContent).toBe(
      "Could not copy to the clipboard: no display",
    ),
  )

  fireEvent.keyDown(popup, { key: "Escape" })
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
  await waitFor(() =>
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "dev" }),
    ),
  )
})

it("shows that the identity is being read, why it cannot be read, or that it is unsupported, and keeps the known rows", async () => {
  const onRetry = vi.fn()
  const { rerender } = render(
    <ConnectionMenu
      {...props({
        open: true,
        details: DETAILS,
        identity: { ...IDENTITY, loading: true },
      })}
    />,
  )
  const popup = await screen.findByRole("dialog", {
    name: "Connection Details",
  })
  expect(within(popup).getByText("Reading your identity…")).toBeTruthy()
  expect(within(popup).getByText("v1.33.4")).toBeTruthy()
  rerender(
    <ConnectionMenu
      {...props({
        open: true,
        identity: { ...IDENTITY, error: "forbidden", onRetry },
      })}
    />,
  )
  expect(within(popup).getByRole("alert").textContent).toBe(
    "Could not read your identity: Forbidden",
  )
  fireEvent.click(within(popup).getByRole("button", { name: "Try again" }))
  expect(onRetry).toHaveBeenCalledOnce()
})

it("opens Connection Details even without rows if there is something to place after them", async () => {
  render(<Menu extra={<p>Mark</p>} />)
  const menu = await openMenu()
  fireEvent.click(within(menu).getByRole("menuitem"))
  const details = await screen.findByRole("dialog", {
    name: "Connection Details",
  })
  expect(within(details).getByText("Mark")).toBeTruthy()
})
