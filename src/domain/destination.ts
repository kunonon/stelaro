import { normalIp } from "@/domain/ip-owner"

// A pasted destination or URL. Credentials, query and fragment are discarded as soon as it is read
// (they are neither shown in the UI nor recorded).
export interface Destination {
  // Empty if not written.
  scheme: string
  // A lowercase name, or an IP in the normalIp form.
  host: string
  // Null if not written.
  port: number | null
  // Empty if not written.
  path: string
}

// Schemes for which the Service port can be omitted.
export const DEFAULT_PORTS: Record<string, number> = {
  http: 80,
  ws: 80,
  https: 443,
  wss: 443,
}

export const portOfDestination = ({ scheme, port }: Destination) =>
  port ??
  (Object.keys(DEFAULT_PORTS).includes(scheme) ? DEFAULT_PORTS[scheme] : null)

const UNREADABLE =
  "Enter one address, such as http://api:8080 or api.shop:5432."
const UNCLEAR_AT =
  "The @ after the port may end a user name and password. Remove them, or write an @ in the path as %40."

// Returns the reason in problem if it cannot be read. The pasted text may contain credentials, so
// it is not included in the reason.
export function parseDestination(
  written: string,
): { destination: Destination } | { problem: string } {
  const problem = { problem: UNREADABLE }
  const text = written.trim()
  const url = /^(?:([a-z][a-z0-9+.:-]*):)?\/\/(.*)$/is.exec(text)
  const scheme = url?.[1] ?? ""
  const rest = url?.[2] ?? text
  const [authority] = rest.split(/[/?#]/, 1)
  const after = rest.slice(authority.length)
  const path = after.startsWith("/") ? after.split(/[?#]/, 1)[0] : ""
  // In a destination where a / inside the password is not encoded, the credentials remain in path.
  if (after.includes("@") && !/^(https?)?$/i.test(scheme)) return problem
  if (/\s/.test(text) || (authority === "" && path === "")) return problem
  const place = authority.slice(authority.lastIndexOf("@") + 1)
  const bare = normalIp(place)
  // A form where the start of the password looks like a port, as in http://user:12/secret@shop,
  // cannot be told apart from an @ in the path. An @ in a "name=value" after ? or # is read as part
  // of the query.
  if (/:\d+$/.test(place) && !bare && /^[^?#]*([?#][^=]*)?@/.test(after))
    return { problem: UNCLEAR_AT }
  const [, bracketed, name = "", digits] =
    /^(?:\[([^\]]*)\]|([^:[\]]*))(?::(\d+))?$/.exec(place) ?? []
  const host =
    bare ??
    (bracketed === undefined
      ? /^[a-z0-9_]([a-z0-9._-]*[a-z0-9_.])?$/i.test(name)
        ? (normalIp(name) ?? name.toLowerCase())
        : null
      : normalIp(bracketed))
  const port = bare || digits === undefined ? null : Number(digits)
  if (host === null || (port !== null && (port < 1 || port > 65535)))
    return problem
  return {
    destination: { scheme: scheme.toLowerCase(), host, port, path },
  }
}

// The destination text after discarding. path is kept only on the screen for choosing a route.
export const destinationText = (
  { scheme, host, port, path }: Destination,
  withPath: boolean,
): string =>
  `${scheme && `${scheme}://`}${host.includes(":") ? `[${host}]` : host}${port === null ? "" : `:${port}`}${withPath ? path : ""}`
