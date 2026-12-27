import { it } from "vitest"
import {
  checkMonacoKeys,
  MONACO_LOAD_MS,
} from "@/adapter/in/ui/tests/monaco-keys"

it(
  "keys also received in the editor do not overlap Monaco's default macos bindings",
  () => checkMonacoKeys("macos"),
  MONACO_LOAD_MS,
)
