import { SubjectLink } from "@/adapter/in/components/rbac/SubjectLink"
import type { OpenPermissions } from "@/adapter/in/hooks/useDetailSections"
import { type RbacSubject, subjectLabel } from "@/domain/rbac"

// The subjects of one Binding, listed in a table cell
export function SubjectList({
  subjects,
  openPermissions,
}: {
  subjects: readonly RbacSubject[]
  openPermissions: OpenPermissions
}) {
  if (subjects.length === 0) return "No subjects"
  return (
    <div className="min-w-48">
      {subjects.map((subject, at) => (
        // The same subject can be written twice
        <div key={`${String(at)}:${subjectLabel(subject)}`}>
          <SubjectLink subject={subject} openPermissions={openPermissions} />
        </div>
      ))}
    </div>
  )
}
