import {
  type SectionColumn,
  SectionTable,
} from "@/adapter/in/components/overview/SectionTable"
import { RelatedLink } from "@/adapter/in/components/RelatedLink"
import { GrantedBy } from "@/adapter/in/components/rbac/GrantedBy"
import { RbacBlock, RbacFrame } from "@/adapter/in/components/rbac/RbacFrame"
import type { OpenRelated } from "@/adapter/in/hooks/useDetailSections"
import type { PermissionsValue } from "@/adapter/in/hooks/useRbac"
import {
  bindingLabel,
  bindingTarget,
  type PermissionLine,
  type RbacGrant,
  type RbacSubject,
  type SensitiveLine,
  scopeText,
  subjectLabel,
} from "@/domain/rbac"

const grantKey = (_: unknown, index: number) => String(index)

// The range not included, per subject kind
const SCOPE_NOTES: Record<RbacSubject["kind"], string> = {
  ServiceAccount: "",
  User: "Groups of this user are not known, so permissions granted to groups are not listed.",
  Group:
    "Members can have more permissions than this group gives. The members are not known.",
}

// What one subject is allowed by RBAC. Used on the Permissions tab of a ServiceAccount and the work
// screen of a User or Group.
export function PermissionsView({
  subject,
  permissions,
  gaps,
  loading,
  readAt,
  onRefresh,
  openRelated,
}: Omit<PermissionsValue, "refresh"> & {
  onRefresh?: () => void
  openRelated: OpenRelated
}) {
  const incomplete = gaps.length > 0
  const grantedBy: SectionColumn<RbacGrant> = {
    name: "Granted by",
    cell: ({ binding, subject: via }) => (
      <GrantedBy
        binding={binding}
        via={via.kind === subject.kind ? undefined : subjectLabel(via)}
        openRelated={openRelated}
      />
    ),
    wrap: "narrow",
  }
  const names: SectionColumn<{ names: string }> = {
    name: "Names",
    cell: ({ names }) => <div className="min-w-24">{names}</div>,
    wrap: "narrow",
  }
  const sensitive: SectionColumn<SensitiveLine>[] = [
    {
      name: "Permission",
      cell: ({ what, binding }) => (
        <div className="min-w-32">
          {what}
          <div className="text-muted-foreground">
            {scopeText(binding.namespace)}
          </div>
        </div>
      ),
      wrap: "narrow",
    },
    {
      name: "Allowed",
      cell: ({ operations }) => (
        <div className="min-w-48">
          {operations.map((line) => (
            <div key={line}>{line}</div>
          ))}
        </div>
      ),
      wrap: "narrow",
    },
    names,
    grantedBy,
  ]
  const rules: SectionColumn<PermissionLine>[] = [
    {
      name: "Resources",
      cell: ({ resources, note }) => (
        <div className="min-w-48">
          {resources}
          {note && <div className="text-muted-foreground">{note}</div>}
        </div>
      ),
      wrap: "narrow",
    },
    {
      name: "Verbs",
      cell: ({ verbs }) => <div className="min-w-28">{verbs}</div>,
      wrap: "narrow",
    },
    names,
    grantedBy,
  ]
  const note = SCOPE_NOTES[subject.kind]
  return (
    <RbacFrame
      note="Only RBAC is evaluated. Other authorizers may allow more."
      gaps={gaps}
      loading={loading}
      ready={permissions !== null}
      readAt={readAt}
      onRefresh={onRefresh}
    >
      {note && <p>{note}</p>}
      {permissions && (
        <>
          {permissions.sensitive.length > 0 && (
            <RbacBlock title="Sensitive" incomplete={incomplete}>
              <SectionTable
                label="Sensitive permissions"
                columns={sensitive}
                rows={permissions.sensitive}
                rowKey={grantKey}
              />
            </RbacBlock>
          )}
          {permissions.scopes.map(({ namespace, lines }) => (
            <RbacBlock
              key={namespace ?? ""}
              title={scopeText(namespace)}
              incomplete={incomplete}
            >
              <SectionTable
                label={`Permissions: ${scopeText(namespace)}`}
                columns={rules}
                rows={lines}
                rowKey={grantKey}
              />
            </RbacBlock>
          ))}
          {permissions.scopes.length === 0 && (
            <p>
              {incomplete
                ? "No permissions found in what could be read."
                : "No permissions are granted by RBAC."}
            </p>
          )}
          {permissions.unresolved.length > 0 && (
            <RbacBlock title="Bindings without rules" incomplete={false}>
              {permissions.unresolved.map(({ binding, note }) => (
                <p key={`${binding.namespace}/${binding.kind}/${binding.name}`}>
                  <RelatedLink
                    target={bindingTarget(binding)}
                    openRelated={openRelated}
                  >
                    {bindingLabel(binding)}
                  </RelatedLink>
                  {` (${scopeText(binding.namespace)}) refers to ${bindingLabel(binding.role)}. ${note}`}
                </p>
              ))}
            </RbacBlock>
          )}
        </>
      )}
    </RbacFrame>
  )
}
