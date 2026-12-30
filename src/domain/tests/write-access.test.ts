import { expect, it } from "vitest"
import {
  accessText,
  lockReason,
  manifestLock,
  READ_ONLY,
  READ_ONLY_REASON,
  type WriteAccess,
} from "@/domain/write-access"

const ALL: WriteAccess = {
  kind: "writable",
  scope: { kind: "all" },
  until: null,
}
const TEAM_A: WriteAccess = {
  ...ALL,
  scope: { kind: "namespace", name: "team-a" },
}

it("includes the restricted scope in the state name", () => {
  expect([READ_ONLY, ALL, TEAM_A].map(accessText)).toEqual([
    "Read-only",
    "Writable",
    "Writable in team-a",
  ])
})

it("writes the scope and target namespace in the out-of-scope reason", () => {
  expect(lockReason(READ_ONLY, "team-a")).toBe(READ_ONLY_REASON)
  expect(lockReason(ALL, null)).toBeNull()
  expect(lockReason(TEAM_A, "team-a")).toBeNull()
  expect(lockReason(TEAM_A, "team-b")).toBe(
    "Writable only in team-a. This resource is in team-b.",
  )
  expect(lockReason(TEAM_A, null)).toBe(
    "Writable only in team-a. This resource is not in a namespace.",
  )
})

const NOT_NAMESPACED =
  "Writable only in team-a. This resource is not in a namespace."

it.each([
  // A namespace outside the scope is refused even without knowing the kind.
  ["team-b", null, "Writable only in team-a. This resource is in team-b."],
  ["team-b", true, "Writable only in team-a. This resource is in team-b."],
  ["team-a", true, null],
  // If the kind is unknown, leave it to Rust.
  ["team-a", null, null],
  [undefined, null, null],
  ["", null, null],
  // Kinds without namespaces are out of scope even if the scope's namespace is written.
  ["team-a", false, NOT_NAMESPACED],
  [undefined, false, NOT_NAMESPACED],
  // If not written, it is created in the default namespace.
  [undefined, true, "Writable only in team-a. This resource is in default."],
])(
  "decides by where the body is sent (namespace: %s, kind has one: %s)",
  (namespace, namespaced, expected) => {
    const manifest = { metadata: { namespace } }
    expect(manifestLock(TEAM_A, manifest, namespaced, "default")).toBe(expected)
    expect(manifestLock(ALL, manifest, namespaced, "default")).toBeNull()
    expect(manifestLock(READ_ONLY, manifest, namespaced, "default")).toBe(
      READ_ONLY_REASON,
    )
  },
)

it("if the default namespace is the scope, bodies without a namespace can be created", () => {
  expect(manifestLock(TEAM_A, {}, true, "team-a")).toBeNull()
  expect(manifestLock(TEAM_A, null, null, "default")).toBeNull()
})
