import { Elapsed } from "@/adapter/in/components/Elapsed"
import { Loading } from "@/adapter/in/components/Loading"
import { OverviewSection } from "@/adapter/in/components/overview/OverviewSection"
import { SectionTable } from "@/adapter/in/components/overview/SectionTable"
import { RelatedLink } from "@/adapter/in/components/RelatedLink"
import type { useCrdVersions } from "@/adapter/in/hooks/useCrdVersions"
import type { OpenRelated } from "@/adapter/in/hooks/useDetailSections"
import { Button } from "@/adapter/in/ui/button"
import type { CrdVersion, Writer } from "@/domain/crd-versions"
import { errorText } from "@/domain/error-text"
import { plural } from "@/domain/plural"
import { cappedNote } from "@/domain/read-note"

type CrdVersions = NonNullable<ReturnType<typeof useCrdVersions>>

const yes = (value: boolean) => (value ? "Yes" : "No")

// The status of CRD versions and the writer that last wrote each version
export function CrdVersionsSection({
  versions,
  kind,
  writers,
  readAt,
  loading,
  error,
  find,
  openRelated,
}: CrdVersions & { openRelated: OpenRelated }) {
  return (
    <OverviewSection
      id="crd-versions"
      title="Versions"
      summary={plural(versions.length, "version")}
      readAt={readAt}
      initiallyOpen
    >
      <SectionTable
        label="Versions"
        columns={[
          { name: "Version", cell: ({ name }: CrdVersion) => name },
          { name: "Served", cell: ({ served }: CrdVersion) => yes(served) },
          { name: "Storage", cell: ({ storage }: CrdVersion) => yes(storage) },
          {
            name: "Deprecated",
            wrap: "narrow",
            cell: ({ deprecated, warning }: CrdVersion) =>
              deprecated ? (
                <span className="text-warning">
                  {warning ? `Yes: ${warning}` : "Yes"}
                </span>
              ) : (
                "No"
              ),
          },
          {
            name: "In storedVersions",
            cell: ({ stored }: CrdVersion) => yes(stored),
          },
        ]}
        rows={versions}
        rowKey={({ name }) => name}
      />
      {kind && (
        <div className="mt-3 flex flex-col items-start gap-2">
          <Button
            variant="outline"
            size="sm"
            disabled={loading}
            focusableWhenDisabled
            onClick={find}
          >
            Find writers
          </Button>
          {loading && <Loading label={`Reading ${kind.kind} resources…`} />}
          {error && (
            <p role="alert" className="break-words text-destructive">
              {errorText(error)}
            </p>
          )}
          {writers && (
            <>
              <p className="text-muted-foreground">
                The last write by each manager, from the past writes kept in
                managedFields. A manager may no longer use that version, and
                clients that only read are not shown.
              </p>
              {writers.cut !== null && (
                <p className="text-warning">
                  {cappedNote(`${kind.kind} resources`, writers.cut)}
                </p>
              )}
              {writers.writers.length === 0 ? (
                <p>
                  {writers.total === 0
                    ? `No ${kind.kind} resource was found.`
                    : "No write record in the resources that were read."}
                </p>
              ) : (
                <div className="w-full min-w-0">
                  <SectionTable
                    label="Last writers"
                    columns={[
                      {
                        name: "Manager",
                        wrap: "wide",
                        cell: ({ manager, subresource }: Writer) =>
                          subresource ? `${manager} (${subresource})` : manager,
                      },
                      {
                        name: "Last wrote with",
                        cell: ({ version }: Writer) => version,
                      },
                      {
                        name: "Resources",
                        cell: ({ resources }: Writer) =>
                          resources.length.toLocaleString("en-US"),
                      },
                      {
                        name: "Last write",
                        cell: ({ last }: Writer) =>
                          last ? <Elapsed at={last} /> : "Not recorded",
                      },
                    ]}
                    rows={writers.writers}
                    rowKey={({ version, manager, subresource }) =>
                      JSON.stringify([version, manager, subresource])
                    }
                    detail={({ resources }) => (
                      <ul className="space-y-0.5">
                        {/* ponytail: at most 40 are listed on one line. The rest are only
                            counted. */}
                        {resources.slice(0, 40).map(({ namespace, name }) => (
                          <li key={`${namespace ?? ""}/${name}`}>
                            <RelatedLink
                              target={{
                                group: kind.group,
                                kind: kind.kind,
                                namespace,
                                name,
                              }}
                              openRelated={openRelated}
                            >
                              {namespace ? `${namespace}/${name}` : name}
                            </RelatedLink>
                          </li>
                        ))}
                        {resources.length > 40 && (
                          <li className="text-muted-foreground">
                            {`and ${(resources.length - 40).toLocaleString("en-US")} more`}
                          </li>
                        )}
                      </ul>
                    )}
                  />
                </div>
              )}
              {writers.unrecorded > 0 && (
                <p className="text-muted-foreground">
                  {`No write record: ${plural(writers.unrecorded, "resource")}.`}
                </p>
              )}
            </>
          )}
        </div>
      )}
    </OverviewSection>
  )
}
