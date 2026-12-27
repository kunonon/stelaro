import type { ReactNode } from "react"
import { CopyButton } from "@/adapter/in/components/CopyButton"
import { Elapsed } from "@/adapter/in/components/Elapsed"
import { JumpButton } from "@/adapter/in/components/overview/JumpButton"
import { OverviewSection } from "@/adapter/in/components/overview/OverviewSection"
import {
  type SectionColumn,
  SectionTable,
} from "@/adapter/in/components/overview/SectionTable"
import type { ContainerFact } from "@/domain/container-facts"
import {
  type OverviewContainer,
  ranFor,
  registryDigest,
} from "@/domain/overview"

// The items inside an opened row. To add an item, add { label, value } to this list.
function itemsOf(
  container: OverviewContainer,
  facts: readonly ContainerFact[],
  onOpenLogs: (container: string, previous: boolean) => void,
  onCopy?: (text: string) => Promise<void>,
  onAttach?: (container: string) => void,
): { label: string; value: ReactNode }[] {
  const { name, rawName, image, imageId, stateTimes, lastStateTimes } =
    container
  return [
    {
      label: "Image",
      value: (
        <>
          {image}
          {onCopy && (
            <CopyButton
              label={`Copy image of ${name}`}
              text={image}
              onCopy={onCopy}
            />
          )}
        </>
      ),
    },
    ...(container.target === undefined
      ? []
      : [
          {
            label: "Target container",
            value: container.target || "None",
          },
        ]),
    // An ID not in the form of a registry digest is shown in full under another name, so that it
    // does not read as a comparable value
    ...(imageId
      ? [
          registryDigest(imageId)
            ? { label: "Digest", value: registryDigest(imageId) }
            : { label: "Image ID", value: imageId },
        ]
      : []),
    ...(stateTimes.startedAt
      ? [{ label: "Started", value: <Elapsed at={stateTimes.startedAt} /> }]
      : []),
    ...(stateTimes.finishedAt
      ? [
          {
            label: "Finished",
            value: (
              <Elapsed at={stateTimes.finishedAt} ran={ranFor(stateTimes)} />
            ),
          },
        ]
      : []),
    ...(lastStateTimes.finishedAt
      ? [
          {
            label: "Last exit",
            value: (
              <Elapsed
                at={lastStateTimes.finishedAt}
                verb="finished"
                ran={ranFor(lastStateTimes)}
              />
            ),
          },
        ]
      : []),
    // The user of the first process, and the probes
    ...facts.map(({ label, lines }) => ({
      label,
      value: lines.map((line) => <p key={line}>{line}</p>),
    })),
    ...(container.previousRun
      ? [
          {
            label: "Logs",
            value: (
              <JumpButton
                aria-label={`Open previous run logs of ${name}`}
                // The displayed name can have "(ephemeral)" appended, so pass the API name
                onClick={() => onOpenLogs(rawName, true)}
              >
                Open previous run logs
              </JumpButton>
            ),
          },
        ]
      : []),
    ...(container.target === undefined
      ? []
      : [
          {
            label: "Debug",
            value: (
              <div className="flex flex-wrap items-center gap-2">
                It stays in the pod until the pod is recreated.
                {onAttach && container.state.startsWith("running") && (
                  <JumpButton
                    aria-label={`Open in Terminal: ${name}`}
                    onClick={() => onAttach(rawName)}
                  >
                    Open in Terminal
                  </JumpButton>
                )}
              </div>
            ),
          },
        ]),
  ]
}

// The container list. Rows show only the values worth comparing; the rest appear inside the opened
// row.
export function ContainersSection({
  containers,
  facts,
  onOpenLogs,
  onCopy,
  onAttach,
}: {
  containers: OverviewContainer[]
  // Items to add inside an opened row, per API name
  facts: ReadonlyMap<string, ContainerFact[]>
  onOpenLogs: (container: string, previous: boolean) => void
  onCopy?: (text: string) => Promise<void>
  // Opens Terminal and selects that container
  onAttach?: (container: string) => void
}) {
  // Outside a Pod there is no state or restart count. A last termination also exists only for
  // restarted containers. Columns without values are not shown.
  const columns: SectionColumn<OverviewContainer>[] = [
    { name: "Name", cell: ({ name }) => name },
    {
      name: "Image",
      cell: ({ shortImage }) => shortImage,
      wrap: "wide",
    },
    ...(containers.some(({ state }) => state !== "")
      ? [{ name: "State", cell: ({ state }: OverviewContainer) => state }]
      : []),
    ...(containers.some(({ restarts }) => restarts !== null)
      ? [
          {
            name: "Restarts",
            cell: ({ restarts }: OverviewContainer) => restarts ?? "",
          },
        ]
      : []),
    ...(containers.some(({ lastState }) => lastState !== "")
      ? [
          {
            name: "Last exit",
            cell: ({ lastState, lastStateTimes }: OverviewContainer) => (
              <>
                {lastState}
                <Elapsed at={lastStateTimes.finishedAt} />
              </>
            ),
            wrap: "wide" as const,
          },
        ]
      : []),
  ]
  return (
    <OverviewSection
      id="containers"
      title="Containers"
      summary={String(containers.length)}
      initiallyOpen
    >
      <SectionTable
        label="Containers"
        columns={columns}
        rows={containers}
        rowKey={({ name }) => name}
        detail={(container) => (
          <dl className="grid grid-cols-[minmax(6rem,max-content)_1fr] gap-x-4 gap-y-1">
            {itemsOf(
              container,
              facts.get(container.rawName) ?? [],
              onOpenLogs,
              onCopy,
              onAttach,
            ).map(({ label, value }) => (
              <div key={label} className="contents">
                <dt className="text-muted-foreground">{label}</dt>
                <dd className="min-w-0">{value}</dd>
              </div>
            ))}
          </dl>
        )}
      />
    </OverviewSection>
  )
}
