import type { Command } from "commander";
import { testProvider } from "./client-factory.js";
import { doctor, type DoctorFinding } from "./doctor.js";
import { setProvider, setRoleBinding, type Scope } from "./edit.js";
import { listModels } from "./models.js";
import { formatOrigin, resolveSettings, type ExtraLayer, type ResolvedSettings } from "./resolve.js";
import { HARNESSES, PROVIDER_TYPES, isRole, toolSpec, validateCredential, type CredentialSource, type ProviderConfig, type ProviderType, type Role, type Tool } from "./settings.js";
import { readUsage, summarizeUsage } from "./usage.js";

export interface ProvidersCliOptions {
  tool: Tool;
  /** Project root for the project layer (default: cwd; atlas passes the scanned directory). */
  projectRoot?: () => string;
  log?: (line: string) => void;
  error?: (line: string) => void;
  /** Extra project-level layers for a project root (agent-eval: the `llm:` section of agent-eval.config.yaml). */
  extraLayers?: (projectRoot: string) => ExtraLayer[];
}

const pad = (s: string, n: number) => (s.length >= n ? s : s + " ".repeat(n - s.length));

/** Text report of `providers list`. */
export function formatProviderList(r: ResolvedSettings): string {
  const lines: string[] = [];
  lines.push(`${r.tool} — LLM providers and roles`);
  lines.push(`user file:    ${r.files.user.path}${r.files.user.exists ? "" : "  (missing)"}${r.files.user.error ? "  ERROR: " + r.files.user.error : ""}`);
  lines.push(`project file: ${r.files.project.path}${r.files.project.exists ? "" : "  (missing)"}${r.files.project.error ? "  ERROR: " + r.files.project.error : ""}`);
  for (const e of r.files.extended) lines.push(`extends:      ${e.path}${e.exists ? "" : "  (missing)"}`);
  if (!r.files.user.exists && !r.files.project.exists) {
    // Both files are missing — and that is not a problem: the built-in defaults (the OpenCode
    // harness) are used. Saying so stops "(missing)" from reading like something to repair (#58).
    const firstRole = toolSpec(r.tool).roles[0];
    lines.push("");
    lines.push("nothing configured — roles use the built-in defaults (OpenCode harness).");
    lines.push("Create a file only to change the provider or the model:");
    lines.push(`  ${r.tool} providers set --role ${firstRole} --provider anthropic --scope user`);
  }
  lines.push(`usage log:    ${r.usage.logFile}  [${formatOrigin(r.usage.origin)}]`);
  lines.push("");
  lines.push(`${pad("PROVIDER", 16)}${pad("TYPE", 18)}${pad("CREDENTIAL", 48)}${pad("STATUS", 12)}${pad("ORIGIN", 10)}DEFAULT MODEL`);
  for (const p of r.providers) {
    const cred = `${credentialLabel(p.credential)}${p.status.masked ? ` ${p.status.masked}` : ""}`;
    lines.push(`${pad(p.id, 16)}${pad(p.type, 18)}${pad(cred.slice(0, 47), 48)}${pad(p.status.available ? "available" : "missing", 12)}${pad(p.origin.layer, 10)}${p.defaultModel ?? "-"}`);
    lines.push(`${" ".repeat(16)}  ${p.status.detail}${p.credentialOrigin.layer !== p.origin.layer ? `  (key from ${p.credentialOrigin.source})` : ""}`);
  }
  lines.push("");
  lines.push(`${pad("ROLE", 16)}${pad("PROVIDER", 16)}${pad("MODEL", 40)}ORIGIN`);
  for (const role of Object.values(r.roles)) {
    lines.push(`${pad(role.role, 16)}${pad(role.provider, 16)}${pad(role.model || "(harness default)", 40)}${formatOrigin(role.origin)}${role.modelOrigin.source && role.modelOrigin.source !== role.origin.source ? `; model: ${formatOrigin(role.modelOrigin)}` : ""}`);
  }
  if (r.warnings.length) {
    lines.push("");
    for (const w of r.warnings) lines.push(`warning: ${w}`);
  }
  return lines.join("\n");
}

