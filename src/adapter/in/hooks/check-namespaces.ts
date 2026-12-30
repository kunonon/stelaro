import { sendAlways } from "@/adapter/in/hooks/held-refusals"
import { settleLimited } from "@/adapter/in/hooks/read-scoped"
import { errorMessage } from "@/domain/error-text"
import { NAMESPACE_KIND } from "@/domain/resource"
import type { ClusterApi } from "@/port/cluster-api"

export interface NamespaceCheck {
  // Those found to be missing
  missing: string[]
  // Those whose existence could not be determined, due to lack of permission, no response and so on
  unchecked: { name: string; code: number | null; reason: string }[]
}

// Checks whether namespaces exist by reading them one at a time by name. A list of a nonexistent
// namespace returns an empty 200, so a list alone cannot tell "no such namespace" from "nothing in
// it".
export async function checkNamespaces(
  api: Pick<ClusterApi, "readObject">,
  connectionId: string,
  names: readonly string[],
): Promise<NamespaceCheck> {
  const results = await settleLimited(
    names.map(
      (name) => () =>
        sendAlways("", () =>
          api.readObject(
            connectionId,
            { kind: NAMESPACE_KIND, namespace: null, name },
            ["metadata/uid"],
          ),
        ),
    ),
  )
  const check: NamespaceCheck = { missing: [], unchecked: [] }
  results.forEach((result, at) => {
    const name = names[at]
    if (result.status === "rejected")
      check.unchecked.push({
        name,
        code: null,
        reason: errorMessage(result.reason),
      })
    else if (result.value.kind === "refused") {
      const { code, error } = result.value
      if (code === 404) check.missing.push(name)
      else check.unchecked.push({ name, code, reason: error })
    }
  })
  return check
}
