// A URL template registered by the user that opens an external page. {namespace}, {name} and
// {label:key} become the values of the resource being viewed. So that values (labels can be set by
// anyone who can write to the cluster) cannot change the destination server, they cannot be written
// in the host part, and every value is URL-encoded.
import { webUrl } from "@/domain/link"
import { RESOURCE_KINDS } from "@/domain/resource"
import type { SavedLink } from "@/domain/settings"

export interface LinkValues {
  // Null for resources without a namespace.
  namespace: string | null
  name: string
  labels: Readonly<Record<string, unknown>>
}

const PLACEHOLDER = /\{(namespace|name|label:[^{}]+)\}/g

const hostOf = (url: string) => new URL(url).host

// Why the template cannot be registered. Null if it can.
export function templateProblem(template: string): string | null {
  const scheme = /^https?:\/\//i.exec(template)
  if (!scheme) return "Enter a URL that starts with http:// or https://."
  const authority = template.slice(scheme[0].length).split(/[/?#\\]/)[0]
  if (authority === "") return "The URL has no host."
  if (authority.includes("{"))
    return "Placeholders can't be used in the host part of the URL."
  if (authority.includes("@"))
    return "Remove the user name and password from the URL."
  const plain = template.replace(PLACEHOLDER, "x")
  if (/[{}]/.test(plain))
    return "Only {namespace}, {name}, and {label:key} can be used."
  return webUrl(plain) === null ? "This is not a valid URL." : null
}

// Fills the template. When it cannot be filled for lack of values, returns what is missing. A
// template that cannot be registered (hand-edited settings) is not filled and the reason is
// returned.
export function fillTemplate(
  template: string,
  values: LinkValues,
): { url: string } | { problem: string } {
  const problem = templateProblem(template)
  if (problem) return { problem }
  let missing = ""
  const filled = template.replace(PLACEHOLDER, (_, placeholder: string) => {
    const label = placeholder.startsWith("label:")
      ? placeholder.slice("label:".length)
      : null
    const value =
      label !== null
        ? Object.getOwnPropertyDescriptor(values.labels, label)?.value
        : placeholder === "name"
          ? values.name
          : values.namespace
    if (typeof value !== "string" || value === "") {
      missing ||= label !== null ? `No label ${label}` : `No ${placeholder}`
      return ""
    }
    return encodeURIComponent(value)
  })
  if (missing) return { problem: missing }
  const url = webUrl(filled)
  // Confirms that, after filling, it still points to the same server as the template.
  return url !== null &&
    hostOf(url) === hostOf(template.replace(PLACEHOLDER, "x"))
    ? { url }
    : { problem: "The values would change where the link goes" }
}

// Whether the link is shown for this target. kinds are "group/kind" (core is "/Pod"), contexts are
// context names. An empty array means "all".
export const linkApplies = (
  link: Pick<SavedLink, "kinds" | "contexts">,
  kind: { group: string; kind: string },
  context: string,
) =>
  (link.kinds.length === 0 ||
    link.kinds.includes(`${kind.group}/${kind.kind}`)) &&
  (link.contexts.length === 0 || link.contexts.includes(context))

// Turns a kind name written by the user into "group/kind". Built-in kinds may be given by kind
// alone, plural or lowercase. Null if it cannot be decided. Link targets are chosen by exact match,
// so forms that can never match (v1/Pod, a lowercase kind) are refused too.
export function linkKindOf(written: string): string | null {
  // The name of the core group is empty in the API.
  const parts = written
    .toLowerCase()
    .replace(/^core\//, "/")
    .split("/")
  const name = parts[parts.length - 1]
  const found = RESOURCE_KINDS.find(
    ({ group, kind, plural }) =>
      (kind.toLowerCase() === name || plural === name) &&
      (parts.length === 1 || (parts.length === 2 && group === parts[0])),
  )
  if (found) return `${found.group}/${found.kind}`
  return /^[^/\s]*\/[A-Z][^/\s]*$/.test(written) &&
    !/^(core|v\d+((alpha|beta)\d+)?)\//.test(written)
    ? written
    : null
}
