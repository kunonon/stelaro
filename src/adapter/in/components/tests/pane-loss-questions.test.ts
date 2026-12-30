import { expect, it } from "vitest"
import {
  closeConfirmation,
  closeTabConfirmation,
  endingSoonText,
  hasLoss,
  NO_LOSS,
  podLossState,
  quitConfirmation,
  readOnlyConfirmation,
  relayLossState,
  sameLoss,
} from "@/adapter/in/components/pane-loss"
import type { TemporaryPurpose } from "@/domain/temporary-pod"

const QUEUED = { ...NO_LOSS, queued: 3 }
const COPY = { purpose: "debug-copy" as const, uid: "" }

it("puts the remaining count of a sequential change into the three questions", () => {
  expect(hasLoss(QUEUED)).toBe(true)
  expect(sameLoss(QUEUED, { ...NO_LOSS, queued: 2 })).toBe(false)
  expect(readOnlyConfirmation(QUEUED)?.question).toBe(
    "Turn on read-only for this tab? This leaves 3 queued changes unsent.",
  )
  expect(closeTabConfirmation("dev", QUEUED, false).question).toBe(
    'Close the tab "dev"? This leaves 3 queued changes unsent.',
  )
  expect(
    quitConfirmation(
      [
        { title: "dev", loss: QUEUED },
        { title: "prod", loss: { ...NO_LOSS, terminals: 1, queued: 1 } },
      ],
      false,
    ).question,
  ).toBe(
    "Quit stelaro? This ends terminal sessions and leaves 4 queued changes unsent in dev, prod.",
  )
})

it("says that a running command stops on both close and readonly", () => {
  const loss = { ...NO_LOSS, command: true }
  expect(hasLoss(loss)).toBe(true)
  expect(sameLoss(loss, NO_LOSS)).toBe(false)
  expect(readOnlyConfirmation(loss)?.question).toBe(
    "Turn on read-only for this tab? This stops the running command.",
  )
  expect(closeTabConfirmation("dev", loss, false).question).toBe(
    'Close the tab "dev"? This stops the running command.',
  )
  expect(quitConfirmation([{ title: "dev", loss }], false).question).toBe(
    "Quit stelaro? This stops running commands in dev.",
  )
})

it("writes the notes export separately from file transfers; it does not stop on readonly", () => {
  const loss = { ...NO_LOSS, evidence: true }
  expect(hasLoss(loss)).toBe(true)
  expect(sameLoss(loss, NO_LOSS)).toBe(false)
  expect(readOnlyConfirmation(loss)).toBeNull()
  expect(closeTabConfirmation("dev", loss, false).question).toBe(
    'Close the tab "dev"? This cancels saving the evidence.',
  )
  expect(quitConfirmation([{ title: "dev", loss }], false).question).toBe(
    "Quit stelaro? This cancels saving the evidence in dev.",
  )
})

it("the expiry notice writes what is cut off and what remains", () => {
  expect(endingSoonText("dev", NO_LOSS, "at 18:30")).toBe(
    "dev becomes read-only at 18:30.",
  )
  expect(
    endingSoonText(
      "dev",
      {
        ...QUEUED,
        terminals: 1,
        transfers: { upload: 1, download: 0 },
        unsavedChanges: true,
      },
      "at 18:30",
    ),
  ).toBe(
    "dev becomes read-only at 18:30. This ends the terminal session, cancels the upload and leaves 3 queued changes unsent. Unsaved YAML stays.",
  )
  // Downloads continue
  expect(
    endingSoonText(
      "dev",
      { ...NO_LOSS, transfers: { upload: 0, download: 1 } },
      "at 18:30",
    ),
  ).toBe("dev becomes read-only at 18:30.")
})

