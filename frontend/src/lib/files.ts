export function extOf(path: string): string {
  const name = path.split("/").pop() ?? "";
  const dot = name.lastIndexOf(".");
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : "";
}

export function isNbtPath(path: string): boolean {
  const ext = extOf(path);
  return ext === "dat" || ext === "dat_old" || ext === "nbt" || ext === "schem" || ext === "schematic";
}

export function languageFor(path: string): string {
  switch (extOf(path)) {
    case "json":
      return "json";
    case "yaml":
    case "yml":
      return "yaml";
    case "toml":
    case "ini":
    case "cfg":
    case "conf":
    case "properties":
      return "ini";
    case "css":
      return "css";
    case "html":
    case "htm":
      return "html";
    case "xml":
      return "xml";
    case "md":
      return "markdown";
    case "sh":
      return "shell";
    case "js":
      return "javascript";
    case "ts":
      return "typescript";
    case "java":
      return "java";
    case "log":
      return "plaintext";
    default:
      return "plaintext";
  }
}

/** Human type label, e.g. "JAR file", "JSON file", "INI file". */
export function typeLabel(path: string, isDir: boolean): string {
  if (isDir) return "Directory";
  const ext = extOf(path);
  const known: Record<string, string> = {
    jar: "JAR file",
    zip: "ZIP archive",
    gz: "gzip archive",
    png: "PNG image",
    jpg: "JPEG image",
    jpeg: "JPEG image",
    gif: "GIF image",
    webp: "WebP image",
    json: "JSON file",
    yaml: "YAML file",
    yml: "YAML file",
    toml: "TOML file",
    ini: "INI file",
    cfg: "Config file",
    conf: "Config file",
    properties: "Properties file",
    css: "CSS file",
    html: "HTML file",
    xml: "XML file",
    md: "Markdown file",
    txt: "Text file",
    log: "Log file",
    sh: "Shell script",
    dat: "Data file",
    mca: "Region file",
  };
  if (known[ext]) return known[ext];
  return ext ? `${ext.toUpperCase()} file` : "File";
}

/** Compact lowercase label for the editor status bar, e.g. "ini file". */
export function editorTypeLabel(path: string): string {
  const ext = extOf(path);
  return ext ? `${ext} file` : "plain text";
}

export function formatModified(epoch: number | null): string {
  if (epoch == null) return "—";
  return new Date(epoch * 1000).toLocaleString(undefined, {
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function parentOf(path: string): string {
  const idx = path.lastIndexOf("/");
  return idx <= 0 ? "/data" : path.slice(0, idx);
}

export function baseName(path: string): string {
  return path.split("/").pop() ?? path;
}
