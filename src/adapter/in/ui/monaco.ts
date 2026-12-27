import * as monaco from "monaco-editor"
import EditorWorker from "monaco-editor/editor/editor.worker.js?worker"

// ponytail: loads all of monaco-editor (including every language definition). Only YAML is used,
// so.
// if startup or the size of the distribution becomes a problem, narrow the languages and features
// loaded.
self.MonacoEnvironment = { getWorker: () => new EditorWorker() }

// Components that use Monaco (CodeEditor, DiffViewer) import this one, which has finished the
// worker setup.
export { monaco }
