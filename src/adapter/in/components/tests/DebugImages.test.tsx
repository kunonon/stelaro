import { cleanup, fireEvent, render, screen } from "@testing-library/react"
import { useState } from "react"
import { afterEach, expect, it } from "vitest"
import { DebugImages } from "@/adapter/in/components/settings/DebugImages"

afterEach(cleanup)

function Held({ initial }: { initial: string[] }) {
  const [images, setImages] = useState(initial)
  return <DebugImages images={images} onChange={setImages} />
}

const listed = () =>
  screen.queryAllByRole("listitem").map((item) => item.textContent)
const input = () => screen.getByRole<HTMLInputElement>("textbox")

it("registers an image, changes the default, and removes it. Focus stays in the field even when the pressed button is removed", () => {
  render(<Held initial={["busybox"]} />)
  fireEvent.change(input(), { target: { value: " nicolaka/netshoot " } })
  fireEvent.click(screen.getByRole("button", { name: "Add" }))
  expect(listed()).toEqual([
    "busyboxDefaultRemove",
    "nicolaka/netshootMake defaultRemove",
  ])
  expect(input().value).toBe("")
  fireEvent.click(
    screen.getByRole("button", { name: "Make nicolaka/netshoot the default" }),
  )
  expect(listed()[0]).toBe("nicolaka/netshootDefaultRemove")
  expect(document.activeElement).toBe(input())
  fireEvent.click(screen.getByRole("button", { name: "Remove busybox" }))
  expect(listed()).toHaveLength(1)
  expect(document.activeElement).toBe(input())
})

it("does not register an empty name or an existing name, and shows the reason", () => {
  render(<Held initial={["busybox"]} />)
  fireEvent.click(screen.getByRole("button", { name: "Add" }))
  expect(screen.getByRole("alert").textContent).toBe("Enter an image name.")
  fireEvent.change(input(), { target: { value: "busybox" } })
  fireEvent.click(screen.getByRole("button", { name: "Add" }))
  expect(screen.getByRole("alert").textContent).toBe(
    "busybox is already in the list.",
  )
  expect(listed()).toHaveLength(1)
})
