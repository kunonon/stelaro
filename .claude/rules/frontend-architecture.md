# Frontend layer structure

Code under `src/` is split into layers to separate side effects from components.
Before adding a file, decide which layer is responsible for it.

## Layers and the direction of dependencies

```
src/
  main.tsx          # Creates the adapter/out implementations (ClusterApi, DesktopApi, SettingsStore) and passes them to App as ports. Only this file knows the implementations
  domain/           # The pure core (values and rules). No UI dimensions, layout calculations or UI names
  port/             # Interfaces. The boundary with side effects
  adapter/
    in/             # UI side
      App.tsx       # Root of the UI. Receives ports as props
      hooks/        # State, and calls to side effects through ports
      components/   # UI components
      ui/           # Custom components
    out/            # Port implementations
```

Dependencies go one way, from the outside in.

- `domain/` imports neither React, Tauri nor any other layer.
- `port/` can import only `domain/`.
- `adapter/in/` and `adapter/out/` can import `port/` and `domain/`. They do not import each other.
- Only `main.tsx` imports both `adapter/in/` and `adapter/out/`.
- What goes in `domain/` is values, rules, and the text determined by them (summaries modeled on kubectl, quantities with units, sentences giving reasons). Do not put UI dimensions (px), layout calculations, UI names given to saved values (display names of options) or formatting that depends on the machine's environment (time zone) there. `domain/` holds only the saved values and their validation; give them UI names in `adapter/in/` as `Record<ValueType, string>`.
- Put UI-specific calculations and dimensions that do not use React in a .ts file in `components/`, near the screen that uses them (`components/map-layout.ts`, `components/row-density.ts`, `components/date-time.ts`). Put a calculation that belongs to a general-purpose component in `ui/` in a .ts file in the same `ui/` (`ui/zoom.ts`). Component files (.tsx) export only components.

## Where side effects go

- Write code that calls Tauri APIs (`invoke`, `listen`, plugins) only in the port implementations in `adapter/out/`.
- Screens and hooks receive port interfaces. They do not import implementation classes.
- `hooks/` calls ports. `components/` only receives values and callbacks as props.
- `components/` may `import type` types from `hooks/` as prop types (`KeyedLogLine` for `LogView`, `TransferState` for `PodFiles`). It does not import hook functions or values. Do not create types that copy a hook's state.
- When the same hook has to be called more than once in the UI, as when state is separated per tab, put a component in `App.tsx` that receives the port and calls the hook. Do not pass ports to `components/`.

Ports are split by counterpart. Queries to the cluster and app state held by the backend (Rust) (readonly, the operation record, port forwards) go in `ClusterApi`, reading and writing the settings file in `SettingsStore`, and OS features (file dialogs, browser, file manager, window, menu, clipboard and so on) in `DesktopApi`. Add a new OS integration to `DesktopApi`, not to `ClusterApi`. Hooks take a separate argument for each port they use, and receive only the methods they use with `Pick`.

To add a side effect, build it in this order.

1. Define the interface in `port/`.
2. Write the implementation in `adapter/out/`.
3. Create the implementation in `main.tsx` and pass it to the props of `App`.
4. A hook receives the port as an argument and returns the result to the UI together with the state.

```tsx
// NG: a UI component calls Tauri directly
import { invoke } from "@tauri-apps/api/core"
function ResourceList() {
  const refresh = () => invoke("list_resources", { connectionId, group, version, plural })
}

// OK: the hook receives the port, and the UI component receives values and callbacks
function useResourceList(api: ClusterApi, connectionId: string) { ... }
function ResourceList({ table, onRefresh }: { table: ResourceTable | null; onRefresh: () => void }) { ... }
```

## readonly

- Rust holds the readonly value per connection. The UI only renders the value it subscribes to with `useReadOnly`, and does not change the value first on the UI side.
- Only Rust decides to reject operations that change the cluster. Hooks do not check readonly. Rust is also what starts a new connection readonly; the UI does not pass an initial readonly value to a connection.
- components use the readOnly they receive to disable buttons (showing the reason with `ReadOnlyHint`) and to render the editor read-only. The exception is the draft in the YAML tab of the detail pane (`useReadOnlyDraft`), where the text can be typed only while the user has clicked "Draft a change". The lock on the save button is not removed, and it keeps showing that nothing is sent. components have no role in stopping operations.
- The lock that disables the toggle button while the value cannot be read from Rust (`locked` of `ReadOnlyToggle`) is passed to the button by App, which knows the state of the subscription.
- When adding a command to Rust that changes the cluster, get the Client through `Connections::writable_client(connection_id)`.

