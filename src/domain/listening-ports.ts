// Listening TCP ports read from /proc/net/tcp and tcp6 inside the container, matched against the
// declarations.
import { measureProblem, type RunOutcome } from "@/domain/container-run"
import { normalIp } from "@/domain/ip-owner"
import type { DeclaredPort } from "@/domain/overview"

export interface Listener {
  port: number
  // "all interfaces", "localhost only", or the address itself.
  addresses: string[]
}

export interface ListeningPorts {
  listeners: Listener[]
  // Why not everything could be read. If empty, ports not here are not listening.
  gap: string
  // Whether at least one of the files could be read.
  read: boolean
  // Whether it might be readable from another container. false for failures that changing
  // containers does not change, such as lack of permission or cancellation.
  elsewhere: boolean
}

const bytesOf = (hex: string) =>
  Array.from({ length: hex.length / 2 }, (_, at) =>
    Number.parseInt(hex.slice(at * 2, at * 2 + 2), 16),
  )

// Ordered from the low byte in each 32 bits (x86 and arm).
// ponytail: CPUs that order from the high byte (s390x) are read reversed. If needed, branch on the
// Node architecture.
const inOrder = (hex: string) =>
  (hex.match(/.{8}/g) ?? []).flatMap((word) => bytesOf(word).reverse())

const v4Text = (bytes: number[]) => {
  if (bytes.every((byte) => byte === 0)) return "all interfaces"
  return bytes[0] === 127 ? "localhost only" : bytes.join(".")
}

// 0100007F, or IPv6 in 32 digits.
function addressText(hex: string): string {
  const bytes = inOrder(hex)
  if (bytes.length === 4) return v4Text(bytes)
  const mapped =
    bytes.slice(0, 10).every((byte) => byte === 0) &&
    bytes[10] === 255 &&
    bytes[11] === 255
  if (mapped) return v4Text(bytes.slice(12))
  if (bytes.every((byte) => byte === 0)) return "all interfaces (IPv6)"
  if (bytes.slice(0, 15).every((byte) => byte === 0) && bytes[15] === 1)
    return "localhost only (IPv6)"
  const groups = Array.from({ length: 8 }, (_, at) =>
    ((bytes[at * 2] << 8) | bytes[at * 2 + 1]).toString(16),
  ).join(":")
  return normalIp(groups) ?? groups
}

// If listening on both families, the family is not written.
const merged = (addresses: string[]) =>
  addresses.filter(
    (address) =>
      !address.endsWith(" (IPv6)") ||
      !addresses.includes(address.slice(0, -" (IPv6)".length)),
  )

// Reads the output of LISTENING in run.rs. A file that was read ends with "= tcp". A missing tcp6
// file means the kernel has no IPv6, so it is not counted as a gap.
export function readListeningPorts(outcome: RunOutcome): ListeningPorts {
  const failed = measureProblem(outcome, "sh")
  if (failed || outcome.kind !== "finished")
    return {
      listeners: [],
      gap: failed,
      read: false,
      elsewhere:
        outcome.kind === "notStarted"
          ? outcome.noShell
          : outcome.kind === "finished",
    }
  const lines = outcome.stdout.split("\n")
  const ports = new Map<number, Set<string>>()
  for (const line of outcome.truncated ? lines.slice(0, -1) : lines) {
    const found = /^([0-9A-F]{8}|[0-9A-F]{32}):([0-9A-F]{4})$/.exec(line)
    if (!found) continue
    const port = Number.parseInt(found[2], 16)
    const addresses = ports.get(port) ?? new Set()
    ports.set(port, addresses.add(addressText(found[1])))
  }
  const unread = ["tcp", "tcp6"].filter(
    (file) =>
      !lines.includes(`= ${file}`) &&
      !(file === "tcp6" && lines.includes("@ tcp6 missing")),
  )
  return {
    listeners: [...ports]
      .map(([port, addresses]) => ({ port, addresses: merged([...addresses]) }))
      .sort((a, b) => a.port - b.port),
    gap: outcome.truncated
      ? "The list of open ports was too long to read to the end."
      : unread.length > 0
        ? `Could not read ${unread.map((file) => `/proc/net/${file}`).join(" and ")} in this container.`
        : "",
    read: outcome.truncated || lines.some((line) => line.startsWith("= ")),
    elsewhere: !outcome.truncated && unread.length > 0,
  }
}

export interface PortLine {
  key: string
  port: number
  // The declared name and container. Empty if not declared.
  detail: string
  // The result of the check. Empty if not checked.
  state: string
}

// Puts declared ports and undeclared listeners into one list. If not everything could be read, a
// port that is not found is not called "not listening".
export function portLines(
  declared: readonly DeclaredPort[],
  read: ListeningPorts | null,
): PortLine[] {
  const known = new Set(declared.map(({ port }) => port))
  const listening = ({ addresses }: Listener) =>
    `Listening on ${addresses.join(", ")}`
  return [
    ...declared.map(({ container, name, port }) => {
      const found = read?.listeners.find((entry) => entry.port === port)
      return {
        key: `${container}/${port}`,
        port,
        detail: [name, container].filter(Boolean).join(" · "),
        state: !read
          ? ""
          : found
            ? listening(found)
            : read.gap
              ? "Can't check"
              : "Not listening",
      }
    }),
    ...(read?.listeners ?? [])
      .filter(({ port }) => !known.has(port))
      .map((listener) => ({
        key: `listening/${listener.port}`,
        port: listener.port,
        detail: "Not declared",
        state: listening(listener),
      })),
  ]
}
