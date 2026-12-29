import { Elapsed } from "@/adapter/in/components/Elapsed"
import { Loading } from "@/adapter/in/components/Loading"
import { OverviewSection } from "@/adapter/in/components/overview/OverviewSection"
import { StageList } from "@/adapter/in/components/overview/StageList"
import type { OpenRelated } from "@/adapter/in/hooks/useDetailSections"
import type { IssuanceValue } from "@/adapter/in/hooks/useIssuance"
import { plural } from "@/domain/plural"

// At which stage issuance of a cert-manager Certificate is stopped
export function IssuanceSection({
  certificate: { issuer, lastFailureTime, failedAttempts },
  issuerType,
  chain,
  loading,
  readAt,
  error,
  openRelated,
}: Omit<IssuanceValue, "refresh"> & { openRelated: OpenRelated }) {
  return (
    <OverviewSection
      id="issuance"
      title="Issuance"
      readAt={readAt}
      error={error}
      initiallyOpen
    >
      {!chain ? (
        loading && <Loading label="Reading certificate requests…" />
      ) : (
        <>
          <p className="mb-1.5 break-words">
            Issuer: {issuer.kind}/{issuer.name}
            {issuerType === "acme" && " (ACME)"}
          </p>
          {lastFailureTime && (
            <div className="mb-1.5">
              <Elapsed at={lastFailureTime} verb="Last attempt failed" />
              {failedAttempts > 0 && (
                <p>{plural(failedAttempts, "failed attempt")} in a row</p>
              )}
            </div>
          )}
          <StageList label="Issuance" openRelated={openRelated} {...chain} />
        </>
      )}
    </OverviewSection>
  )
}