it("counts bottom panel terminals and background transfers in the question too", () => {
  const loss = {
    ...QUEUED,
    terminals: 2,
    transfers: { upload: 1, download: 2 },
    temporaryPods: [
      { ...COPY, name: "web-debug-a", state: "held" as const },
      { ...COPY, name: "web-debug-b", state: "left" as const },
    ],
  }
  expect(sameLoss(loss, { ...loss, terminals: 1 })).toBe(false)
  expect(
    sameLoss(loss, { ...loss, transfers: { upload: 1, download: 1 } }),
  ).toBe(false)
  expect(closeTabConfirmation("dev", loss, false).question).toBe(
    'Close the tab "dev"? This ends 2 terminal sessions, cancels the file upload, cancels 2 file downloads, leaves 3 queued changes unsent and deletes the debug copy web-debug-a. The debug copy web-debug-b stays in the cluster.',
  )
  expect(quitConfirmation([{ title: "dev", loss }], false).question).toBe(
    "Quit stelaro? This ends terminal sessions, cancels file transfers, leaves 3 queued changes unsent and deletes the debug copy web-debug-a in dev. The debug copy web-debug-b stays in the cluster.",
  )
  // Downloads continue
  expect(readOnlyConfirmation(loss)?.question).toBe(
    "Turn on read-only for this tab? This ends 2 terminal sessions, cancels the upload and leaves 3 queued changes unsent. The debug copy web-debug-a stays in the cluster.",
  )
})

it("with only a request of unknown result, writes that it is unverified, not that changes are discarded", () => {
  const loss = { ...NO_LOSS, unconfirmed: true }
  expect(hasLoss(loss)).toBe(true)
  expect(sameLoss(loss, NO_LOSS)).toBe(false)
  expect(closeTabConfirmation("dev", loss, false).question).toBe(
    'Close the tab "dev"? The result of a save or creation is not confirmed.',
  )
  expect(
    quitConfirmation(
      [
        { title: "dev", loss },
        { title: "prod", loss: { ...NO_LOSS, unsavedChanges: true } },
      ],
      false,
    ).question,
  ).toBe(
    "Quit stelaro? This discards unsaved changes in prod. The result of a save or creation in dev is not confirmed.",
  )
  expect(readOnlyConfirmation(loss)).toBeNull()
  expect(endingSoonText("dev", loss, "at 18:30")).toBe(
    "dev becomes read-only at 18:30.",
  )
})

const COPIES = {
  ...NO_LOSS,
  temporaryPods: [
    { ...COPY, name: "web-debug-a", state: "held" as const },
    { ...COPY, name: "web-debug-b", state: "left" as const },
    { ...COPY, name: "web-debug-c", state: "creating" as const },
    { ...COPY, name: "web-debug-d", state: "unconfirmed" as const },
  ],
}

it("the close and quit questions name copies to be deleted, copies left and copies of unknown result separately", () => {
  expect(hasLoss(COPIES)).toBe(true)
  expect(sameLoss(COPIES, NO_LOSS)).toBe(false)
  expect(sameLoss(COPIES, { ...COPIES })).toBe(true)
  const closing = closeTabConfirmation("prod", COPIES, false).question
  expect(closing).toBe(
    'Close the tab "prod"? This deletes the debug copy web-debug-a. ' +
      "The debug copy web-debug-b stays in the cluster. " +
      "The debug copy web-debug-c is still being created and will be deleted once created. " +
      "It is not known whether the debug copy web-debug-d was created. If so, it stays in the cluster.",
  )
  // Quitting the app means a copy being created cannot be deleted
  const quitting = quitConfirmation(
    [{ title: "prod", loss: COPIES }],
    false,
  ).question
  expect(quitting).toContain("This deletes the debug copy web-debug-a in prod.")
  expect(quitting).toContain(
    "web-debug-c is still being created and can stay in the cluster.",
  )
})

it("the Read-only question adds that copies remain; copies alone do not ask", () => {
  expect(readOnlyConfirmation(COPIES)).toBeNull()
  expect(readOnlyConfirmation({ ...COPIES, terminals: 1 })?.question).toContain(
    "The debug copies web-debug-a and web-debug-c stay in the cluster.",
  )
})

