import { copyFile, mkdir } from "node:fs/promises";
import path from "node:path";
import { build } from "esbuild";

const root = path.resolve(import.meta.dirname, "..");
const client = path.join(root, "apps/minibank/client");
const out = path.join(root, "dist/minibank");

await mkdir(out, { recursive: true });
await Promise.all([
  build({
    entryPoints: [path.join(client, "main.ts"), path.join(client, "styles.css")],
    outdir: out,
    bundle: true,
    format: "esm",
    target: "chrome149",
    sourcemap: true,
    loader: { ".woff2": "file" },
    logLevel: "warning",
  }),
  copyFile(path.join(client, "index.html"), path.join(out, "index.html")),
]);
