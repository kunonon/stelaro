import { execFileSync } from "node:child_process"
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { afterEach, beforeEach, expect, it } from "vitest"

let target = ""
beforeEach(() => {
  target = mkdtempSync(join(tmpdir(), "prune-target-"))
})
afterEach(() => rmSync(target, { recursive: true }))

// The larger the age, the older.
function unit(name: string, kind: string, age: number, crate = "stelaro") {
  const fingerprint = join(target, "debug/build", crate, name, "fingerprint")
  mkdirSync(fingerprint, { recursive: true })
  writeFileSync(join(fingerprint, `${kind}.json`), "")
  const stamp = join(fingerprint, "invoked.timestamp")
  writeFileSync(stamp, "")
  utimesSync(stamp, 1_000_000 - age, 1_000_000 - age)
}
function incremental(name: string, age: number) {
  const path = join(target, "debug/incremental", name)
  mkdirSync(path, { recursive: true })
  utimesSync(path, 1_000_000 - age, 1_000_000 - age)
}
const prune = () =>
  execFileSync(process.execPath, [resolve("scripts/prune-target.mjs")], {
    env: { ...process.env, CARGO_TARGET_DIR: target },
    encoding: "utf8",
  })
const left = (path: string) => readdirSync(join(target, "debug", path)).sort()

it("deletes only old build artifacts, keeping the newest per kind, and does not touch dependencies", () => {
  for (const age of [1, 2, 3, 4, 5]) {
    unit(`lib${age}`, "lib-stelaro_lib", age)
    unit(`serde${age}`, "lib-serde", age, "serde")
    incremental(`stelaro_lib-${age}`, age)
  }
  incremental("stelaro_lib-6", 6)
  unit("test9", "test-lib-stelaro_lib", 9)
  expect(prune()).toContain("Removed 3 old build directories")
  expect(left("build/stelaro")).toEqual(["lib1", "lib2", "lib3", "test9"])
  expect(left("build/serde")).toHaveLength(5)
  expect(left("incremental")).toEqual(
    [1, 2, 3, 4, 5].map((age) => `stelaro_lib-${age}`),
  )
})

it("does nothing and exits if nothing has been built yet", () => {
  expect(prune()).toBe("")
})
