import { OpenLink } from "@/adapter/in/components/OpenLink"
import type { OpenPermissions } from "@/adapter/in/hooks/useDetailSections"
import { groupNote, type RbacSubject, subjectLabel } from "@/domain/rbac"

// An RBAC subject. Pressing it opens that subject's permissions.
export function SubjectLink({
  subject,
  openPermissions,
  children = subjectLabel(subject),
}: {
  subject: RbacSubject
  openPermissions: OpenPermissions
  children?: string
}) {
  const open = openPermissions(subject)
  const note = groupNote(subject)
  return (
    <>
      {open ? (
        <OpenLink
          label={`Show permissions of ${subjectLabel(subject)}`}
          open={open}
        >
          {children}
        </OpenLink>
      ) : (
        children
      )}
      {note && <div className="text-muted-foreground">{note}</div>}
    </>
  )
}
