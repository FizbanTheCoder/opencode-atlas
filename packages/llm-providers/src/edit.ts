import path from "node:path";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { Document, parseDocument } from "yaml";
import { projectSettingsPath, userSettingsPath, validateProvider, validateRoleBinding, validateSettings, type LlmSettingsInput, type ProviderConfig, type Role, type RoleBinding, type Tool } from "./settings.js";

export type Scope = "user" | "project";

export interface EditTarget {
  tool: Tool;
  scope: Scope;
  projectRoot?: string;
  /** Explicit file (tests). */
  file?: string;
  env?: NodeJS.ProcessEnv;
}

export function settingsFileFor(target: EditTarget): string {
  if (target.file) return target.file;
  return target.scope === "user" ? userSettingsPath(target.tool, target.env ?? process.env) : projectSettingsPath(target.tool, target.projectRoot ?? process.cwd());
}

/** Loads the YAML as a document (comments preserved); a missing file starts as `version: 1`. */
function loadDoc(file: string): Document {
  if (!existsSync(file)) {
    const doc = new Document({ version: 1 });
    doc.commentBefore = ` LLM provider settings — edited by \`providers set\`; see packages/llm-providers/README.md`;
    return doc;
  }
  const doc = parseDocument(readFileSync(file, "utf8"));
  if (doc.errors.length) throw new Error(`${file}: ${doc.errors[0]!.message}`);
  validateSettings(doc.toJS() as unknown, file); // fail before writing to a broken file
  if (!doc.has("version")) doc.set("version", 1);
  return doc;
}

function saveDoc(file: string, doc: Document): void {
  validateSettings(doc.toJS() as unknown, file);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, doc.toString({ lineWidth: 0 }), "utf8");
}

export interface SetRoleResult {
  file: string;
  role: Role;
  binding: RoleBinding;
}

/** `providers set --role enrich --provider opencode --model opencode/claude-sonnet-5-5`: merges into the role (keeps other fields). */
export function setRoleBinding(target: EditTarget, role: Role, patch: Partial<RoleBinding> & { provider?: string }): SetRoleResult {
  const file = settingsFileFor(target);
  const doc = loadDoc(file);
  const current = (doc.toJS() as LlmSettingsInput | null)?.roles?.[role];
  const merged: Record<string, unknown> = { ...(current ?? {}) };
  if (patch.provider) {
    if (merged.provider !== patch.provider && !patch.model) delete merged.model;
    merged.provider = patch.provider;
  }
  if (patch.model !== undefined) {
    if (patch.model) merged.model = patch.model;
    else delete merged.model;
  }
  if (patch.maxTokens !== undefined) merged.maxTokens = patch.maxTokens;
  if (patch.temperature !== undefined) merged.temperature = patch.temperature;
  if (!merged.provider) throw new Error(`role ${role}: a provider is required when the role has no binding in ${file}`);
  const binding = validateRoleBinding(merged, role);
  doc.setIn(["roles", role], binding);
  saveDoc(file, doc);
  return { file, role, binding };
}

/** Adds or replaces a provider definition in the file (by id). */
export function setProvider(target: EditTarget, provider: ProviderConfig): { file: string; provider: ProviderConfig } {
  const file = settingsFileFor(target);
  const doc = loadDoc(file);
  const validated = validateProvider(provider, 0);
  const list = (doc.toJS() as LlmSettingsInput | null)?.providers;
  const next = [...(list ?? []).filter((p) => p.id !== validated.id), validated];
  doc.set("providers", next);
  saveDoc(file, doc);
  return { file, provider: validated };
}

export function removeProvider(target: EditTarget, id: string): { file: string; removed: boolean } {
  const file = settingsFileFor(target);
  if (!existsSync(file)) return { file, removed: false };
  const doc = loadDoc(file);
  const list = (doc.toJS() as LlmSettingsInput | null)?.providers;
  if (!list?.some((p) => p.id === id)) return { file, removed: false };
  doc.set(
    "providers",
    list.filter((p) => p.id !== id),
  );
  saveDoc(file, doc);
  return { file, removed: true };
}

export function setUsageLog(target: EditTarget, logFile: string | undefined): { file: string } {
  const file = settingsFileFor(target);
  const doc = loadDoc(file);
  if (logFile) doc.setIn(["usage", "logFile"], logFile);
  else doc.delete("usage");
  saveDoc(file, doc);
  return { file };
}