export function credentialLabel(c: CredentialSource): string {
  switch (c.kind) {
    case "env":
      return `env $${c.name}`;
    case "file":
      return `file ${c.path}`;
    case "harness":
      return `harness ${c.harness}`;
    case "inline":
      return "inline";
  }
}

export function formatDoctor(findings: DoctorFinding[]): string {
  return findings.map((f) => `${pad(f.level.toUpperCase(), 6)} ${f.provider ? `[${f.provider}] ` : f.role ? `[role ${f.role}] ` : ""}${f.message}`).join("\n");
}

/** Parses `--credential env:NAME | file:PATH | harness:opencode | inline:VALUE`. */
export function parseCredentialSpec(spec: string): CredentialSource {
  const i = spec.indexOf(":");
  if (i <= 0) throw new Error(`--credential: expected kind:value (env:NAME | file:PATH | harness:opencode|claude-code | inline:KEY), got "${spec}"`);
  const kind = spec.slice(0, i);
  const value = spec.slice(i + 1);
  if (kind === "env") return validateCredential({ kind, name: value }, "provider");
  if (kind === "file") return validateCredential({ kind, path: value }, "provider");
  if (kind === "harness") return validateCredential({ kind, harness: value }, "provider");
  if (kind === "inline") return validateCredential({ kind, value }, "provider");
  throw new Error(`--credential: unknown kind "${kind}" (env | file | harness | inline)`);
}

/**
 * Attaches `providers list|doctor|models|set|test|usage` to a commander program — the same commands for
 * `atlas providers …` and `agent-eval providers …`, differing only in the tool (files, roles, env prefix).
 */
