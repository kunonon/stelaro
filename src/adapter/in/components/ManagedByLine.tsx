import { LinkedLine } from "@/adapter/in/components/LinkedLine"
import type { OpenRelated } from "@/adapter/in/hooks/useDetailSections"
import type { ManagedBySection } from "@/adapter/in/hooks/useManagedBy"
import { CHECKING_MANAGERS } from "@/domain/managed-by"

// One line above the editor naming who may revert the change. Nothing if there is no one (do not
// write that it is unmanaged).
export function ManagedByLine({
  checking,
  summary,
  openRelated,
}: Pick<ManagedBySection, "checking" | "summary"> & {
  openRelated?: OpenRelated
}) {
  if (!checking && !summary) return null
  return (
    <p className="border-b px-3 py-1.5 text-sm break-words text-muted-foreground">
      {summary && <LinkedLine line={summary} openRelated={openRelated} />}
      {checking && (summary ? ` · ${CHECKING_MANAGERS}` : CHECKING_MANAGERS)}
    </p>
  )
}
