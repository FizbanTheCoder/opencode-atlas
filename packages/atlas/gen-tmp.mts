import { buildGraph } from "C:/Users/lzie2/orca/workspaces/fizban_open_code_visualization/grayling/packages/atlas/src/core/graph.js";
import { loadConfig } from "C:/Users/lzie2/orca/workspaces/fizban_open_code_visualization/grayling/packages/atlas/src/config.js";
import { renderD2 } from "C:/Users/lzie2/orca/workspaces/fizban_open_code_visualization/grayling/packages/atlas/src/render/d2.js";
import { writeFileSync } from "node:fs";
const root = "C:/Users/lzie2/orca/workspaces/fizban_open_code_visualization/grayling/packages/atlas/fixtures/synthetic";
const g = await buildGraph(root, await loadConfig(root));
writeFileSync(process.argv[2]!, renderD2(g, { out: "x.d2" } as never));