export function attachProvidersCli(parent: Command, options: ProvidersCliOptions): Command {
  const log = options.log ?? ((l: string) => console.log(l));
  const error = options.error ?? ((l: string) => console.error(l));
  const root = () => options.projectRoot?.() ?? process.cwd();
  const spec = toolSpec(options.tool);
  const providers = parent.command("providers").description(`LLM providers, credentials and model per role for ${options.tool} (${spec.roles.join(", ")})`);
  const resolve = (opts: { project?: string }) => {
    const projectRoot = opts.project ?? root();
    return resolveSettings({ tool: options.tool, projectRoot, ...(options.extraLayers ? { extraLayers: options.extraLayers(projectRoot) } : {}) });
  };

  providers
    .command("list")
    .description("show providers (credential source + status, masked key), role bindings and where each value comes from")
    .option("-p, --project <dir>", "project root (project layer)")
    .option("--json", "machine-readable (keys masked)")
    .action((opts: { project?: string; json?: boolean }) => {
      const r = resolve(opts);
      log(opts.json ? JSON.stringify(publicView(r), null, 2) : formatProviderList(r));
    });

  providers
    .command("doctor")
    .description("check credentials, inline keys, key files inside the repo, raw keys in output files")
    .option("-p, --project <dir>", "project root")
    .option("--scan <files...>", "extra files to scan for raw keys (graph.json, logs)")
    .action((opts: { project?: string; scan?: string[] }) => {
      const r = resolve(opts);
      const findings = doctor(r, { ...(opts.scan ? { scanFiles: opts.scan } : {}) });
      log(formatDoctor(findings));
      if (findings.some((f) => f.level === "error")) process.exitCode = 1;
    });

  providers
    .command("models")
    .description("list model ids a provider offers (Anthropic /v1/models, OpenAI-compatible /models, `opencode models`)")
    .argument("[provider]", "provider id (default: every provider with an available credential)")
    .option("-p, --project <dir>", "project root")
    .option("--filter <text>", "only ids containing this text")
    .action(async (providerId: string | undefined, opts: { project?: string; filter?: string }) => {
      const r = resolve(opts);
      const targets = providerId ? [r.providers.find((p) => p.id === providerId)] : r.providers.filter((p) => p.status.available);
      if (providerId && !targets[0]) throw new Error(`unknown provider "${providerId}" (configured: ${r.providers.map((p) => p.id).join(", ")})`);
      for (const p of targets) {
        if (!p) continue;
        try {
          const list = await listModels(p);
          const models = opts.filter ? list.models.filter((m) => m.includes(opts.filter!)) : list.models;
          log(`${p.id} (${list.source}${list.warning ? `; ${list.warning}` : ""}): ${models.length} models`);
          for (const m of models) log(`  ${m}`);
        } catch (err) {
          error(`${p.id}: ${err instanceof Error ? err.message : String(err)}`);
          process.exitCode = 1;
        }
      }
    });

  providers
    .command("set")
    .description("bind a role to a provider/model, or add/replace a provider — writes the user or project YAML")
    .option("-p, --project <dir>", "project root")
    .option("--scope <scope>", "user | project (default: project)", "project")
    .option("--role <role>", `role to bind (${spec.roles.join(" | ")})`)
    .option("--provider <id>", "provider id (role binding, or the provider being defined)")
    .option("--model <id>", "model id for the role (empty = provider default)")
    .option("--max-tokens <n>", "role max tokens")
    .option("--temperature <n>", "role temperature")
    .option("--type <type>", `define a provider of this type (${PROVIDER_TYPES.join(" | ")})`)
    .option("--credential <spec>", `provider credential: env:NAME | file:PATH | harness:${HARNESSES.join("|")} | inline:KEY`)
    .option("--base-url <url>", "provider base URL (openai-compatible)")
    .option("--default-model <id>", "provider default model")
    .option("--header <k=v...>", "extra HTTP headers for the provider")
    .action((opts: { project?: string; scope: string; role?: string; provider?: string; model?: string; maxTokens?: string; temperature?: string; type?: string; credential?: string; baseUrl?: string; defaultModel?: string; header?: string[] }) => {
      const scope = opts.scope as Scope;
      if (scope !== "user" && scope !== "project") throw new Error(`--scope must be user or project`);
      const target = { tool: options.tool, scope, projectRoot: opts.project ?? root() };
      if (opts.type) {
        if (!opts.provider) throw new Error("--type needs --provider <id>");
        if (!opts.credential) throw new Error("--type needs --credential <spec>");
        const headers = Object.fromEntries((opts.header ?? []).map((h) => {
          const i = h.indexOf("=");
          if (i <= 0) throw new Error(`--header: expected k=v, got "${h}"`);
          return [h.slice(0, i), h.slice(i + 1)];
        }));
        const def: ProviderConfig = { id: opts.provider, type: opts.type as ProviderType, credential: parseCredentialSpec(opts.credential), ...(opts.baseUrl ? { baseUrl: opts.baseUrl } : {}), ...(opts.defaultModel ? { defaultModel: opts.defaultModel } : {}), ...(Object.keys(headers).length ? { headers } : {}) };
        const res = setProvider(target, def);
        log(`provider ${res.provider.id} (${res.provider.type}) written to ${res.file}`);
        if (!opts.role) return;
      }
      if (!opts.role) throw new Error("nothing to do: pass --role <role> [--provider --model] or --type … to define a provider");
      if (!isRole(opts.role) || !spec.roles.includes(opts.role)) throw new Error(`--role must be one of ${spec.roles.join(", ")}`);
      const patch: Partial<{ provider: string; model: string; maxTokens: number; temperature: number }> = {};
      if (opts.provider) patch.provider = opts.provider;
      if (opts.model !== undefined) patch.model = opts.model;
      if (opts.maxTokens !== undefined) patch.maxTokens = Number(opts.maxTokens);
      if (opts.temperature !== undefined) patch.temperature = Number(opts.temperature);
      const res = setRoleBinding(target, opts.role as Role, patch);
      log(`${res.role} → ${res.binding.provider}${res.binding.model ? ` / ${res.binding.model}` : " (provider default model)"}  written to ${res.file}`);
      const r = resolve(opts);
      if (!r.providers.some((p) => p.id === res.binding.provider)) error(`warning: provider "${res.binding.provider}" is not defined — add it with providers set --type … or check the spelling`);
    });

  providers
    .command("test")
    .description("one cheap completion per provider (\"pong\") — proves the credential and the model; logged to the usage file")
    .argument("[provider]", "provider id (default: providers bound to a role)")
    .option("-p, --project <dir>", "project root")
    .option("--model <id>", "model to test (default: the provider's default model)")
    .action(async (providerId: string | undefined, opts: { project?: string; model?: string }) => {
      const r = resolve(opts);
      const ids = providerId ? [providerId] : [...new Set(Object.values(r.roles).map((x) => x.provider))];
      let failed = 0;
      for (const id of ids) {
        const res = await testProvider(r, id, { ...(opts.model ? { model: opts.model } : {}), caller: `${options.tool} providers test` });
        if (res.ok) log(`${pad(res.provider, 16)} ok    ${res.model}  ${res.latencyMs}ms  tokens in ${res.usage?.input ?? 0} / out ${res.usage?.output ?? 0}${res.usage?.cost !== undefined ? `  $${res.usage.cost.toFixed(5)}` : ""}  "${res.text ?? ""}"`);
        else {
          failed++;
          error(`${pad(res.provider, 16)} FAIL  ${res.model || "(default model)"}  ${res.error ?? ""}`);
        }
      }
      if (failed) process.exitCode = 1;
    });

  providers
    .command("usage")
    .description("token/cost summary from the usage log")
    .option("-p, --project <dir>", "project root")
    .option("--days <n>", "window in days", "7")
    .option("--all-tools", "include the other tool's calls too")
    .option("--json", "machine-readable")
    .action((opts: { project?: string; days: string; allTools?: boolean; json?: boolean }) => {
      const r = resolve(opts);
      const since = new Date(Date.now() - Number(opts.days) * 86_400_000);
      const records = readUsage({ logFile: r.usage.logFile, since, ...(opts.allTools ? {} : { tool: options.tool }) });
      const summary = summarizeUsage(records);
      if (opts.json) return log(JSON.stringify({ logFile: r.usage.logFile, since: since.toISOString(), ...summary }, null, 2));
      log(`usage (${opts.days} days, ${r.usage.logFile}): ${summary.total.calls} calls, in ${summary.total.usage.input} / out ${summary.total.usage.output} tokens, $${summary.total.cost.toFixed(4)}${summary.total.unknownCostCalls ? ` (+${summary.total.unknownCostCalls} calls without cost)` : ""}`);
      for (const b of summary.buckets) log(`  ${pad(b.tool ?? "", 11)}${pad(b.role ?? "", 14)}${pad(b.provider ?? "", 14)}${pad(b.model ?? "", 36)}${String(b.calls).padStart(5)} calls  in ${String(b.usage.input).padStart(8)}  out ${String(b.usage.output).padStart(7)}  $${b.cost.toFixed(4)}`);
    });

  return providers;
}

/** JSON view with keys masked (what `--json` and the dashboard API return). */
export function publicView(r: ResolvedSettings) {
  return {
    tool: r.tool,
    projectRoot: r.projectRoot,
    files: r.files,
    usage: r.usage,
    warnings: r.warnings,
    providers: r.providers.map((p) => ({
      id: p.id,
      type: p.type,
      ...(p.baseUrl ? { baseUrl: p.baseUrl } : {}),
      ...(p.defaultModel ? { defaultModel: p.defaultModel } : {}),
      ...(p.headers ? { headers: p.headers } : {}),
      ...(p.pricing ? { pricing: p.pricing } : {}),
      credential: p.credential.kind === "inline" ? { kind: "inline" as const, value: p.status.masked ?? "…" } : p.credential,
      credentialLabel: credentialLabel(p.credential),
      origin: p.origin,
      credentialOrigin: p.credentialOrigin,
      status: p.status,
    })),
    roles: r.roles,
  };
}

export type PublicSettingsView = ReturnType<typeof publicView>;
