// Reads the API server's Forbidden sentences that appear in application logs and the like.
import type { AccessQuestion } from "@/domain/access"
import { type RbacSubject, subjectOf } from "@/domain/rbac"

export interface ForbiddenMessage {
  subject: RbacSubject
  question: AccessQuestion
  // Whether there are other sentences with different content.
  more: boolean
}

// The fixed sentence used when API server authorization rejects.
const MESSAGE =
  /(?:(?:^|[\s:])\S+ "(?<name>[^"]+)" is forbidden: )?User "(?<user>[^"]*)" cannot (?<verb>[\w*-]+) resource "(?<resource>[^"]+)" in API group "(?<group>[^"]*)"(?: in the namespace "(?<namespace>[^"]+)"| at the cluster scope)/g

// Whether it is a reason sentence for rejection due to missing permission. Used to separate
// failures that checking the aggregated APIs cannot answer.
export const isRefusalText = (text: string): boolean =>
  parseForbidden(text) !== null || /User "[^"]*" cannot get path "/.test(text)

// Null if unreadable. Logs often embed it in JSON, with \ on the quotes.
export function parseForbidden(text: string): ForbiddenMessage | null {
  const found = [
    ...text
      .replace(/\\+"/g, '"')
      // Line wrapping, and line breaks in the middle of selected text.
      .replace(/\s+/g, " ")
      .matchAll(MESSAGE),
  ].flatMap(({ groups = {} }) => {
    const { name, user, verb, group, namespace } = groups
    const [resource, ...rest] = groups.resource.split("/")
    // A user without a name is an unauthenticated request.
    const subject = subjectOf(
      { kind: "User", name: user || "system:anonymous" },
      null,
    )
    return subject
      ? [
          {
            subject,
            question: {
              verb,
              group,
              resource,
              ...(rest.length > 0 && { subresource: rest.join("/") }),
              ...(name && { name }),
              namespace: namespace ?? null,
            },
          },
        ]
      : []
  })
  const [first] = found
  return first
    ? {
        ...first,
        more: new Set(found.map((entry) => JSON.stringify(entry))).size > 1,
      }
    : null
}
