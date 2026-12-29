import { expect, it } from "vitest"
import { goToGroups, readWords } from "@/adapter/in/components/go-to"
import { RESOURCE_KINDS, type ResourceTable } from "@/domain/resource"

const TABLE: ResourceTable = {
  columns: ["Name"],
  truncated: false,
  rows: [
    ["payments", "worker-api-1"],
    ["payments", "api-1"],
    ["shop", "api-2"],
    ["payments", "web-1"],
  ].map(([namespace, name]) => ({
    key: `${namespace}/${name}`,
    namespace,
    name,
    cells: [name],
  })),
}
const TARGETS = ["dev", "staging"].map((title) => ({
  tabId: title,
  title,
  context: title,
  server: `https://${title}:6443`,
}))
const find = (text: string, table: ResourceTable | null = TABLE) =>
  goToGroups({
    text,
    kinds: RESOURCE_KINDS,
    table,
    tabId: "dev",
    targets: TARGETS,
  })
const labels = (text: string, table?: ResourceTable | null) =>
  find(text, table).groups.map(
    ({ label, options }) =>
      `${label}: ${options.map((option) => [option.label, option.detail].filter(Boolean).join(" | ")).join("; ")}`,
  )
const words = (text: string) => {
  const { kind, tab, rest } = readWords(text, RESOURCE_KINDS)
  return [kind?.kind ?? null, tab, ...rest]
}

it("reads the kind after it is fully typed, and the tab only from the last word", () => {
  expect(words("po")).toEqual([null, null, "po"])
  expect(words("po ")).toEqual(["Pod", null])
  expect(words("po payments api logs")).toEqual([
    "Pod",
    "logs",
    "payments",
    "api",
  ])
  expect(words("payments po LOGS")).toEqual(["Pod", "logs", "payments"])
  // Words in the middle are read as names
  expect(words("deploy logs api")).toEqual(["Deployment", null, "logs", "api"])
  // A tab name that the kind does not have is read as a name
  expect(words("cm logs")).toEqual(["ConfigMap", null, "logs"])
  // A copied namespace/name. What follows / is not read as a tab name.
  expect(words("po payments/logs")).toEqual(["Pod", null, "payments", "logs"])
})

it("lists rows whose name or namespace contains every word, name matches first, and states the tab to open", () => {
  expect(labels("po payments api logs")).toEqual([
    "Pods: Pod api-1 | in payments, opens Logs; Pod worker-api-1 | in payments, opens Logs",
    "List: Pods list, searched for payments api",
  ])
  const [{ options }] = find("po payments api logs").groups
  expect(options[0].action).toMatchObject({
    type: "place",
    place: {
      view: null,
      search: null,
      detail: { target: { namespace: "payments", name: "api-1" }, tab: "logs" },
    },
  })
})

it("puts the list first until a name is typed, and says so if it is not in the read list", () => {
  expect(labels("po ")[0]).toBe("List: Pods list")
  expect(find("po zzz").note).toBe("No Pods match.")
  // Until reading finishes, do not say there is none
  expect(find("po zzz", null).note).toBeNull()
})

it("while a kind is being typed, offers matching kinds, screens and other tabs", () => {
  expect(labels("deploy")).toEqual(["List: Deployments list | apps"])
  expect(labels("map")).toEqual(["Screens: Cluster Map"])
  expect(labels("stag")).toEqual([
    "Open clusters: staging | https://staging:6443",
  ])
  expect(labels("")).toEqual(["Open clusters: staging | https://staging:6443"])
  expect(find("payments api").note).toContain("Start with a kind")
})

it("a pasted reference shows where to open, read the same way as in the search box", () => {
  expect(labels("kubectl -n shop get deploy web")).toEqual([
    "Open: Open Deployment web in shop",
  ])
})

it("on an unconnected tab, shows only the tabs of open clusters", () => {
  const { groups, note } = goToGroups({
    text: "",
    kinds: [],
    table: null,
    tabId: "picker",
    targets: TARGETS,
  })
  expect(groups.map(({ label }) => label)).toEqual(["Open clusters"])
  expect(note).toContain("not connected")
})
