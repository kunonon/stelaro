import type { ObjectReader } from "@/adapter/in/hooks/object-reader"
import type { Check } from "@/domain/references"
import {
  PERSISTENT_VOLUME_CLAIM_KIND,
  PERSISTENT_VOLUME_KIND,
  STORAGE_CLASS_KIND,
  VOLUME_ATTACHMENT_KIND,
} from "@/domain/resource"
import {
  ATTACHMENT_FIELDS,
  attachmentOf,
  CLAIM_FIELDS,
  STORAGE_CLASS_FIELDS,
  VOLUME_FIELDS,
} from "@/domain/storage"

// The logic reading PersistentVolumeClaim, PersistentVolume, StorageClass and VolumeAttachment
// lives only here

export const readClaim = (
  reader: ObjectReader,
  namespace: string,
  name: string,
): Promise<Check> =>
  reader.one(
    { kind: PERSISTENT_VOLUME_CLAIM_KIND, namespace, name },
    CLAIM_FIELDS,
  )

export const readClaims = (reader: ObjectReader, namespace: string) =>
  reader.many(PERSISTENT_VOLUME_CLAIM_KIND, { namespace, fields: CLAIM_FIELDS })

export const readVolume = (
  reader: ObjectReader,
  name: string,
): Promise<Check> =>
  reader.one(
    { kind: PERSISTENT_VOLUME_KIND, namespace: null, name },
    VOLUME_FIELDS,
  )

// claimRef ties them to PersistentVolumeClaims, so use this instead of one-by-one reads when
// examining many Pods' volumes
export const readVolumes = (reader: ObjectReader) =>
  reader.many(PERSISTENT_VOLUME_KIND, { fields: VOLUME_FIELDS })

export const readStorageClass = (
  reader: ObjectReader,
  name: string,
): Promise<Check> =>
  reader.one(
    { kind: STORAGE_CLASS_KIND, namespace: null, name },
    STORAGE_CLASS_FIELDS,
  )

// There is no way to filter by PersistentVolume name, so read all and pick
export async function readAttachments(reader: ObjectReader) {
  const { items, ...rest } = await reader.many(VOLUME_ATTACHMENT_KIND, {
    fields: ATTACHMENT_FIELDS,
  })
  return { ...rest, items: items?.map(attachmentOf) ?? null }
}
