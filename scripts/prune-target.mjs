// Removes old Rust build artifacts. Each time a dependency or version changes, cargo rebuilds under
// a different name and keeps the old files, so this app's own artifacts alone grow by 1 GB at a
// time. It runs before the development startup and builds (beforeDevCommand and beforeBuildCommand
// in tauri.conf.json) and after make check. Artifacts of dependency crates are not removed, because
// they are small and take time to rebuild. It relies on where cargo places files internally, so if
// a cargo upgrade changes those locations, it stops removing anything.
import { existsSync, lstatSync, readdirSync, rmSync, statSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"

// Number of artifacts of the same kind to keep. The development startup, clippy and the tests each
// build under a different name.
const KEEP_BUILDS = 3
// The incremental build records for clippy and tests of the library also share the same name.
const KEEP_INCREMENTAL = 5

const root =
  process.env.CARGO_TARGET_DIR ||
  join(dirname(fileURLToPath(import.meta.url)), "../src-tauri/target")

const list = (directory) =>
  existsSync(directory) ? readdirSync(directory) : []
const modifiedAt = (path) => (existsSync(path) ? statSync(path).mtimeMs : 0)

// Kind of artifact (lib-stelaro_lib, test-lib-stelaro_lib, bin-stelaro and so on).
function kindOf(unit) {
  const names = list(join(unit, "fingerprint"))
  const json = names.find((name) => name.endsWith(".json"))
  return json ? json.slice(0, -".json".length) : ""
}

function prune(entries, keep) {
  const groups = Map.groupBy(entries, ({ kind }) => kind)
  let removed = 0
  for (const group of groups.values()) {
    group.sort((a, b) => b.at - a.at)
    for (const { path } of group.slice(keep)) {
      rmSync(path, { recursive: true, force: true })
      removed += 1
    }
  }
  return removed
}

let removed = 0
for (const profile of ["debug", "release"]) {
  const units = join(root, profile, "build/stelaro")
  removed += prune(
    list(units).map((name) => {
      const path = join(units, name)
      return {
        path,
        kind: kindOf(path),
        // A marker written on every rebuild. If it is missing (for example, while a build is in
        // progress), use the directory's time.
        at:
          modifiedAt(join(path, "fingerprint/invoked.timestamp")) ||
          lstatSync(path).mtimeMs,
      }
    }),
    KEEP_BUILDS,
  )
  const incremental = join(root, profile, "incremental")
  removed += prune(
    list(incremental)
      .filter((name) => name.startsWith("stelaro"))
      .map((name) => {
        const path = join(incremental, name)
        return { path, kind: name.replace(/-[^-]*$/, ""), at: modifiedAt(path) }
      }),
    KEEP_INCREMENTAL,
  )
}
if (removed > 0)
  console.log(`Removed ${removed} old build directories from ${root}`)
