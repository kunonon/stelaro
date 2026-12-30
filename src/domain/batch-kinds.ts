// Kinds counted in runs (Job, JobSet, PyTorchJob). Shows Attempts instead of the table of child
// Pods, and does not read usage.
// JobSet and PyTorchJob have no .spec.selector or .spec.template, so how to select Pods and where
// the template is are decided here.
// The labels on Pods were confirmed in the public source: JobSetNameKey in jobset's
// api/jobset/v1alpha2/jobset_types.go, and
// JobNameLabel in pkg/apis/kubeflow.org/v1/common_types.go of training-operator release-1.9.
import { list, record, text } from "@/domain/json"
import { apiGroupOf } from "@/domain/resource"

export type BatchKind = "Job" | "JobSet" | "PyTorchJob"

const KINDS: Record<BatchKind, string> = {
  Job: "batch",
  JobSet: "jobset.x-k8s.io",
  PyTorchJob: "kubeflow.org",
}

export function batchKindOf(object: unknown): BatchKind | null {
  const { apiVersion, kind } = record(object)
  const group = apiGroupOf(text(apiVersion))
  return (
    (Object.keys(KINDS) as BatchKind[]).find(
      (entry) => entry === kind && KINDS[entry] === group,
    ) ?? null
  )
}

export interface CustomBatch {
  // How to select the child Pods, written like kubectl -l.
  selector: string
  // The Pod templates. The annotations of the first role (first replicatedJob for JobSet, Master
  // for PyTorchJob) are used for the default container.
  templates: unknown[]
}

// How to select Pods and the templates for JobSet and PyTorchJob. null for other kinds and for ones
// without a name or template.
export function customBatchOf(object: unknown): CustomBatch | null {
  const kind = batchKindOf(object)
  if (kind !== "JobSet" && kind !== "PyTorchJob") return null
  const { metadata, spec } = record(object)
  const name = text(record(metadata).name)
  const templates =
    kind === "JobSet"
      ? list(record(spec).replicatedJobs).map(
          (job) => record(record(record(job).template).spec).template,
        )
      : Object.entries(record(record(spec).pytorchReplicaSpecs))
          // In the order Master, Worker (name order).
          .sort(([a], [b]) => a.localeCompare(b))
          .map(([, replica]) => record(replica).template)
  const found = templates.filter((template) => template !== undefined)
  if (!name || found.length === 0) return null
  const label =
    kind === "JobSet"
      ? "jobset.sigs.k8s.io/jobset-name"
      : "training.kubeflow.org/job-name"
  return { selector: `${label}=${name}`, templates: found }
}
