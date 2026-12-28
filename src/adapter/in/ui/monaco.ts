// Only the editor core, its features and the YAML language are loaded. The main entry of the
// package also brings the CSS, HTML, JSON and TypeScript language workers, which this app never
// starts.
import "monaco-editor/features/register.all.js"
import "monaco-editor/languages/definitions/yaml/register.js"
import * as monaco from "monaco-editor/editor/editor.api.js"
import EditorWorker from "monaco-editor/editor/editor.worker.js?worker"

self.MonacoEnvironment = { getWorker: () => new EditorWorker() }

// Components that use Monaco (CodeEditor, DiffViewer) import this one, which has finished the
// worker setup.
export { monaco }
