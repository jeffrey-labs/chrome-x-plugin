import { build } from "vite";
import { cp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const dist = resolve(root, "dist");
// Development builds identify themselves so only they connect to the local reload server.
const isDevelopment = process.env.EXTENSION_DEV === "1";

await rm(dist, { recursive: true, force: true });
await mkdir(resolve(dist, "options"), { recursive: true });
await mkdir(resolve(dist, "offscreen"), { recursive: true });
const manifest = JSON.parse(await readFile(resolve(root, "manifest.json"), "utf8"));
if (isDevelopment) {
  manifest.version_name = `${manifest.version}-dev`;
  manifest.host_permissions = [
    ...new Set([
      ...(manifest.host_permissions ?? []),
      "http://127.0.0.1:17373/*"
    ])
  ];
}
await Promise.all([
  writeFile(resolve(dist, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`),
  cp(resolve(root, "src/options/index.html"), resolve(dist, "options/index.html")),
  cp(resolve(root, "src/options/styles.css"), resolve(dist, "options/styles.css")),
  cp(resolve(root, "src/offscreen/index.html"), resolve(dist, "offscreen/index.html"))
]);

for (const [name, entry] of [
  ["content", "src/content/index.ts"],
  ["intercept", "src/content/intercept-main.ts"],
  ["intercept-bridge", "src/content/intercept-bridge.ts"],
  ["service-worker", "src/background/service-worker.ts"],
  ["options/options", "src/options/index.ts"],
  ["offscreen/offscreen", "src/offscreen/index.ts"]
]) {
  await build({
    configFile: false,
    root,
    build: {
      outDir: dist,
      emptyOutDir: false,
      minify: false,
      lib: {
        entry: resolve(root, entry),
        name: `XSpaces_${String(name).replace(/\W/g, "_")}`,
        formats: ["iife"],
        fileName: () => `${name}.js`
      }
    }
  });
}
