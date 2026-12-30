import { useState } from "react"
import { useArgoCdUrl } from "@/adapter/in/hooks/useArgoCdUrl"
import type {
  DetailAction,
  DetailActionContext,
} from "@/adapter/in/hooks/useDetailActions"
import { record, text } from "@/domain/json"
import { fillTemplate, linkApplies } from "@/domain/link-template"
import { APPLICATION_KIND, isSameKind } from "@/domain/resource"

// Heading of the level under "Links" in Actions.
export const LINKS_MENU = "Links"

// Actions that open external pages: "Open in Argo CD" of an Application, and those registered under
// Links in Global Settings. Both open through the bar that confirms the URL.
export function useLinkActions({
  api,
  connectionId,
  contextName,
  target,
  object,
  links,
  askLink,
}: DetailActionContext): DetailAction[] {
  const argo = useArgoCdUrl(api, connectionId)
  const [failure, setFailure] = useState("")
  const metadata = record(record(object).metadata)
  const unread = object ? null : "The resource has not been read yet"
  const action = {
    group: "move",
    primary: false,
    changes: false,
  } as const

  const openArgoCd = async () => {
    setFailure("")
    const answer = await argo.read({
      namespace: target.namespace ?? "",
      name: target.name,
      controllerNamespace: text(
        record(record(object).status).controllerNamespace,
      ),
    })
    if (!answer) return
    if ("url" in answer) askLink(answer.url)
    else setFailure(answer.problem)
  }

  return [
    ...(isSameKind(target.kind, APPLICATION_KIND)
      ? [
          {
            ...action,
            id: "open-argocd",
            label: "Open in Argo CD",
            disabled: unread ?? (argo.reading ? "Reading argocd-cm…" : null),
            select: () => void openArgoCd(),
            withdraw: argo.withdraw,
            result: failure
              ? {
                  tone: "failed" as const,
                  text: failure,
                  onDismiss: () => setFailure(""),
                }
              : null,
          },
        ]
      : []),
    ...links
      .filter((link) => linkApplies(link, target.kind, contextName))
      .map((link, at) => {
        const filled = fillTemplate(link.url, {
          namespace: target.namespace,
          name: target.name,
          labels: record(metadata.labels),
        })
        return {
          ...action,
          id: `link:${at}`,
          label: link.label,
          under: LINKS_MENU,
          disabled: unread ?? ("problem" in filled ? filled.problem : null),
          select: () => {
            if ("url" in filled) askLink(filled.url)
          },
        }
      }),
  ]
}
