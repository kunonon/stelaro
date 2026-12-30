import { cleanup, fireEvent, render, screen } from "@testing-library/react"
import { afterEach, expect, it, vi } from "vitest"
import { ChangeQueueLine } from "@/adapter/in/components/ChangeQueueLine"
import type { ChangeQueue, QueueItem } from "@/adapter/in/hooks/useChangeQueue"
import { POD_KIND } from "@/domain/resource"

afterEach(cleanup)

const item = (name: string, state: QueueItem["state"]): QueueItem => ({
  target: { kind: POD_KIND, namespace: "shop", name, uid: `uid-${name}` },
  state,
  line:
    state === "failed"
      ? { tone: "failed", text: "The cluster rejected the change" }
      : null,
})

const queueOf = (items: QueueItem[], label = ""): ChangeQueue => {
  const waiting = items.filter(({ state }) => state === "waiting").length
  const sending = items.filter(({ state }) => state === "sending").length
  return {
    items,
    label,
    waiting,
    remaining: waiting + sending,
    busy: null,
    start: () => false,
    stop: vi.fn(),
    clear: vi.fn(),
    id: undefined,
    leaves: "",
  }
}

it("renders nothing before starting, shows the count, failure reasons and Stop midway, and Dismiss when finished", () => {
  const { rerender, container } = render(
    <ChangeQueueLine queue={queueOf([])} />,
  )
  expect(container.childElementCount).toBe(0)

  const running = queueOf([
    item("a", "done"),
    item("b", "failed"),
    item("c", "sending"),
    item("d", "waiting"),
  ])
  rerender(<ChangeQueueLine queue={running} />)
  screen.getByText("1 of 4 changes done, 1 failed")
  screen.getByText("Pod b in shop: The cluster rejected the change")
  fireEvent.click(screen.getByRole("button", { name: "Stop" }))
  expect(running.stop).toHaveBeenCalledTimes(1)

  const stopped = queueOf([item("a", "done"), item("d", "notSent")])
  rerender(<ChangeQueueLine queue={stopped} />)
  screen.getByText("1 of 2 changes done, 1 not sent")
  // Separate by name which were done and which were not sent.
  const listed = (name: string) =>
    [...screen.getByRole("list", { name }).children].map(
      ({ textContent }) => textContent,
    )
  expect(listed("Done")).toEqual(["Pod a in shop"])
  expect(listed("Not sent")).toEqual(["Pod d in shop"])
  fireEvent.click(screen.getByRole("button", { name: "Dismiss" }))
  expect(stopped.clear).toHaveBeenCalledTimes(1)
})

it("moves focus to the tab content when Dismiss is pressed", () => {
  render(
    <div role="tabpanel" tabIndex={-1}>
      <ChangeQueueLine queue={queueOf([item("a", "done")])} />
    </div>,
  )
  const dismiss = screen.getByRole("button", { name: "Dismiss" })
  dismiss.focus()
  fireEvent.click(dismiss)
  expect(document.activeElement).toBe(screen.getByRole("tabpanel"))
})

it("shows what is being done and the number already gone before deletion, separately from failures", () => {
  render(
    <ChangeQueueLine
      queue={queueOf(
        [item("a", "done"), item("b", "gone"), item("c", "failed")],
        "Delete 3 Pods",
      )}
    />,
  )
  screen.getByText("Delete 3 Pods: 1 of 3 done, 1 already gone, 1 failed")
})

