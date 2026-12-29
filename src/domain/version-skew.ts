// Whether the version skew between kubelet and API server is within the allowed range (Kubernetes
// Version Skew Policy).
import type { ServerVersion } from "@/domain/server-version"

const MINOR = /^v?(\d+)\.(\d+)/

// Text when out of range or undecidable. Empty if in range. The kubelet must not be newer than the
// API server, and is allowed up to 3 minor versions older (2 for kubelets before 1.25).
export function skewText(
  kubelet: string,
  server: ServerVersion | null,
): { outside: boolean; text: string } | null {
  const node = MINOR.exec(kubelet)
  const major = Number.parseInt(server?.major ?? "", 10)
  const minor = Number.parseInt(server?.minor ?? "", 10)
  if (!node || Number.isNaN(major) || Number.isNaN(minor))
    return {
      outside: false,
      text: `Can't compare with the API server: ${node ? "its version is not known" : "the kubelet version could not be read"}`,
    }
  const behind = minor - Number(node[2])
  if (Number(node[1]) !== major)
    return {
      outside: true,
      text: "Different major version from the API server",
    }
  if (behind < 0)
    return {
      outside: true,
      text: "Newer than the API server, which is not supported",
    }
  const allowed = Number(node[2]) < 25 ? 2 : 3
  return behind > allowed
    ? {
        outside: true,
        text: `${behind} minor versions older than the API server. Up to ${allowed} are supported`,
      }
    : null
}
