import { expect, it } from "vitest"
import { eventLines, eventsText } from "@/domain/event-lines"
import { POD_KIND, type ResourceTable } from "@/domain/resource"
import { type SummaryInput, summaryText } from "@/domain/summary"

const table: ResourceTable = {
  columns: ["Last Seen", "Type", "Reason", "Object", "Message"],
  rows: [
    {
      key: "e2",
      name: "e2",
      namespace: "shop",
      cells: ["1m", "Warning", "BackOff", "pod/web-0", "Back-off\nrestarting"],
      object: { lastTimestamp: "2026-12-23T05:03:00Z", count: 12 },
    },
    {
      key: "e1",
      name: "e1",
      namespace: "shop",
      cells: ["9m", "Normal", "Pulled", "pod/web-0", "pulled"],
      object: { lastTimestamp: "2026-12-23T04:55:00Z" },
    },
  ],
  truncated: false,
}

const input = (extra: Partial<SummaryInput> = {}): SummaryInput => ({
  source: { cluster: "prod (eu)", context: "prod", server: "https://k3s:6443" },
  target: { kind: POD_KIND, namespace: "shop", name: "web-0" },
  readAt: Date.UTC(2026, 11, 23, 5, 3, 12),
  object: {
    apiVersion: "v1",
    kind: "Pod",
    metadata: {
      name: "web-0",
      namespace: "shop",
      uid: "u1",
      managedFields: [],
    },
    spec: {
      containers: [
        {
          name: "app",
          image: "web:1",
          env: [
            { name: "DB_PASSWORD", value: "hunter2" },
            { name: "MODE", value: "prod" },
          ],
        },
      ],
    },
    status: {
      conditions: [
        {
          type: "Ready",
          status: "False",
          reason: "ContainersNotReady",
          lastTransitionTime: "2026-12-23T05:00:00Z",
        },
      ],
      containerStatuses: [
        {
          name: "app",
          restartCount: 3,
          state: { waiting: { reason: "CrashLoopBackOff" } },
          lastState: {
            terminated: {
              exitCode: 1,
              reason: "Error",
              finishedAt: "2026-12-23T05:02:00Z",
            },
          },
        },
      ],
    },
  },
  events: eventLines(table),
  eventNotes: [],
  yaml: false,
  logs: [],
  ...extra,
})
const time = (value: string) => `<${value}>`.replace(/[<>]/g, "'")

it("lists connection, UID, read time, Containers, Conditions and Events in absolute time, without YAML or logs at first", () => {
  const { text, hidden } = summaryText(input(), time)
  for (const line of [
    "## Pod/web-0 in shop",
    "- Cluster: prod (eu) (context prod)",
    "- API server: https://k3s:6443",
    "- Kind: Pod (v1)",
    "- UID: u1",
    "- Read at: '2026-12-23T05:03:12.000Z'",
    "| app | waiting (CrashLoopBackOff) | 3 | terminated (Error), exit code 1, finished '2026-12-23T05:02:00Z' | web:1 |",
    "| Ready | False | ContainersNotReady | '2026-12-23T05:00:00Z' |  |",
    "| '2026-12-23T05:03:00.000Z' | Warning | BackOff | pod/web-0 | 12 | Back-off<br>restarting |",
  ])
    expect(text.split("\n")).toContain(line)
  expect(text.indexOf("Pulled")).toBeLessThan(text.indexOf("| BackOff |"))
  expect(text).not.toContain("### YAML")
  expect(text).not.toContain("### Logs")
  // The unwritten ones are not counted.
  expect(hidden).toBe(0)
})

it("adding YAML and logs masks and counts secret-looking values, and notes unreadable logs", () => {
  const { text, hidden } = summaryText(
    input({
      yaml: true,
      logs: [
        { container: "app", text: "TOKEN=abc\n```\nend\n", error: "" },
        { container: "side", text: null, error: "forbidden" },
      ],
    }),
    time,
  )
  expect(text).not.toContain("hunter2")
  expect(text).not.toContain("TOKEN=abc")
  expect(text).toContain("value: prod")
  expect(text).not.toContain("managedFields")
  // A ``` in the body does not close the fence.
  expect(text).toContain("````\nTOKEN=<hidden>\n```\nend\n````")
  expect(text).toContain("- Could not read: forbidden")
  expect(hidden).toBe(2)
})

it("keeps the note on a cut log after an unclosed bracket", () => {
  const note = "(cut off after 1 MiB, so the newest lines are missing)"
  const { text } = summaryText(
    input({
      logs: [
        { container: "app", text: `TOKEN: [\nhunter2\n${note}\n`, error: "" },
      ],
    }),
    time,
  )
  expect(text).not.toContain("hunter2")
  expect(text).toContain(`TOKEN: <hidden>\n${note}\n`)
})

it("distinguishes unreadable events from zero events", () => {
  const none = summaryText(input({ events: [] }), time).text
  expect(none).toContain("- No events were returned.")
  const failed = summaryText(
    input({ events: [], eventNotes: ["Couldn't read events: forbidden"] }),
    time,
  ).text
  expect(failed).toContain("- Couldn't read events: forbidden")
  expect(failed).not.toContain("No events were returned")
  expect(eventsText(eventLines(table), (at) => String(at)).split("\n")[1]).toBe(
    `${Date.UTC(2026, 11, 23, 5, 3)}  Warning  BackOff  pod/web-0  x12  Back-off restarting`,
  )
})

it("Containers of kinds other than Pod have no state columns", () => {
  const given = input()
  const { text } = summaryText(
    {
      ...given,
      target: {
        ...given.target,
        kind: { ...given.target.kind, group: "apps", kind: "Deployment" },
      },
      object: {
        spec: {
          template: { spec: { containers: [{ name: "app", image: "web:1" }] } },
        },
      },
    },
    time,
  )
  expect(text.split("\n")).toContain("| Container | Image |")
  expect(text.split("\n")).toContain("| app | web:1 |")
})