it("lists targets being waited on with the reason, and shows the initiator's line instead of the count if there is one", () => {
  const waiting: QueueItem = {
    ...item("a", "waiting"),
    line: { tone: "note", text: "PodDisruptionBudget web allows 0" },
  }
  const queue = queueOf([item("n", "done"), waiting, item("b", "waiting")])
  const { rerender } = render(
    <ChangeQueueLine
      queue={queue}
      task={{ tone: "progress", text: "Draining n1: 2 of 2 pods left" }}
    />,
  )
  // It is announced from one place, which does not include the reason lines.
  expect(screen.getByRole("status").textContent).toBe(
    "Draining n1: 2 of 2 pods left",
  )
  expect(screen.queryByText(/changes done/)).toBeNull()
  expect(screen.getByRole("list", { name: "Waiting" }).textContent).toBe(
    "Pod a in shop: PodDisruptionBudget web allows 0",
  )
  screen.getByRole("button", { name: "Stop" })

  // Even when the initiator has its own line, failures show in the count and heading.
  rerender(
    <ChangeQueueLine
      queue={queueOf([waiting, item("c", "failed")])}
      task={{ tone: "progress", text: "Draining n1: 2 of 2 pods left" }}
    />,
  )
  expect(screen.getByRole("status").textContent).toBe(
    "Draining n1: 2 of 2 pods left. 1 failed",
  )
  screen.getByText("Waiting")
  screen.getByText("Failed")
  // Do not repeat it on a line that already reports the failure.
  const task = { tone: "failed" as const, text: "The drain of n1 stopped." }
  rerender(
    <ChangeQueueLine queue={queueOf([item("c", "failed")])} task={task} />,
  )
  expect(screen.getByRole("status").textContent).toBe(task.text)
  expect(screen.getByRole("list", { name: "Failed" }).textContent).toContain(
    "Pod c in shop",
  )

  // After everything is sent, it stays in progress while the initiator is watching.
  const onDismiss = vi.fn()
  const sent = queueOf([item("n", "done"), item("a", "done")])
  rerender(
    <ChangeQueueLine
      queue={sent}
      task={{
        tone: "note",
        text: "Stopped checking",
        onCheckAgain: vi.fn(),
        onDismiss,
      }}
    />,
  )
  screen.getByRole("button", { name: "Check again" })
  fireEvent.click(screen.getByRole("button", { name: "Dismiss" }))
  expect(onDismiss).toHaveBeenCalledTimes(1)
  expect(sent.clear).toHaveBeenCalledTimes(1)
})

it("shows one progress line each for targets being watched and already watched, and Stop can be pressed even for the last one", () => {
  const followed = (
    name: string,
    state: QueueItem["state"],
    text: string,
  ): QueueItem => ({
    ...item(name, state),
    followed: true,
    line: { tone: "progress", text },
  })
  const queue = queueOf([
    followed("a", "done", "Restarted. 2 of 2 ready"),
    followed("b", "following", "Restarting: 1 of 2 updated"),
  ])
  render(<ChangeQueueLine queue={{ ...queue, remaining: 1 }} />)
  screen.getByText("1 of 2 changes done")
  screen.getByText("Pod a in shop: Restarted. 2 of 2 ready")
  screen.getByText("Pod b in shop: Restarting: 1 of 2 updated")
  fireEvent.click(screen.getByRole("button", { name: "Stop" }))
  expect(queue.stop).toHaveBeenCalledTimes(1)
})

it("does not count an item whose watch was stopped as done, and lists the in-progress and failed lines first", () => {
  const followed = (name: string, state: QueueItem["state"]): QueueItem => ({
    ...item(name, state),
    followed: true,
    line: { tone: "note", text: state },
  })
  const { container, rerender } = render(
    <ChangeQueueLine
      queue={queueOf([followed("a", "done"), followed("b", "unchecked")])}
    />,
  )
  screen.getByText("1 of 2 changes done, 1 sent but not checked to the end")
  expect(container.querySelector('[data-tone="ok"]')).toBeNull()
  rerender(
    <ChangeQueueLine
      queue={queueOf([
        followed("a", "done"),
        followed("b", "failed"),
        followed("c", "following"),
      ])}
    />,
  )
  expect(
    screen.getAllByRole("listitem").map(({ textContent }) => textContent),
  ).toEqual([
    "Pod c in shop: following",
    "Pod b in shop: failed",
    "Pod a in shop: done",
  ])
})
