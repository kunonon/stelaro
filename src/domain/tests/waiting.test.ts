import { expect, it } from "vitest"
import {
  logWaitResult,
  terminalWaitResult,
  type WaitEvent,
  waitResult,
} from "@/domain/waiting"

type End = Extract<WaitEvent, { kind: "end" }>
const end = (outcome: End["outcome"], text = "", first = false): End => ({
  kind: "end",
  outcome,
  text,
  first,
})

it("wait result notifications write only names and results, and none for what had finished when pressed", () => {
  expect(
    waitResult(
      "Deployment web",
      "shop · dev",
      end("done", "Up to date: 3 of 3 available"),
    ),
  ).toEqual({
    tone: "done",
    text: "Deployment web is done. Up to date: 3 of 3 available",
    notice: {
      title: "Deployment web is done",
      body: "Up to date: 3 of 3 available · shop · dev",
    },
  })
  expect(
    waitResult("Job seed", "shop · dev", end("failed", "Job failed", true)),
  ).toMatchObject({
    text: "Job seed has already failed. Job failed",
    notice: null,
  })
  expect(
    waitResult("Pod web", "shop · dev", end("disconnected")).notice,
  ).toBeNull()
})

it("API server reason text, log lines and terminal exit text are not put in notifications", () => {
  const secret = "token=abc123"
  const results = [
    waitResult("Pod web", "shop · dev", end("unreadable", secret)),
    logWaitResult("ready", "Pod web", "shop · dev", {
      kind: "found",
      line: secret,
      time: null,
      pod: "web-1",
    }),
    terminalWaitResult("Terminal in Pod web", "shop · dev", {
      kind: "closed",
      error: secret,
    }),
  ]
  for (const { notice } of results) {
    expect(notice).not.toBeNull()
    expect(JSON.stringify(notice)).not.toContain("abc123")
  }
  // The full reason text is shown inside the app.
  expect(results[0].text).toContain(secret)
})

it("when it ends without the word appearing, says separately whether unread lines are possible", () => {
  const ended = (missed: boolean) =>
    logWaitResult("ready", "Pod web", "shop · dev", { kind: "ended", missed })
      .text
  expect(ended(false)).toBe(
    "The logs ended without “ready”. It was not in the lines that were read",
  )
  expect(ended(true)).toBe(
    "The logs ended without “ready”. Some lines could not be read, so it may have been written",
  )
})

it("terminal results distinguish bell, no output and exit code", () => {
  const title = (...[end]: [Parameters<typeof terminalWaitResult>[2]]) =>
    terminalWaitResult("Terminal in Pod web", "", end).notice?.title
  expect(title({ kind: "bell" })).toBe("Bell")
  expect(title({ kind: "silent" })).toBe("No output for 30s")
  expect(title({ kind: "closed", error: "exit code 1" })).toBe(
    "Terminal closed (exit code 1)",
  )
  expect(title({ kind: "closed", error: "" })).toBe("Terminal closed")
})
