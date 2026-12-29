import { describe, expect, it } from "vitest"
import type { RunOutcome } from "@/domain/container-run"
import { limitedContainers, readThrottling } from "@/domain/cpu-throttling"

const finished = (stdout: string): RunOutcome => ({
  kind: "finished",
  readAt: 1,
  exitCode: 0,
  stdout,
  stderr: "",
  truncated: false,
})
const twice = (path: string, before: string, after: string) =>
  finished(`@ ${path}\n${before}\n=\n@ ${path}\n${after}\n=\n`)
const v2 = (periods: number, throttled: number, time: number) =>
  `usage_usec 9\nnr_periods ${periods}\nnr_throttled ${throttled}\nthrottled_usec ${time}`
const V2 = "/sys/fs/cgroup/cpu.stat"

describe("the ratio throttled by the CPU limit", () => {
  it("in cgroup v2, shows the measured interval and the cumulative total since start", () => {
    expect(
      readThrottling(twice(V2, v2(100, 10, 500_000), v2(150, 50, 2_500_000))),
    ).toEqual({
      recent: "Throttled in 80% of CPU periods (40 of 50), for 2.0 s in total",
      total:
        "Since the container started: 33.3% of CPU periods (50 of 150), for 2.5 s in total",
      error: "",
    })
  })

  it("reads cgroup v1 throttled_time as nanoseconds", () => {
    const v1 = (periods: number, throttled: number, time: number) =>
      `nr_periods ${periods}\nnr_throttled ${throttled}\nthrottled_time ${time}`
    expect(
      readThrottling(
        twice(
          "/sys/fs/cgroup/cpu/cpu.stat",
          v1(0, 0, 0),
          v1(50, 5, 250_000_000),
        ),
      ).recent,
    ).toBe("Throttled in 10% of CPU periods (5 of 50), for 250 ms in total")
  })

  it("if periods do not advance, says there is no ratio rather than 0%", () => {
    const { recent, error } = readThrottling(
      twice(V2, v2(100, 1, 5), v2(100, 1, 5)),
    )
    expect(recent).toBe(
      "No CPU periods passed during the measurement, so there is no rate.",
    )
    expect(error).toBe("")
  })

  it.each([
    [
      "the values went back",
      twice(V2, v2(100, 1, 5), v2(3, 0, 0)),
      /went back/,
    ],
    [
      "an item is missing",
      twice(V2, "usage_usec 9", "usage_usec 10"),
      /does not report/,
    ],
    ["the file is missing", finished("@ none\n"), /could not be read/],
    [
      "there is no permission",
      {
        kind: "notStarted",
        code: 403,
        error: 'cannot create resource "pods/exec"',
        noShell: false,
      } as const,
      /pods\/exec/,
    ],
  ])("when %s, shows the reason without a ratio", (_, outcome, reason) => {
    const read = readThrottling(outcome)
    expect(read.recent).toBe("")
    expect(read.error).toMatch(reason)
  })
})

it("only running containers with CPU limits can be measured", () => {
  const limits = { limits: { cpu: "50m" } }
  expect(
    limitedContainers({
      spec: {
        containers: [
          { name: "app", resources: limits },
          { name: "free" },
          { name: "stopped", resources: limits },
        ],
        initContainers: [{ name: "proxy", resources: limits }],
      },
      status: {
        containerStatuses: [
          { name: "app", state: { running: {} } },
          { name: "free", state: { running: {} } },
          { name: "stopped", state: { terminated: {} } },
        ],
        initContainerStatuses: [{ name: "proxy", state: { running: {} } }],
      },
    }),
  ).toEqual(["app", "proxy"])
})
