/**
 * Bundled Monaco editor setup.
 *
 * `@monaco-editor/react` normally loads Monaco from a CDN; for a
 * self-hosted homelab panel we bundle `monaco-editor` locally instead
 * (loader.config({ monaco })) and wire its web worker through Vite's
 * `?worker` support so it works fully offline.
 */
import * as monaco from "monaco-editor";

const globalScope = globalThis as unknown as {
  MonacoEnvironment?: { getWorker: (workerId: string, label: string) => Worker };
};

globalScope.MonacoEnvironment = {
  getWorker() {
    return new Worker(
      // Vite resolves ?worker URLs relative to this file, so spell the
      // path into frontend/node_modules explicitly.
      new URL(
        "../../node_modules/monaco-editor/esm/vs/editor/editor.worker?worker",
        import.meta.url,
      ),
      { type: "module" },
    );
  },
};

export { monaco };