it("asks about a Node debug Pod deleted by Read-only even with its terminal disconnected, without saying it remains", () => {
  const pod = (purpose: TemporaryPurpose, name: string, creating = false) => ({
    purpose,
    name,
    uid: "",
    state: creating ? ("creating" as const) : ("held" as const),
  })
  const node = { ...NO_LOSS, temporaryPods: [pod("node-shell", "node-a")] }
  const expected = "Turn on read-only for this tab? This "
  expect(readOnlyConfirmation(node)?.question).toBe(
    `${expected}deletes the node shell pod node-a.`,
  )
  expect(
    readOnlyConfirmation({
      ...NO_LOSS,
      temporaryPods: [pod("node-shell", "node-a", true)],
    })?.question,
  ).toBe(`${expected}deletes the node shell pod node-a.`)
  expect(endingSoonText("dev", node, "at 18:30")).toBe(
    "dev becomes read-only at 18:30. This deletes the node shell pod node-a.",
  )
  // Pods for other purposes remain. No question for that alone.
  for (const [purpose, name] of [
    ["debug-copy", "the debug copy"],
    ["run", "the temporary pod"],
    ["trial", "the trial pod"],
  ] as const) {
    const others = [pod(purpose, "x")]
    expect(
      readOnlyConfirmation({ ...NO_LOSS, temporaryPods: others }),
    ).toBeNull()
    expect(
      readOnlyConfirmation({
        ...node,
        terminals: 1,
        temporaryPods: [...others, ...node.temporaryPods],
      })?.question,
    ).toBe(
      `${expected}ends the terminal session and deletes the node shell pod node-a. ${name.replace("the", "The")} x stays in the cluster.`,
    )
  }
})

it("the close question separates Pods being confirmed deleted from previously created leftover Pods", () => {
  const lossOf = (entry: Parameters<typeof podLossState>[0], live = false) => ({
    ...NO_LOSS,
    temporaryPods: [
      {
        name: "x",
        purpose: "node-shell" as const,
        uid: "u",
        state: podLossState(entry, live),
      },
    ],
  })
  const entry = { state: "ready" as const, held: false, earlier: false }
  const checking = lossOf({ ...entry, state: "checking" })
  expect(closeTabConfirmation("dev", checking, false).question).toBe(
    'Close the tab "dev"? It is not confirmed yet that the node shell pod x was deleted.',
  )
  // It will be asked again on the next connection, so that alone does not ask. If connected, it
  // writes that they remain.
  const earlier = lossOf({ ...entry, earlier: true })
  expect(hasLoss(earlier)).toBe(false)
  expect(sameLoss(earlier, NO_LOSS)).toBe(false)
  expect(hasLoss(lossOf({ ...entry, earlier: true }, true))).toBe(true)
  expect(lossOf({ ...entry, held: true }).temporaryPods[0].state).toBe("held")
  expect(lossOf(entry).temporaryPods[0].state).toBe("left")
})

it("when closing a terminal deletes a Pod, names it in the leave-pane question", () => {
  const live = {
    dirty: false,
    saving: false,
    terminalLive: true,
    transferring: false,
  }
  expect(
    closeConfirmation({ ...live, deletes: "temporary pod run-a" })?.question,
  ).toBe("Close the terminal session and delete the temporary pod run-a?")
  expect(closeConfirmation(live)?.question).toBe("Close the terminal session?")
})

it("adds the state left by unsent items to the close, quit and Read-only questions and the expiry notice", () => {
  const loss = { ...QUEUED, queuedNote: "Node n1 stays cordoned." }
  expect(sameLoss(QUEUED, loss)).toBe(false)
  for (const text of [
    closeTabConfirmation("dev", loss, false).question,
    quitConfirmation([{ title: "dev", loss }], false).question,
    readOnlyConfirmation(loss)?.question,
    endingSoonText("dev", loss, "at 12:00"),
  ])
    expect(text).toMatch(/3 queued changes unsent.*\. Node n1 stays cordoned\./)
})

it("says that the relay Job is deleted on both close and Read-only", () => {
  const state = (state: "ready" | "left" | "failed", holdId: number | null) =>
    relayLossState({ state, holdId })
  expect(state("ready", 1)).toBe("held")
  // Even if deletion fails, while Rust holds the cleanup, it deletes again on close
  expect(state("left", 1)).toBe("held")
  expect(state("left", null)).toBe("left")
  expect(state("failed", null)).toBeNull()
  const loss = {
    ...NO_LOSS,
    temporaryPods: [
      {
        name: "db-relay",
        purpose: "relay" as const,
        uid: "j",
        state: "held" as const,
      },
    ],
  }
  expect(hasLoss(loss)).toBe(true)
  expect(readOnlyConfirmation(loss)?.question).toBe(
    "Turn on read-only for this tab? This deletes the relay Job db-relay.",
  )
  expect(closeTabConfirmation("dev", loss, true).question).toBe(
    'Close the tab "dev"? This deletes the relay Job db-relay. Its port forwards stop too.',
  )
})
