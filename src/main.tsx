import React from "react"
import { createRoot } from "react-dom/client"
import { App } from "@/adapter/in/App"
import { TauriClusterApi } from "@/adapter/out/tauri-cluster-api"
import { TauriDesktopApi } from "@/adapter/out/tauri-desktop-api"
import { TauriSettingsStore } from "@/adapter/out/tauri-settings-store"
import "./index.css"

const container = document.getElementById("root")
if (!container) throw new Error("root element not found")

// This is the only place that knows the adapter/out implementations. They are passed to the UI as
// ports.
createRoot(container).render(
  <React.StrictMode>
    <App
      api={new TauriClusterApi()}
      desktop={new TauriDesktopApi()}
      settingsStore={new TauriSettingsStore()}
    />
  </React.StrictMode>,
)
