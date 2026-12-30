import { Button } from "@/adapter/in/ui/button"

export type AboutUsage = (reason: string) => {
  label: string
  onSelect: () => void
}

// Why usage could not be read, and the button that follows up on that reason
export function UsageNote({
  text,
  about,
}: {
  text: string
  about: AboutUsage
}) {
  const { label, onSelect } = about(text)
  return (
    <p className="pb-2 text-sm break-words text-muted-foreground">
      {text}{" "}
      <Button
        variant="outline"
        size="xs"
        className="text-foreground"
        onClick={onSelect}
      >
        {label}
      </Button>
    </p>
  )
}
