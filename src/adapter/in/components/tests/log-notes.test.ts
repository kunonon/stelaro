import { expect, it } from "vitest"
import {
  alsoFollowingNote,
  coveredNote,
  type LogWorkloadRange,
  noLinesNote,
  noMatchNote,
  readRangeNote,
  unreadPodsNote,
} from "@/adapter/in/components/log-notes"

const range = (
  label: string,
  rest: Partial<LogWorkloadRange> = {},
): LogWorkloadRange => ({
  key: label,
  label,
  namespace: null,
  lines: 10,
  oldest: "10:00:01",
  dropped: false,
  error: "",
  covered: false,
  ...rest,
})
const reading = {
  dropped: false,
  hasBars: false,
  previous: false,
  unit: null,
  workloads: [],
  timeOf: (time: string) => time,
}

it("lists only the added workloads, with the namespace when it differs", () => {
  expect(alsoFollowingNote([range("web")])).toBe("")
  expect(
    alsoFollowingNote([
      range("web"),
      range("api", { namespace: "team-b" }),
      range("db"),
    ]),
  ).toBe("Also following api (team-b), db")
  // From-a-time and previous-run reading are not following
  expect(alsoFollowingNote([range("web"), range("db")], "reading")).toBe(
    "Also reading db",
  )
  // A name with only the kind also gets the namespace. A name that already has the namespace does
  // not repeat it.
  expect(
    alsoFollowingNote([
      range("StatefulSet/api"),
      range("Deployment/api", { namespace: "team-b" }),
      range("team-c/Deployment/api", { namespace: "team-c" }),
    ]),
  ).toBe("Also following Deployment/api (team-b), team-c/Deployment/api")
})

it("does not mix workloads with no match, workloads with no lines yet and workloads that could not be read", () => {
  const workloads = [
    range("web"),
    range("api"),
    range("db", { lines: 0, oldest: null }),
    range("cache", { lines: 0, oldest: null, error: "denied" }),
  ]
  expect(noMatchNote(workloads, new Set(["web"]))).toBe(
    "No match in the lines read from api.",
  )
  expect(noLinesNote(workloads)).toBe("No lines read from db yet.")
  // One that is entirely included in an earlier workload is not said to have no lines
  const covered = [range("web"), range("canary", { lines: 0, covered: true })]
  expect(noLinesNote(covered)).toBe("")
  expect(coveredNote(covered)).toBe(
    "The logs of canary are already shown under another workload",
  )
  expect(coveredNote(workloads)).toBe("")
  expect(unreadPodsNote(workloads)).toBe(
    "Could not read the pods of cache: denied",
  )
})

it("with several workloads, writes the retained range per workload", () => {
  const workloads = [range("web"), range("api", { oldest: "10:02:03" })]
  expect(readRangeNote({ ...reading, workloads })).toBe(
    "Only the newest 2,500 lines of each workload are kept.",
  )
  expect(readRangeNote({ ...reading, workloads, dropped: true })).toBe(
    "Showing the newest 2,500 lines of each workload: web from 10:00:01 and api from 10:02:03.",
  )
})

it("a workload with no lines is not counted in allotting retained lines, but counts while previously read lines remain", () => {
  const each = (lines: number) =>
    readRangeNote({
      ...reading,
      workloads: [range("web"), range("canary", { lines, covered: true })],
    })
  expect(each(0)).toBe("Only the newest 5,000 lines of each workload are kept.")
  expect(each(3)).toBe("Only the newest 2,500 lines of each workload are kept.")
})

it("changes the range text by whether what is read together is Pods or containers", () => {
  expect(readRangeNote({ ...reading, unit: "container" })).toBe(
    "Read up to the last 5,000 lines of each container and kept the newest 5,000 across containers.",
  )
  expect(readRangeNote({ ...reading, unit: "pod", previous: true })).toBe(
    "Read up to the last 5,000 lines of the previous run of each pod.",
  )
})
