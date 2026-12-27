import { Loading } from "@/adapter/in/components/Loading"
import {
  type SectionColumn,
  SectionTable,
} from "@/adapter/in/components/overview/SectionTable"
import { RelatedLink } from "@/adapter/in/components/RelatedLink"
import { GrantedBy } from "@/adapter/in/components/rbac/GrantedBy"
import { RbacBlock, RbacFrame } from "@/adapter/in/components/rbac/RbacFrame"
import { SubjectLink } from "@/adapter/in/components/rbac/SubjectLink"
import { SubjectList } from "@/adapter/in/components/rbac/SubjectList"
import type {
  OpenPermissions,
  OpenRelated,
} from "@/adapter/in/hooks/useDetailSections"
import type { SecretAccessValue } from "@/adapter/in/hooks/useRbac"
import {
  type AccessLine,
  type RbacBinding,
  type SecretPod,
  scopeText,
} from "@/domain/rbac"
import { whereText } from "@/domain/references"

// Who can get at Secret contents, listed per path. Secret values are not read.
export function AccessView({
  access,
  namespace,
  pods,
  podsNote,
  podsLoading,
  gaps,
  loading,
  readAt,
  openRelated,
  openPermissions,
}: Omit<SecretAccessValue, "refresh"> & {
  openRelated: OpenRelated
  openPermissions: OpenPermissions
}) {
  const incomplete = gaps.length > 0
  const readable = (pods ?? []).some(({ readable }) => readable)
  const columns: SectionColumn<AccessLine>[] = [
    {
      name: "Subject",
      cell: ({ subject }) => (
        <div className="min-w-44">
          <SubjectLink subject={subject} openPermissions={openPermissions} />
        </div>
      ),
      wrap: "narrow",
    },
    {
      name: "Allowed",
      cell: ({ how }) => (
        <div className="min-w-40">
          {how.map((line) => (
            <div key={line}>{line}</div>
          ))}
        </div>
      ),
      wrap: "narrow",
    },
    {
      name: "Granted by",
      cell: ({ binding }) => (
        <>
          <GrantedBy binding={binding} openRelated={openRelated} />
          <div className="text-muted-foreground">
            {scopeText(binding.namespace)}
          </div>
        </>
      ),
      wrap: "narrow",
    },
  ]
  const unresolvedColumns: SectionColumn<RbacBinding>[] = [
    {
      name: "Subjects",
      cell: ({ subjects }) => (
        <SubjectList subjects={subjects} openPermissions={openPermissions} />
      ),
      wrap: "narrow",
    },
    {
      name: "Binding and role",
      cell: (binding) => (
        <>
          <GrantedBy binding={binding} openRelated={openRelated} />
          <div className="text-muted-foreground">
            {scopeText(binding.namespace)}
          </div>
        </>
      ),
      wrap: "narrow",
    },
  ]
  const podColumns: SectionColumn<SecretPod>[] = [
    {
      name: "Pod",
      cell: ({ name, note }) => (
        <div className="min-w-44">
          <RelatedLink
            target={{ group: "", kind: "Pod", namespace, name }}
            openRelated={openRelated}
          >
            {name}
          </RelatedLink>
          {note && <div className="text-muted-foreground">{note}</div>}
        </div>
      ),
      wrap: "narrow",
    },
    { name: "Where", cell: ({ uses }) => whereText(uses), wrap: "wide" },
  ]
  const subjects = (label: string, lines: readonly AccessLine[]) =>
    lines.length > 0 ? (
      <SectionTable
        label={label}
        columns={columns}
        rows={lines}
        rowKey={(_, index) => String(index)}
      />
    ) : (
      <p>
        {incomplete ? "None found in what could be read." : "None in RBAC."}
      </p>
    )
  return (
    <RbacFrame
      note="Only RBAC is evaluated. Other authorizers may allow more."
      gaps={gaps}
      loading={loading}
      ready={access !== null}
      readAt={readAt}
    >
      {access && (
        <>
          <RbacBlock title="Can read this Secret" incomplete={incomplete}>
            {subjects("Can read this Secret", access.read)}
          </RbacBlock>
          <RbacBlock
            title="Can create pods in this namespace"
            incomplete={incomplete}
          >
            {subjects("Can create pods in this namespace", access.create)}
          </RbacBlock>
          <RbacBlock
            title="Can exec into pods that use it"
            incomplete={incomplete || podsNote !== ""}
          >
            {readable ? (
              subjects("Can exec into pods that use it", access.exec)
            ) : pods ? (
              <p>
                {podsNote
                  ? "No pod with this Secret was found in what could be read."
                  : "No pod gives this Secret to a container."}
              </p>
            ) : (
              podsLoading && <Loading label="Reading Pods…" />
            )}
          </RbacBlock>
          {access.unresolved.length > 0 && (
            <RbacBlock title="Bindings without rules" incomplete={false}>
              <p className="mb-1.5">
                The roles could not be read, so what these subjects can do is
                not known.
              </p>
              <SectionTable
                label="Bindings without rules"
                columns={unresolvedColumns}
                rows={access.unresolved}
                rowKey={({ kind, name }) => `${kind}/${name}`}
              />
            </RbacBlock>
          )}
          <RbacBlock title="Pods that use it" incomplete={podsNote !== ""}>
            {podsNote && (
              <p className="mb-1.5 text-muted-foreground">{podsNote}</p>
            )}
            {pods && pods.length > 0 ? (
              <SectionTable
                label="Pods that use it"
                columns={podColumns}
                rows={pods}
                rowKey={({ name }) => name}
              />
            ) : pods ? (
              <p>
                {podsNote
                  ? "None found in what could be read."
                  : "None. Finished pods are not counted."}
              </p>
            ) : (
              podsLoading && <Loading label="Reading Pods…" />
            )}
          </RbacBlock>
          <p className="text-muted-foreground">
            Not counted: nodes and kubelets, impersonation, changes to roles and
            bindings (including bind and escalate), ServiceAccount token
            requests, attach and ephemeral containers, the unconditional access
            of system:masters, controllers that read Secrets or create pods for
            others, and authorizers other than RBAC.
          </p>
        </>
      )}
    </RbacFrame>
  )
}
