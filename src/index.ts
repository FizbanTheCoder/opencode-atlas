export { buildGraph, type BuildOptions } from "./core/graph.js";
export { scanProject, parseJsonc, type ScanResult, type ScannedFile } from "./core/scanner.js";
export { lintGraph, sortIssues } from "./core/lint.js";
export { assignGroups } from "./core/groups.js";
export * from "./core/model.js";
export { DEFAULT_CONFIG, loadConfig, mergeConfig, type AtlasConfig, type AtlasConfigInput } from "./config.js";
export { extractReferences, extractWriteSections, extractCommandPlaceholders, parsePromptInclude, type RawRef, type Registry } from "./core/parsers/references.js";
export { evaluateTaskPermission, explicitTaskRules } from "./core/parsers/permission.js";
export { parseMarkdown } from "./core/parsers/frontmatter.js";
