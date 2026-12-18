/**
 * The per-language `register` side-effect modules under
 * `monaco-editor/languages/definitions/*` have no bundled
 * type declarations for some languages. They only register a
 * language/tokenizer with Monaco, so an empty module declaration
 * (side-effect import) is all we need.
 */
declare module "monaco-editor/languages/definitions/*/register";
