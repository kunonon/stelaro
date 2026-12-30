import { useRef, useState } from "react"
import { applicationPageUrl } from "@/domain/argo-cd"
import { errorMessage } from "@/domain/error-text"
import { record, text } from "@/domain/json"
import { webUrl } from "@/domain/link"
import type { ResourceKind } from "@/domain/resource"
import type { ClusterApi } from "@/port/cluster-api"

const CONFIG_MAPS: ResourceKind = {
  group: "",
  version: "v1",
  plural: "configmaps",
  kind: "ConfigMap",
  namespaced: true,
  label: "ConfigMaps",
}

export interface ArgoCdApplication {
  namespace: string
  name: string
  controllerNamespace: string
}

// The URL of the Application page in the Argo CD UI. Only when pressed, reads url of argocd-cm in
// the namespace of Argo CD itself (other values are not passed to the UI).
export function useArgoCdUrl(
  api: Pick<ClusterApi, "readObject">,
  connectionId: string,
) {
  const asked = useRef(0)
  const [reading, setReading] = useState(false)

  const lookUp = async ({
    namespace,
    name,
    controllerNamespace,
  }: ArgoCdApplication): Promise<{ url: string } | { problem: string }> => {
    const cannot = (reason: string) => ({
      problem: `Can't open Argo CD: ${reason}`,
    })
    if (!controllerNamespace)
      return cannot(
        "the Application does not record which namespace Argo CD runs in (status.controllerNamespace).",
      )
    const where = `the ConfigMap argocd-cm in namespace ${controllerNamespace}`
    try {
      const outcome = await api.readObject(
        connectionId,
        {
          kind: CONFIG_MAPS,
          namespace: controllerNamespace,
          name: "argocd-cm",
        },
        ["data/url"],
      )
      if (outcome.kind === "refused")
        return cannot(
          outcome.code === 404
            ? `${where} was not found.`
            : `could not read ${where}: ${outcome.error}`,
        )
      const written = text(record(record(outcome.object).data).url)
      if (!written) return cannot(`${where} has no url.`)
      // Even if credentials are written, they do not appear in the reason text
      const base = webUrl(written)
      return base
        ? {
            url: applicationPageUrl(base, controllerNamespace, namespace, name),
          }
        : cannot(`the url in ${where} is not an http or https URL.`)
    } catch (cause) {
      return cannot(`could not read ${where}: ${errorMessage(cause)}`)
    }
  }

  return {
    reading,
    // Discards the one being read
    withdraw: () => {
      asked.current += 1
      setReading(false)
    },
    // The answer of a canceled read is null
    read: async (app: ArgoCdApplication) => {
      asked.current += 1
      const at = asked.current
      setReading(true)
      const answer = await lookUp(app)
      if (at !== asked.current) return null
      setReading(false)
      return answer
    },
  }
}
