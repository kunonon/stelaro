import { cleanup, fireEvent, render, screen } from "@testing-library/react"
import { afterEach, expect, it } from "vitest"
import { TransfersButton } from "@/adapter/in/components/TransferList"
import {
  IDLE_TRANSFER,
  type TransferState,
} from "@/adapter/in/hooks/transfer-run"
import type { TransferItem } from "@/adapter/in/hooks/transfer-store"

afterEach(cleanup)

const item = (id: number, state: Partial<TransferState>): TransferItem => ({
  id,
  connection: { id: "c1", name: "dev" },
  background: true,
  target: { namespace: "shop", pod: `web-${id}`, container: "app" },
  path: "/data/a\nb",
  state: { ...IDLE_TRANSFER, direction: "upload", total: 10, ...state },
})
const list = (...transfers: TransferItem[]) => (
  <TransfersButton
    transfers={transfers}
    onCancel={() => {}}
    onReveal={() => {}}
    onDismiss={() => {}}
    onGone={() => {}}
  />
)
const label = () => screen.getByRole("button").textContent

it("the status bar button shows a count per outcome and does not call failures finished", () => {
  const { rerender } = render(list(item(1, { status: "running" })))
  expect(label()).toBe("1 file transfer running")
  rerender(list(item(1, { status: "failed", error: "no space" })))
  expect(label()).toBe("1 file transfer failed")
  rerender(
    list(
      item(1, { status: "failed", error: "no space" }),
      item(2, { status: "running" }),
      item(3, { status: "done" }),
      item(4, { status: "cancelled" }),
    ),
  )
  expect(label()).toBe(
    "File transfers: 1 running, 1 failed, 1 cancelled, 1 finished",
  )
})

it("announces completion in a live region even while the list is closed, and keeps the region when there are no transfers", () => {
  const { rerender } = render(list())
  const status = screen.getByRole("status")
  expect(status.textContent).toBe("")
  rerender(list(item(1, { status: "running" })))
  expect(status.textContent).toBe("")
  rerender(list(item(1, { status: "failed", error: "no space" })))
  expect(status.textContent).toContain(
    "Upload to /data/a\\nb (web-1): Upload failed: no space",
  )
  // Opening the list does not announce it a second time
  fireEvent.click(screen.getByRole("button"))
  expect(screen.queryByRole("alert")).toBeNull()
  expect(screen.getAllByRole("status")).toEqual([status])
  rerender(list())
  expect(status.textContent).toBe("")
})
