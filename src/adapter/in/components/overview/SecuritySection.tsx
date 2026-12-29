import type { ReactNode } from "react"
import { JumpButton } from "@/adapter/in/components/overview/JumpButton"
import { OverviewSection } from "@/adapter/in/components/overview/OverviewSection"
import { RelatedLink } from "@/adapter/in/components/RelatedLink"
import type {
  OpenPermissions,
  OpenRelated,
} from "@/adapter/in/hooks/useDetailSections"
import { type PodSecurity, securitySummary } from "@/domain/pod-security"
import { whereText } from "@/domain/references"

function Item({ label, children }: { label: string; children: ReactNode }) {
  return (
    <>
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="min-w-0 break-words">{children}</dd>
    </>
  )
}

// Permissions, Secrets and node-touching settings given to a Pod. No overall verdict is given.
export function SecuritySection({
  security,
  namespace,
  showOnMap,
  openRelated,
  openPermissions,
}: {
  security: PodSecurity
  namespace: string
  // Goes to the map and selects this Pod
  showOnMap: () => void
  openRelated: OpenRelated
  openPermissions: OpenPermissions
}) {
  const { tokens, serviceAccount, secrets, settings } = security
  const showPermissions = openPermissions({
    kind: "ServiceAccount",
    namespace,
    name: serviceAccount,
  })
  return (
    <OverviewSection
      id="security"
      title="Security"
      summary={securitySummary(security)}
    >
      <dl className="grid grid-cols-[minmax(8rem,max-content)_1fr] gap-x-4 gap-y-1.5">
        <Item label="API token">
          {tokens.length === 0
            ? "No ServiceAccount token volume."
            : tokens.map(({ volume, audience, containers }, at) => (
                <div key={`${volume}/${audience}/${String(at)}`}>
                  {containers.length > 0
                    ? `Mounted in ${containers.join(", ")}`
                    : "Not mounted in any container"}
                  <span className="text-muted-foreground">
                    {` (volume ${volume}${audience ? `, audience ${audience}, not the default API audience` : ""})`}
                  </span>
                </div>
              ))}
        </Item>
        <Item label="Service account">
          <span className="inline-flex flex-wrap items-center gap-x-3 gap-y-1">
            {serviceAccount}
            {showPermissions && (
              <JumpButton onClick={showPermissions}>
                Show permissions
              </JumpButton>
            )}
          </span>
        </Item>
        <Item label="Secrets">
          {secrets.length === 0
            ? "None given to this Pod."
            : secrets.map(({ name, uses }) => (
                <div key={name}>
                  <RelatedLink
                    target={{ group: "", kind: "Secret", namespace, name }}
                    openRelated={openRelated}
                  >
                    {name}
                  </RelatedLink>
                  <span className="text-muted-foreground">
                    {` (${whereText(uses)})`}
                  </span>
                </div>
              ))}
        </Item>
        <Item label="Flagged settings">
          {settings.length === 0
            ? "None found. Image tags and plain-text values are checked in the YAML tab."
            : settings.map(({ message, where }, at) => (
                <div key={`${message}/${where}/${String(at)}`}>
                  {message}
                  {where && (
                    <span className="text-muted-foreground">
                      {` (${where})`}
                    </span>
                  )}
                </div>
              ))}
        </Item>
        <Item label="Network">
          <span className="inline-flex flex-wrap items-center gap-x-3 gap-y-1">
            Allowed traffic is shown on the Cluster Map.
            <JumpButton onClick={showOnMap}>Show on map</JumpButton>
          </span>
        </Item>
      </dl>
    </OverviewSection>
  )
}
