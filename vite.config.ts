import tailwindcss from "@tailwindcss/vite"
import react from "@vitejs/plugin-react"
import { defineConfig } from "vitest/config"

export default defineConfig({
  plugins: [react(), tailwindcss()],
  // The paths in tsconfig.json are the sole definition of the "@" base.
  resolve: { tsconfigPaths: true },
  // Emits dist/.vite/license.md with the license of every package whose JavaScript is in the
  // bundle. scripts/third-party-licenses.mjs puts it into the notices file that ships in the app.
  build: { license: true },

  // So Rust-side errors are not erased by Vite clearing the screen.
  clearScreen: false,
  server: {
    // Tauri looks at a fixed port, so fail startup if it is not free.
    port: 1420,
    strictPort: true,
    host: false,
    // Tauri watches src-tauri and rebuilds.
    watch: { ignored: ["**/src-tauri/**"] },
  },

  test: {
    environment: "jsdom",
    // Testing Library auto-registers per-test cleanup only when afterEach is global.
    globals: true,
    // Tests go in each directory's tests/.
    include: ["src/**/tests/**/*.test.{ts,tsx}"],
  },
})
