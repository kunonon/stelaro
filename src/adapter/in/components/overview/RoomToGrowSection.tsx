import { Loading } from "@/adapter/in/components/Loading"
import { OverviewSection } from "@/adapter/in/components/overview/OverviewSection"
import { SectionTable } from "@/adapter/in/components/overview/SectionTable"
import type { RoomToGrowValue } from "@/adapter/in/hooks/useRoomToGrow"

// The number of Pods needed to scale to maxReplicas, and the number that can be created within the
// ResourceQuota remainder
export function RoomToGrowSection({ needed, room, readAt }: RoomToGrowValue) {
  return (
    <OverviewSection
      id="room"
      title="Room to grow"
      summary={needed}
      readAt={readAt}
      initiallyOpen
    >
      <p className="break-words">
        {needed} {room?.text}
      </p>
      {!room && <Loading label="Reading the quota and the pods…" />}
      {room && room.lines.length > 0 && (
        <div className="my-1.5">
          <SectionTable
            label="Room to grow"
            columns={[
              {
                name: "Item",
                cell: ({ item, first }) => (
                  <>
                    {item}
                    {first && (
                      <span className="ml-1.5 text-xs font-medium">
                        Runs out first
                      </span>
                    )}
                  </>
                ),
              },
              { name: "Quota", cell: ({ quota }) => quota, wrap: "narrow" },
              { name: "Left", cell: ({ left }) => left },
              { name: "Per pod", cell: ({ perPod }) => perPod },
              { name: "Room for", cell: ({ room }) => String(room) },
            ]}
            rows={room.lines}
            rowKey={({ quota, item }) => `${quota}/${item}`}
          />
        </div>
      )}
      <ul className="text-muted-foreground">
        {room?.notes.map((note) => (
          <li key={note} className="break-words">
            {note}
          </li>
        ))}
        <li>Node capacity is not checked.</li>
      </ul>
    </OverviewSection>
  )
}
