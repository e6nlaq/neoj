import { resolve } from "node:path";

import type { TemplateFile } from "@/lib/project/template";

/**
 * Static `?url` imports let Bun bundle these files for npm and standalone CLI
 * builds. The extra patterns add dotfiles, which glob does not match by default.
 */
const templateAssetPaths = import.meta.glob<string>(
    ["../../assets/template/**/*", "../../assets/template/**/.*", "../../assets/template/.*"],
    { eager: true, import: "default", query: "?url" },
);

const templateAssetPrefix = "../../assets/template/";

export const templateFiles: readonly TemplateFile[] = Object.entries(templateAssetPaths)
    .map(([assetPath, source]) => ({
        path: assetPath.slice(templateAssetPrefix.length),
        source: resolve(import.meta.dir, source),
    }))
    .sort((left, right) => (left.path < right.path ? -1 : left.path > right.path ? 1 : 0));
