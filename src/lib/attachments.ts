/**
 * Deciding what an attachment *is* before reading it.
 *
 * The composer used to treat every non-image file as text and call file.text(),
 * which happily turns a PDF or a DOCX into pages of mojibake that then went to
 * the model. Anything we cannot faithfully decode as UTF-8 text is rejected
 * with a reason instead.
 */
export type AttachmentKind = "image" | "text" | "pdf" | "unsupported";

export interface FileLike {
  name: string;
  type: string;
  size: number;
}

/** MIME types that are PDFs even when the browser omits or renames the type. */
const PDF_MIME_TYPES = new Set(["application/pdf", "application/x-pdf", "application/acrobat"]);

/** MIME types that are genuinely text even though they don't start with text/. */
const TEXT_MIME_TYPES = new Set([
  "application/json",
  "application/ld+json",
  "application/x-json",
  "application/xml",
  "application/xhtml+xml",
  "application/javascript",
  "application/x-javascript",
  "application/ecmascript",
  "application/typescript",
  "application/x-typescript",
  "application/yaml",
  "application/x-yaml",
  "application/toml",
  "application/x-toml",
  "application/sql",
  "application/graphql",
  "application/x-sh",
  "application/x-httpd-php",
  "application/x-ndjson",
  "application/x-www-form-urlencoded",
]);

/** Extensions we accept when the browser sends no useful MIME type. */
const TEXT_EXTENSIONS = new Set([
  "txt",
  "text",
  "md",
  "markdown",
  "mdx",
  "rst",
  "adoc",
  "json",
  "jsonc",
  "json5",
  "yaml",
  "yml",
  "toml",
  "ini",
  "cfg",
  "conf",
  "env",
  "properties",
  "csv",
  "tsv",
  "xml",
  "html",
  "htm",
  "css",
  "scss",
  "less",
  "svg",
  "js",
  "mjs",
  "cjs",
  "jsx",
  "ts",
  "mts",
  "cts",
  "tsx",
  "vue",
  "svelte",
  "astro",
  "py",
  "rb",
  "go",
  "rs",
  "java",
  "kt",
  "kts",
  "c",
  "h",
  "cc",
  "cpp",
  "cxx",
  "hpp",
  "cs",
  "php",
  "sh",
  "bash",
  "zsh",
  "fish",
  "ps1",
  "bat",
  "sql",
  "graphql",
  "gql",
  "proto",
  "tf",
  "hcl",
  "nix",
  "dockerfile",
  "makefile",
  "mk",
  "lock",
  "log",
  "diff",
  "patch",
  "tex",
  "r",
  "lua",
  "swift",
  "scala",
  "dart",
  "ex",
  "exs",
  "erl",
  "hs",
  "clj",
  "elm",
  "nim",
  "zig",
  "v",
  "pl",
  "pm",
]);

/** Files with no extension but a conventional text name. */
const TEXT_FILENAMES = new Set([
  "dockerfile",
  "makefile",
  "gemfile",
  "rakefile",
  "procfile",
  "license",
  "readme",
  "changelog",
  ".gitignore",
  ".dockerignore",
  ".editorconfig",
  ".env",
]);

function baseName(name: string): string {
  return name.toLowerCase().split(/[\\/]/).pop() ?? "";
}

function extensionOf(name: string): string {
  const base = baseName(name);
  const dot = base.lastIndexOf(".");
  return dot === -1 ? "" : base.slice(dot + 1);
}

/**
 * Classifies a file for the composer. Images are read as blobs and sent as
 * image parts; text is decoded inline; everything else is refused.
 */
export function classifyAttachment(file: FileLike): AttachmentKind {
  const type = file.type.toLowerCase().split(";")[0]?.trim() ?? "";
  const extension = extensionOf(file.name);

  if (type.startsWith("image/")) return "image";
  if (PDF_MIME_TYPES.has(type) || extension === "pdf") return "pdf";
  if (type.startsWith("text/")) return "text";
  if (TEXT_MIME_TYPES.has(type)) return "text";
  if (TEXT_FILENAMES.has(baseName(file.name))) return "text";

  if (TEXT_EXTENSIONS.has(extension)) return "text";

  return "unsupported";
}

/** A short, user-facing explanation for a refused file. */
export function unsupportedAttachmentReason(file: FileLike): string {
  const type = file.type.toLowerCase();
  const name = file.name || "This file";

  if (type.startsWith("audio/")) {
    return `${name} is audio. Attach a text transcript instead.`;
  }
  if (type.startsWith("video/")) {
    return `${name} is video. Attach a transcript or a screenshot instead.`;
  }
  if (type.startsWith("application/")) {
    return `${name} looks like a binary file, so it can't be read as text.`;
  }
  return `${name} isn't a text, image, or PDF file, so it can't be attached.`;
}
