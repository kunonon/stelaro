// Collects the license texts of everything compiled into the macOS app. tauri build runs it before
// bundling (beforeBundleCommand in tauri.conf.json), and bundle.macOS.files puts the results into
// stelaro.app/Contents/Resources. It stops the build when a text it relies on is missing, so that
// an update of a dependency cannot drop a notice unnoticed. What no license file says is written by
// hand in THIRD_PARTY_NOTICES.txt.
import { execFileSync } from "node:child_process"
import {
  copyFileSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"

const root = join(dirname(fileURLToPath(import.meta.url)), "..")
const out = join(root, "src-tauri/target/third-party")
const TARGETS = ["aarch64-apple-darwin", "x86_64-apple-darwin"]

const read = (...path) => readFileSync(join(...path), "utf8").trim()
const run = (command, args) =>
  execFileSync(command, args, {
    cwd: join(root, "src-tauri"),
    encoding: "utf8",
    maxBuffer: 1 << 28,
  })
const line = "=".repeat(80)
const section = (title, text) => `${line}\n${title}\n${line}\n\n${text}\n`

const notices = read(root, "THIRD_PARTY_NOTICES.txt")

// npm. Vite lists the packages whose JavaScript is in the bundle (build.license in vite.config.ts).
// The rest are fonts, CSS, code that the build tools add, and code inside monaco-editor. pnpm keeps
// the dependencies of a package next to its real directory.
const modules = join(root, "node_modules")
const vite = realpathSync(join(modules, "vite"))
const monaco = realpathSync(join(modules, "monaco-editor"))
const npm = [
  ["JavaScript libraries", read(root, "dist/.vite/license.md")],
  [
    "Geist (font files; SIL Open Font License 1.1; not covered by stelaro's MIT license)",
    read(modules, "@fontsource-variable/geist/LICENSE"),
  ],
  ["tailwindcss", read(modules, "tailwindcss/LICENSE")],
  ["tw-animate-css", read(modules, "tw-animate-css/LICENSE")],
  ["shadcn", read(modules, "shadcn/LICENSE.md")],
  ["monaco-editor, third-party notices", read(monaco, "ThirdPartyNotices.txt")],
  ["DOMPurify", read(dirname(monaco), "dompurify/LICENSE")],
  ["Vite", read(vite, "LICENSE.md").split("\n# ")[0]],
  ["Rolldown", read(dirname(vite), "rolldown/LICENSE")],
]

// Crates linked into the app: neither build scripts nor procedural macros are.
const linked = new Set(
  TARGETS.flatMap((target) =>
    run("cargo", [
      "tree",
      "--locked",
      ...["--target", target],
      ...["--edges", "normal,no-proc-macro"],
      ...["--prefix", "none"],
      "--no-dedupe",
      ...["--format", "{p}"],
    ])
      .split("\n")
      .map((row) => row.split(" ").slice(0, 2).join(" ")),
  ),
)
const crates = JSON.parse(
  run("cargo", [
    "metadata",
    "--locked",
    "--format-version=1",
    ...TARGETS.flatMap((target) => ["--filter-platform", target]),
  ]),
)
  .packages.filter(
    ({ source, name, version }) => source && linked.has(`${name} v${version}`),
  )
  .map((crate) => ({ ...crate, directory: dirname(crate.manifest_path) }))

const LICENSE_FILE =
  /^(licen[cs]e|copying|copyright|notice|unlicense|third.?party)([-_.].*)?$/i
const filesOf = ({ directory }) =>
  readdirSync(directory, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name))
    .sort()
const licensesOf = (crate) =>
  filesOf(crate).filter(
    (file) =>
      (LICENSE_FILE.test(file.split("/").at(-1)) ||
        dirname(file).endsWith("/.licenses")) &&
      !/\.(rs|spdx)$/i.test(file) &&
      !file.startsWith(join(crate.directory, "tests/")),
  )

// The same text is printed once, under the names of all its crates.
const byText = new Map()
const add = (crate, text) =>
  byText.set(text, [
    ...(byText.get(text) ?? []),
    `${crate.name} ${crate.version} (${crate.license ?? "see below"}) ${crate.repository ?? ""}`.trim(),
  ])
// The notices list crates in lines indented by two spaces, separated by commas.
const named = (name) =>
  new RegExp(`^  ([\\w-]+, )*${name}(,|$)`, "m").test(notices)
for (const crate of crates) {
  const files = licensesOf(crate)
  if (files.length === 0 && !named(crate.name))
    throw new Error(
      `${crate.name} ${crate.version} has no license file. Add its copyright and license to THIRD_PARTY_NOTICES.txt.`,
    )
  for (const file of files) add(crate, read(file))
}

// Notices that exist only at the top of source files.
const crateOf = (name) => {
  const crate = crates.find((one) => one.name === name)
  if (!crate)
    throw new Error(
      `${name} is no longer linked. Remove it from scripts/third-party-licenses.mjs.`,
    )
  return crate
}
for (const [name, file, header] of [
  ["futures-channel", "src/mpsc/queue.rs", /^\/\*[\s\S]*?\*\//],
  ["tao", "src/keyboard.rs", /^(\/\/.*\n|\n)+/],
]) {
  const crate = crateOf(name)
  const text = read(crate.directory, file).match(header)?.[0].trim()
  if (!text)
    throw new Error(`The notice at the top of ${name} ${file} is gone.`)
  add(crate, text)
}
for (const name of ["ring", "rustls-webpki"]) {
  const crate = crateOf(name)
  const lines = filesOf(crate)
    .filter((file) => /\.(rs|c|h|inl|S|asm|pl)$/.test(file))
    .flatMap((file) => read(file).split("\n").slice(0, 40))
    .filter((row) => /^\W*(Portions )?Copyright\b.*\d{4}/i.test(row))
    .map((row) => row.replace(/^\W+/, "").trim())
  if (lines.length === 0)
    throw new Error(`No copyright line is left in the sources of ${name}.`)
  add(
    crate,
    `Copyright lines in its source files:\n\n${[...new Set(lines)].sort().join("\n")}`,
  )
}

mkdirSync(out, { recursive: true })
writeFileSync(
  join(out, "THIRD_PARTY_LICENSES.txt"),
  [
    `${notices}\n`,
    ...npm.map(([title, text]) => section(title, text)),
    ...[...byText].map(([text, names]) => section(names.join("\n"), text)),
  ].join("\n"),
)
// The Rust standard library is linked too, but cargo does not list it.
copyFileSync(
  join(
    run("rustc", ["--print", "sysroot"]).trim(),
    "share/doc/rust/COPYRIGHT-library.html",
  ),
  join(out, "COPYRIGHT-rust-library.html"),
)
console.log(
  `third-party licenses: ${npm.length} npm sections, ${crates.length} crates, ${byText.size} crate texts`,
)
