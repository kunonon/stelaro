import { Loading } from "@/adapter/in/components/Loading"
import { OverviewSection } from "@/adapter/in/components/overview/OverviewSection"
import { SectionTable } from "@/adapter/in/components/overview/SectionTable"
import { RelatedLink } from "@/adapter/in/components/RelatedLink"
import { SubjectList } from "@/adapter/in/components/rbac/SubjectList"
import type {
  OpenPermissions,
  OpenRelated,
} from "@/adapter/in/hooks/useDetailSections"
import type { BoundToValue } from "@/adapter/in/hooks/useRbac"
import {
  bindingLabel,
  bindingTarget,
  RBAC_GROUP,
  type RbacBinding,
  scopeText,
} from "@/domain/rbac"

// The Bindings referring to a Role or ClusterRole and their subjects. Groups are shown as groups,
// without counting members.
export function BoundToSection({
  found,
  gaps,
  loading,
  readAt,
  openRelated,
  openPermissions,
}: Omit<BoundToValue, "refresh"> & {
  openRelated: OpenRelated
  openPermissions: OpenPermissions
}) {
  const bindings = found?.bindings ?? []
  const incomplete = gaps.length > 0
  // None found, and some Bindings were not read. It cannot be said to be unused.
  const unknown = found?.partial === true && bindings.length === 0
  return (
    <OverviewSection
      id="bound-to"
      title="Bound to"
      count={
        bindings.length > 0
          ? `${bindings.length}${incomplete ? ", incomplete" : ""}`
          : incomplete && !unknown
            ? "incomplete"
            : undefined
      }
      problem={unknown ? "Could not read bindings" : undefined}
      readAt={readAt}
      initiallyOpen
    >
      {!found && loading && <Loading label="Reading bindings…" />}
      {found && (
        <>
          {found.aggregated.length > 0 && (
            <p className="mb-1.5">
              Aggregated into:{" "}
              {found.aggregated.map((name, at) => (
                <span key={name}>
                  {at > 0 && ", "}
                  <RelatedLink
                    target={{
                      group: RBAC_GROUP,
                      kind: "ClusterRole",
                      namespace: null,
                      name,
                    }}
                    openRelated={openRelated}
                  >
                    {name}
                  </RelatedLink>
                </span>
              ))}
              . Subjects bound to{" "}
              {found.aggregated.length === 1
                ? "that ClusterRole"
                : "those ClusterRoles"}{" "}
              also get these rules.
            </p>
          )}
          {bindings.length > 0 ? (
            <SectionTable
              label="Bound to"
              columns={[
                {
                  name: "Binding",
                  cell: (binding: RbacBinding) => (
                    <div className="min-w-44">
                      <RelatedLink
                        target={bindingTarget(binding)}
                        openRelated={openRelated}
                      >
                        {bindingLabel(binding)}
                      </RelatedLink>
                    </div>
                  ),
                  wrap: "narrow",
                },
                {
                  name: "Subjects",
                  cell: ({ subjects }) => (
                    <SubjectList
                      subjects={subjects}
                      openPermissions={openPermissions}
                    />
                  ),
                  wrap: "narrow",
                },
                {
                  name: "Scope",
                  cell: ({ namespace }) => (
                    <div className="min-w-28">{scopeText(namespace)}</div>
                  ),
                  wrap: "narrow",
                },
              ]}
              rows={bindings}
              rowKey={({ kind, namespace, name }) =>
                `${kind}/${namespace}/${name}`
              }
            />
          ) : unknown ? (
            <p>
              Could not read bindings, so it is not known whether this role is
              used.
            </p>
          ) : (
            // Do not say it is unused
            <p>No bindings in the range that was read refer to this role.</p>
          )}
        </>
      )}
      <div role="status" className="break-words text-muted-foreground">
        {gaps.map((gap) => (
          <p key={gap} className="mt-1.5">
            {gap}
          </p>
        ))}
      </div>
    </OverviewSection>
  )
}
