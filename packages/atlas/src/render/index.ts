import path from "node:path";
import { mkdir, writeFile } from "node:fs/promises";
import type { AtlasGraph } from "../core/model.js";
import type { RenderOptions, Renderer } from "./types.js";
import { jsonRenderer } from "./json.js";
import { d2Renderer } from "./d2.js";
import { mermaidRenderer } from "./mermaid.js";
import { obsidianRenderer } from "./obsidian.js";
import { graphifyRenderer } from "./graphify.js";

export type { RenderOptions, RenderResult, RenderedFile, Renderer } from "./types.js";

/**
 * Renderer registry. Each renderer module (d2.ts, mermaid.ts, obsidian.ts …) exports a `Renderer` and is listed here.
 * Adding a renderer = one import + one entry in this array; nothing else in the codebase changes.
 */
const renderers: Renderer[] = [jsonRenderer, d2Renderer, mermaidRenderer, obsidianRenderer, graphifyRenderer];

export function registerRenderer(renderer: Renderer): void {
  const i = renderers.findIndex((r) => r.format === renderer.format);
  if (i >= 0) renderers[i] = renderer;
  else renderers.push(renderer);
}

export function listRenderers(): readonly Renderer[] {
  return renderers;
}

export function getRenderer(format: string): Renderer {
  const r = renderers.find((x) => x.format === format);
  if (!r) throw new Error(`unknown render format "${format}" (available: ${renderers.map((x) => x.format).join(", ")})`);
  return r;
}

/** Render and write to disk. Returns the absolute paths written. */
export async function renderToDisk(graph: AtlasGraph, format: string, options: RenderOptions): Promise<{ written: string[]; note?: string }> {
  const renderer = getRenderer(format);
  const result = await renderer.render(graph, options);
  const base = path.resolve(options.out);
  const written: string[] = [];
  for (const f of result.files) {
    const target = renderer.outputKind === "dir" ? path.join(base, f.path) : path.isAbsolute(f.path) ? f.path : base;
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, f.content, "utf8");
    written.push(target);
  }
  return result.note !== undefined ? { written, note: result.note } : { written };
}