## Custom components

All UI parts used by screens (`App.tsx` and `components/`) are custom components in `adapter/in/ui/`.
This makes it easy to switch from Base UI to another library and to change appearance and behavior freely.

- Only `ui/` can import rendering libraries such as `@base-ui/react` and `lucide-react`. Icons are also used through components in `ui/`.
- The props of a `ui/` component are only the standard attributes of HTML elements and the custom props defined by that component. Do not expose types of rendering libraries.
- HTML elements for layout and text (`div`, `p`, `h1` and so on) and Tailwind classes may be used directly in screens.
- A diagram that exists only in that screen (`svg`, `path` and `marker`, such as the traffic arrows on the map) may be written directly in the screen. Parts that have a role (bars, buttons, inputs and so on with a `role` and screen reader attributes) are `ui/` components even when used inside a diagram (the progress bar is `ui/progress.tsx`).

```tsx
// NG: exposes the Base UI props type as it is, letting screens depend on props specific to Base UI
function Button(props: ButtonPrimitive.Props) { ... }

// OK: exposes only the standard attributes and custom props
function Button(props: React.ComponentProps<"button"> & { variant?: "default" | "outline" }) { ... }
```

## Adding components with shadcn/ui

Components in `ui/` are generated with shadcn/ui (Base UI version) and then modified.

```sh
docker compose exec dev pnpm exec shadcn add <component-name>
```

`shadcn` is in the dependencies of `package.json`, so its version is determined by the lockfile.

After generating, do the following five things.

1. If the component brought a new rendering library (`cmdk`, `react-resizable-panels` and so on), add it to the list of rendering libraries in `biome.json`. The list appears in 5 places: the top-level setting, and the `overrides` for `src/adapter/in/**`, `src/adapter/out/**`, `src/port/**` and `src/domain/**`.
2. Format with `docker compose exec dev pnpm lint:fix`.
3. Read the generated component, and if its props expose types of the rendering library (`XxxPrimitive.Props` and so on), redefine them.
4. If `cn` is imported from `@/adapter/in/ui/lib/utils`, change it to `from "cn"`. The target of `aliases.utils` in `components.json` does not exist, and existing components use the `cn` package directly.
5. Change dark-theme fills `dark:bg-input/NN` (including `dark:hover:bg-input/NN` and the like) to `dark:bg-field/NN`. `--input` is the border color, and fills use `--field` (the color tokens in docs/settings.md, "Settings file"). If you forget, `ui/tests/theme-contrast.test.ts` fails.

## What lint checks

`noRestrictedImports` in `biome.json` checks the following six rules, and `make check` fails on a violation.

- Only `src/adapter/in/ui/` may import rendering libraries.
- Only `src/adapter/out/` may import `@tauri-apps/*`.
- `src/adapter/in/` does not import `src/adapter/out/`.
- `src/adapter/out/` does not import `src/adapter/in/`.
- `src/port/` does not import React, rendering libraries, `@tauri-apps/*` or `adapter/`.
- `src/domain/` does not import React, rendering libraries, `@tauri-apps/*`, `port/` or `adapter/`.

Lint does not check the following points, so verify them when writing and reading code.

- The props of components in `ui/` do not expose types of rendering libraries.
- The list of rendering libraries in `biome.json` matches the libraries actually used.
- Nothing other than `main.tsx` imports both `adapter/in/` and `adapter/out/`.
- Only `hooks/` calls ports, and ports are not passed to `components/`.
- What `components/` imports from `hooks/` is only `import type`.
- `port/` does not import packages other than `domain/` (third-party libraries other than React, rendering libraries and Tauri).

## Tests

- Put tests in the `tests/` directory of each directory, as `*.test.ts` or `*.test.tsx`.
- Test hooks by passing fake ports and checking state changes. Do not start Tauri.
