import type { AtlasGraph } from "../core/model.js";

/**
 * Contract for every renderer (PLAN §3 phase 2). Renderers read ONLY the AtlasGraph — never project files.
 * A renderer returns files to write; the caller (CLI `render`, watcher) decides where they go.
 */
export interface RenderOptions {
  /** Output path given by the user: a file for single-file formats, a directory for multi-file ones (obsidian). */
  out: string;
  /** Include edges with source "llm" (dashed in diagrams). Default true. */
  includeLlm?: boolean;
  /** Restrict to these groups (empty = all). */
  groups?: string[];
  /** Restrict to these node kinds (empty = all). */
  kinds?: string[];
  /** Only nodes that have lint issues, plus their neighbours. */
  onlyIssues?: boolean;
}

export interface RenderedFile {
  /** Absolute or out-relative path. Multi-file renderers return paths relative to `options.out`. */
  path: string;
  content: string;
}

export interface RenderResult {
  files: RenderedFile[];
  /** Optional one-line note for the CLI (e.g. "d2 binary found, svg written"). */
  note?: string;
}

export interface Renderer {
  /** Value of `--format`. */
  format: string;
  /** "file" → `out` is a file path; "dir" → `out` is a directory. */
  outputKind: "file" | "dir";
  description: string;
  render(graph: AtlasGraph, options: RenderOptions): Promise<RenderResult>;
}
