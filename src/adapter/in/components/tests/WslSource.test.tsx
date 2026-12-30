import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
} from "@testing-library/react"
import { afterEach, expect, it, vi } from "vitest"
import { WslSource } from "@/adapter/in/components/WslSource"
import { useWslDistributions } from "@/adapter/in/hooks/useWslDistributions"

afterEach(cleanup)

const again = () => screen.getByRole("button", { name: "Read Again" })
const isBlocked = (element: HTMLElement) =>
  element.getAttribute("aria-disabled") === "true" ||
  (element as HTMLButtonElement).disabled

it("shows what it is waiting for and disables reload while reading the list and the kubeconfig", () => {
  const retry = vi.fn()
  const onChoose = vi.fn()
  const wsl = { available: true, distributions: null, error: "", retry }
  const view = (props: Partial<Parameters<typeof WslSource>[0]>) => (
    <WslSource
      wsl={wsl}
      chosen=""
      reading={false}
      onChoose={onChoose}
      {...props}
    />
  )
  const { rerender } = render(view({}))
  expect(screen.getByRole("status").textContent).toBe(
    "Listing the distributions…",
  )
  fireEvent.click(again())

  const listed = { ...wsl, distributions: ["Ubuntu", "Debian"] }
  rerender(view({ wsl: listed, chosen: "Ubuntu", reading: true }))
  expect(screen.getByRole("status").textContent).toBe(
    "Reading the kubeconfig in Ubuntu…",
  )
  expect(isBlocked(again())).toBe(true)
  fireEvent.click(again())
  expect(retry).not.toHaveBeenCalled()
  expect(onChoose).not.toHaveBeenCalled()
  // Can switch to another source even while reading takes a long time
  const select = screen.getByRole("combobox") as HTMLSelectElement
  expect(select.disabled).toBe(false)
  fireEvent.change(select, { target: { value: "Debian" } })
  expect(onChoose).toHaveBeenCalledWith("Debian")
})

it("shows the reason when the list cannot be read and retries with the same button", async () => {
  const answers = [
    () => Promise.reject(new Error("wsl.exe failed")),
    () => Promise.resolve(["Ubuntu"]),
  ]
  const desktop = {
    canReadWsl: async () => true,
    listWslDistributions: () => (answers.shift() ?? answers[0])(),
  }
  const { result } = renderHook(() => useWslDistributions(desktop, true))
  await act(async () => {})
  render(
    <WslSource
      wsl={result.current}
      chosen=""
      reading={false}
      onChoose={() => {}}
    />,
  )
  expect(screen.getByRole("alert").textContent).toContain("wsl.exe failed")
  fireEvent.click(again())
  await act(async () => {})
  expect(result.current.distributions).toEqual(["Ubuntu"])
  expect(result.current.error).toBe("")
})

it("does not read the list until WSL is selected", async () => {
  const list = vi.fn(async () => [])
  renderHook(() =>
    useWslDistributions(
      { canReadWsl: async () => true, listWslDistributions: list },
      false,
    ),
  )
  await act(async () => {})
  expect(list).not.toHaveBeenCalled()
})
