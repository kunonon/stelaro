import { fireEvent, screen } from "@testing-library/react"

// Opens the cluster field and selects the row whose name starts with that text.
export async function pickCluster(name: string) {
  const field = await screen.findByRole("combobox", { name: "Cluster" })
  await screen.findByDisplayValue("dev")
  fireEvent.click(field)
  fireEvent.click(screen.getByRole("option", { name: new RegExp(`^${name}`) }))
}
