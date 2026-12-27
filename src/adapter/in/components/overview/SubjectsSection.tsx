import { OverviewSection } from "@/adapter/in/components/overview/OverviewSection"
import { SectionTable } from "@/adapter/in/components/overview/SectionTable"
import { RelatedLink } from "@/adapter/in/components/RelatedLink"
import { SubjectLink } from "@/adapter/in/components/rbac/SubjectLink"
import type {
  OpenPermissions,
  OpenRelated,
} from "@/adapter/in/hooks/useDetailSections"
import {
  bindingLabel,
  type RbacBinding,
  type RbacSubject,
  roleTarget,
  subjectLabel,
} from "@/domain/rbac"

// Which Role a Binding grants to whom. Pressing a subject opens that subject's permissions.
export function SubjectsSection({
  binding,
  openRelated,
  openPermissions,
}: {
  binding: RbacBinding
  openRelated: OpenRelated
  openPermissions: OpenPermissions
}) {
  const { role, namespace, subjects } = binding
  return (
    <OverviewSection
      id="subjects"
      title="Subjects"
      count={String(subjects.length)}
      initiallyOpen
    >
      <p className="mb-1.5">
        Grants{" "}
        <RelatedLink target={roleTarget(binding)} openRelated={openRelated}>
          {bindingLabel(role)}
        </RelatedLink>{" "}
        {namespace === null ? "cluster-wide" : `in namespace ${namespace}`}.
      </p>
      {subjects.length === 0 ? (
        <p>No subjects. This binding grants nothing.</p>
      ) : (
        <SectionTable
          label="Subjects"
          columns={[
            {
              name: "Name",
              cell: (subject: RbacSubject) => (
                <SubjectLink
                  subject={subject}
                  openPermissions={openPermissions}
                >
                  {subject.name}
                </SubjectLink>
              ),
              wrap: "wide",
              sortValue: ({ name }) => name,
            },
            {
              name: "Kind",
              cell: ({ kind }) => kind,
              sortValue: ({ kind }) => kind,
            },
            {
              name: "Namespace",
              cell: (subject) =>
                subject.kind === "ServiceAccount" ? subject.namespace : "—",
            },
          ]}
          rows={subjects}
          rowKey={(subject, at) => `${at}:${subjectLabel(subject)}`}
        />
      )}
    </OverviewSection>
  )
}
