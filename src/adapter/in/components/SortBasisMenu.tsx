import type { ExtraColumn } from "@/adapter/in/components/extra-column"
import { Button } from "@/adapter/in/ui/button"
import {
  DropdownMenu,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
} from "@/adapter/in/ui/dropdown-menu"
import { ChevronDownIcon } from "@/adapter/in/ui/icons"

// Small menu in a column heading for choosing the sort basis.
export function SortBasisMenu({
  column,
  basis,
}: {
  column: string
  basis: NonNullable<ExtraColumn["basis"]>
}) {
  const label = `Sort ${column} by`
  const chosen = basis.options.find(({ id }) => id === basis.value)
  // Include both the visible short word and the current basis in the button name.
  const name = [
    `${label}:`,
    chosen?.label,
    ...(chosen?.short ? [`(${chosen.short})`] : []),
  ].join(" ")
  return (
    <DropdownMenu
      trigger={
        <Button variant="ghost" size="xs" className="px-1" aria-label={name}>
          {chosen?.short}
          <ChevronDownIcon />
        </Button>
      }
    >
      <DropdownMenuRadioGroup
        aria-label={label}
        value={basis.value}
        onValueChange={basis.onChange}
      >
        {basis.options.map((option) => (
          <DropdownMenuRadioItem key={option.id} value={option.id}>
            {option.label}
          </DropdownMenuRadioItem>
        ))}
      </DropdownMenuRadioGroup>
    </DropdownMenu>
  )
}
