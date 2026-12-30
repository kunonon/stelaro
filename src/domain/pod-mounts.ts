import { volumeText } from "@/domain/debug-copy"
import { isRecord, list, record, text } from "@/domain/json"

// One container mount point.
export interface PodMount {
  path: string
  // Volume name and type ("data (PersistentVolumeClaim web-data)").
  volume: string
  readOnly: boolean
  // The path inside the volume when only part of it is mounted. Empty if none.
  subPath: string
}

// The mount points of container read from the Pod definition. Listed on the first screen of Browse…
// in Files.
export function podMounts(pod: unknown, container: string): PodMount[] {
  const spec = record(record(pod).spec)
  const volumes = list(spec.volumes).filter(isRecord)
  const found = [
    ...list(spec.containers),
    ...list(spec.initContainers),
    ...list(spec.ephemeralContainers),
  ]
    .filter(isRecord)
    .find(({ name }) => name === container)
  return list(found?.volumeMounts)
    .filter(isRecord)
    .map((mount) => {
      const volume = volumes.find(({ name }) => name === mount.name)
      return {
        path: text(mount.mountPath),
        volume: volume ? volumeText(volume) : text(mount.name),
        readOnly: mount.readOnly === true,
        subPath: text(mount.subPath) || text(mount.subPathExpr),
      }
    })
    .filter(({ path }) => path.startsWith("/"))
    .sort((a, b) => (a.path < b.path ? -1 : 1))
}
