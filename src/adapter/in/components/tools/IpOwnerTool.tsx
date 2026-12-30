import { Loading } from "@/adapter/in/components/Loading"
import { SectionTable } from "@/adapter/in/components/overview/SectionTable"
import { RelatedLink } from "@/adapter/in/components/RelatedLink"
import type { OpenRelated } from "@/adapter/in/hooks/useDetailSections"
import type { IpSearch } from "@/adapter/in/hooks/useIpOwner"
import { Button } from "@/adapter/in/ui/button"
import { errorText } from "@/domain/error-text"
import type { IpOwner } from "@/domain/ip-owner"

function Owners({
  title,
  owners,
  openRelated,
}: {
  title: string
  owners: IpOwner[]
  openRelated: OpenRelated
}) {
  return (
    // The name is on the table region. Adding it here too would read two regions with the same
    // name.
    <section className="flex flex-col gap-2">
      <h3 className="font-semibold">{title}</h3>
      <SectionTable
        label={title}
        columns={[
          { name: "Kind", cell: ({ kind }: IpOwner) => kind.kind },
          {
            name: "Name",
            wrap: "wide",
            cell: ({ kind, namespace, name }: IpOwner) => (
              <RelatedLink
                target={{ group: kind.group, kind: kind.kind, namespace, name }}
                openRelated={openRelated}
              >
                {name}
              </RelatedLink>
            ),
          },
          { name: "Namespace", cell: ({ namespace }: IpOwner) => namespace },
          {
            name: "Matched by",
            cell: ({ matched }: IpOwner) => matched.join(", "),
          },
        ]}
        rows={owners}
        rowKey={({ kind, namespace, name }) =>
          `${kind.kind}/${namespace ?? ""}/${name}`
        }
      />
    </section>
  )
}

// The text saying no owner was found. Kinds with a different read range get separate sentences.
function noOwnerText(checked: IpSearch["checked"]): string {
  const kinds = new Map<string, string[]>()
  for (const { kind, only } of checked) {
    const where =
      only.length === 0
        ? ""
        : only.length === 1
          ? ` in namespace ${only[0]}`
          : ` in the ${only.length} namespaces that were read`
    kinds.set(where, [...(kinds.get(where) ?? []), kind])
  }
  return [...kinds]
    .map(([where, names]) => {
      const last = names[names.length - 1]
      const list =
        names.length > 1 ? `${names.slice(0, -1).join(", ")} or ${last}` : last
      return `No ${list}${where} has this IP now.`
    })
    .join(" ")
}

// The Pod, Service or Node that has the IP address now. Finished Pods and kinds that could not be
// checked are shown separately.
export function IpOwnerTool({
  found,
  error,
  loading,
  openRelated,
  onRefresh,
}: {
  // null if the search has not finished
  found: IpSearch | null
  error: string
  loading: boolean
  openRelated: OpenRelated
  onRefresh: () => void
}) {
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-5 overflow-auto p-4 text-sm">
      {error && (
        <p role="alert" className="break-words text-destructive">
          {errorText(error)}
        </p>
      )}
      {loading && (
        <Loading
          label={
            found ? "Checking again…" : "Checking Pods, Services, and Nodes…"
          }
        />
      )}
      {found && (
        <>
          {found.owners.length > 0 ? (
            <Owners
              title="Owners"
              owners={found.owners}
              openRelated={openRelated}
            />
          ) : (
            found.checked.length > 0 && (
              <p role="status">{noOwnerText(found.checked)}</p>
            )
          )}
          {found.finished.length > 0 && (
            <div className="flex flex-col gap-1">
              <Owners
                title="Finished Pods"
                owners={found.finished}
                openRelated={openRelated}
              />
              <p className="text-muted-foreground">
                These Pods have ended. The IP is still in their status, but they
                do not use it anymore.
              </p>
            </div>
          )}
          {found.partly.map((text) => (
            <p key={text} className="text-warning">
              {text}
            </p>
          ))}
          {found.unchecked.map(({ what, reason }) => (
            <p key={what} className="break-words text-warning">
              {`Could not check ${what}: ${reason}`}
            </p>
          ))}
          <p className="text-muted-foreground">
            Pod IPs are reused, so an IP from an old log may have belonged to
            another Pod.
          </p>
        </>
      )}
      {/* Allow retrying even when no search ever finished */}
      {(found || error) && (
        <Button
          variant="outline"
          size="sm"
          className="self-start"
          disabled={loading}
          focusableWhenDisabled
          onClick={onRefresh}
        >
          Check again
        </Button>
      )}
    </div>
  )
}
