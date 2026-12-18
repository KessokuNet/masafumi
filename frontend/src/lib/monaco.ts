/**
 * Bundled Monaco editor setup — core only, plus the handful of
 * languages the file editor actually opens.
 *
 * Importing the `monaco-editor` barrel pulls in every language and
 * feature (~4 MB chunk). Instead we import the core editor API and
 * register only these languages:
 *   ini (ini/cfg/conf/properties/toml), yaml, markdown, shell,
 *   javascript, typescript, java — plus a small handmade Monarch
 *   tokenizer for JSON (the upstream JSON plugin wants its own Web
 *   Worker; a Monarch grammar is plenty for highlighting).
 *
 * `@monaco-editor/react` is pointed at this object via
 * `loader.config({ monaco })` in MonacoEditorPane, and the editor
 * worker is wired through Vite's `?worker` support, so the editor
 * works fully offline.
 */
import * as monaco from "monaco-editor/editor/editor.api";
import "monaco-editor/languages/definitions/ini/register";
import "monaco-editor/languages/definitions/yaml/register";
import "monaco-editor/languages/definitions/markdown/register";
import "monaco-editor/languages/definitions/shell/register";
import "monaco-editor/languages/definitions/javascript/register";
import "monaco-editor/languages/definitions/typescript/register";
import "monaco-editor/languages/definitions/java/register";

// Minimal JSON Monarch tokenizer (main-thread, no worker needed).
monaco.languages.register({ id: "json" });
monaco.languages.setMonarchTokensProvider("json", {
  tokenizer: {
    root: [
      [/[{}]/, "@brackets"],
      [/[[\]]/, "@brackets"],
      [/"/, "string", "@string"],
      [/\btrue\b|\bfalse\b/, "keyword"],
      [/\bnull\b/, "keyword.constant"],
      [/-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/, "number"],
      [/[:,]/, "delimiter"],
    ],
    string: [
      [/[^\\"]+/, "string"],
      [/\\./, "string.escape"],
      [/"/, "string", "@pop"],
    ],
  },
});
monaco.languages.setLanguageConfiguration("json", {
  brackets: [
    ["{", "}"],
    ["[", "]"],
  ],
  autoClosingPairs: [
    { open: "{", close: "}" },
    { open: "[", close: "]" },
    { open: '"', close: '"', notIn: ["string"] },
  ],
  surroundingPairs: [
    { open: "{", close: "}" },
    { open: "[", close: "]" },
    { open: '"', close: '"' },
  ],
});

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
