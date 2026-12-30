import { getVersion } from "@tauri-apps/api/app"
import { invoke } from "@tauri-apps/api/core"
import { effectiveSchemaVersion } from "@/adapter/out/migrations"
import {
  parseSettingsFile,
  serializeSettings,
} from "@/adapter/out/settings-file"
import { DEFAULT_SETTINGS, type Settings } from "@/domain/settings"
import {
  SettingsFileError,
  SettingsRejectedError,
  type SettingsStore,
} from "@/port/settings-store"

// The implementation of SettingsStore that reads and writes the settings file (settings.json in the
// OS app config directory).
// Rust commands do the file reading and writing, and the body check and migration happen here.
export class TauriSettingsStore implements SettingsStore {
  async load(): Promise<Settings> {
    const text = await invoke<string | null>("read_settings")
    // No file yet is the normal state on first start.
    if (text === null) return DEFAULT_SETTINGS
    return parseSettingsFile(text, await currentVersion())
  }

  async save(settings: Settings): Promise<void> {
    const contents = contentsOf(settings, await currentVersion())
    await invoke<void>("write_settings", { contents })
  }

  async reset(settings: Settings): Promise<string | null> {
    const contents = contentsOf(settings, await currentVersion())
    return invoke<string | null>("reset_settings", { contents })
  }

  filePath(): Promise<string> {
    return invoke<string>("settings_file_path")
  }
}

// Makes the body to write. Writing a body it would reject on next start would make the whole
// settings unreadable, so it re-reads it before writing to check,
// and if rejected, fails without writing (the previous file remains).
// What is written is the re-read value. Fields outside the type (such as a pasted kubeconfig body)
// do not remain in the file.
function contentsOf(settings: Settings, version: string): string {
  try {
    const checked = parseSettingsFile(
      serializeSettings(settings, version),
      version,
    )
    return serializeSettings(checked, version)
  } catch (cause) {
    if (!(cause instanceof SettingsFileError)) throw cause
    throw new SettingsRejectedError(
      `The settings file was left unchanged because the new settings could not be read back. ${cause.message}`,
    )
  }
}

// Decides the version attached to the settings file from the app release version (version in
// src-tauri/Cargo.toml).
async function currentVersion(): Promise<string> {
  return effectiveSchemaVersion(await getVersion())
}
