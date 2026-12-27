import { describe, expect, it } from "vitest"
import type { RunOutcome } from "@/domain/container-run"
import { portLines, readListeningPorts } from "@/domain/listening-ports"

const finished = (stdout: string, truncated = false): RunOutcome => ({
  kind: "finished",
  readAt: 1,
  exitCode: 0,
  stdout,
  stderr: "",
  truncated,
})
const output = (tcp: string[], tcp6: string[]) =>
  ["@ tcp", ...tcp, "= tcp", "@ tcp6", ...tcp6, "= tcp6", ""].join("\n")
const any6 = "0".repeat(32)
const DECLARED = [
  { container: "app", name: "http", port: 8080 },
  { container: "app", name: "", port: 9090 },
]

describe("listening ports", () => {
  it("reads hexadecimal addresses, separating all interfaces from localhost", () => {
    const { listeners, gap } = readListeningPorts(
      finished(
        output(
          ["0100007F:1F91", "00000000:0050", "0A00000A:0051"],
          [
            `${any6}:1F90`,
            `${any6}:0050`,
            "00000000000000000000000001000000:1F92",
            // ::ffff:127.0.0.1
            "0000000000000000FFFF00000100007F:1F93",
            "000080FE000000000000000001000000:1F94",
          ],
        ),
      ),
    )
    expect(gap).toBe("")
    expect(listeners).toEqual([
      { port: 80, addresses: ["all interfaces"] },
      { port: 81, addresses: ["10.0.0.10"] },
      { port: 8080, addresses: ["all interfaces (IPv6)"] },
      { port: 8081, addresses: ["localhost only"] },
      { port: 8082, addresses: ["localhost only (IPv6)"] },
      { port: 8083, addresses: ["localhost only"] },
      { port: 8084, addresses: ["fe80::1"] },
    ])
  })

  it("lines up with declarations in one list, separating declared ports that are not open from undeclared ports", () => {
    const read = readListeningPorts(
      finished(output(["0100007F:1F91"], [`${any6}:1F90`])),
    )
    expect(portLines(DECLARED, read)).toEqual([
      {
        key: "app/8080",
        port: 8080,
        detail: "http · app",
        state: "Listening on all interfaces (IPv6)",
      },
      { key: "app/9090", port: 9090, detail: "app", state: "Not listening" },
      {
        key: "listening/8081",
        port: 8081,
        detail: "Not declared",
        state: "Listening on localhost only",
      },
    ])
    expect(portLines(DECLARED, null).map(({ state }) => state)).toEqual([
      "",
      "",
    ])
  })

  it.each([
    [
      "the output is cut off",
      finished(`@ tcp\n0100007F:1F91\n0100007F:00`, true),
    ],
    ["tcp6 cannot be read", finished("@ tcp\n0100007F:1F91\n= tcp\n@ tcp6\n")],
  ])(
    "does not call a port that is not found not listening when %s",
    (_, outcome) => {
      const read = readListeningPorts(outcome)
      expect(read.gap).not.toBe("")
      expect(portLines(DECLARED, read).map(({ state }) => state)).toEqual([
        "Can't check",
        "Can't check",
        "Listening on localhost only",
      ])
    },
  )

  it("is not a gap when the kernel merely has no IPv6 and no tcp6 file", () => {
    const read = readListeningPorts(
      finished("@ tcp\n00000000:1F90\n= tcp\n@ tcp6 missing\n"),
    )
    expect(read.gap).toBe("")
    expect(portLines(DECLARED, read)[1].state).toBe("Not listening")
  })

  it("suggests another container only when the failure is specific to this container", () => {
    const refused = {
      kind: "notStarted",
      code: 403,
      error: "pods/exec is forbidden",
      noShell: false,
    } as const
    const cancelled = {
      kind: "stopped",
      reason: "cancelled",
      stopped: true,
      stdout: "",
      stderr: "",
      truncated: false,
    } as const
    expect(
      [
        refused,
        cancelled,
        finished("@ tcp\n0100007F:1F91\n0100007F:00", true),
        finished("@ tcp\n@ tcp6\n"),
        finished("@ tcp\n= tcp\n@ tcp6\n"),
      ]
        .map(readListeningPorts)
        .map(({ read, elsewhere }) => [read, elsewhere]),
    ).toEqual([
      [false, false],
      [false, false],
      [true, false],
      [false, true],
      [true, true],
    ])
  })

  it("returns only the reason when it could not be run", () => {
    const read = readListeningPorts({
      kind: "notStarted",
      code: null,
      error: "OCI runtime exec failed",
      noShell: true,
    })
    expect(read).toEqual({
      listeners: [],
      gap: "This container has no shell (sh).",
      read: false,
      elsewhere: true,
    })
  })
})
