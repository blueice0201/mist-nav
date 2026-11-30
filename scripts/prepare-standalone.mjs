import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";

mkdirSync(".next/standalone/.next", { recursive: true });
cpSync(".next/static", ".next/standalone/.next/static", { recursive: true });
cpSync("public", ".next/standalone/public", { recursive: true });
cpSync(".jobs", ".next/standalone/.jobs", { recursive: true });
mkdirSync(".next/standalone/scripts", { recursive: true });
cpSync("scripts/monitor.mjs", ".next/standalone/scripts/monitor.mjs");
cpSync("migrations", ".next/standalone/migrations", { recursive: true });

// The Next server bundles these libraries. The cron entry is plain Node and resolves them from node_modules.
const require = createRequire(import.meta.url);
const standaloneModules = ".next/standalone/node_modules";
const copied = new Set();
function packageName(specifier) {
  if (!specifier || specifier.startsWith(".") || specifier.startsWith("node:")) return "";
  const parts = specifier.split("/");
  return specifier.startsWith("@") ? `${parts[0]}/${parts[1]}` : parts[0];
}
// Locate a package directory by walking the same node_modules paths `require` uses, but
// reading package.json straight from disk. Going through `require.resolve(`${name}/package.json`)`
// throws ERR_PACKAGE_PATH_NOT_EXPORTED / ERR_PNPM_PATH_NOT_EXPORTED whenever a dependency declares
// an "exports" map without a "./package.json" entry, which fails the whole build.
function resolvePackageRoot(name) {
  for (const searchPath of require.resolve.paths(name) ?? []) {
    const manifestPath = join(searchPath, name, "package.json");
    if (existsSync(manifestPath)) return dirname(manifestPath);
  }
  try {
    let dir = dirname(require.resolve(name));
    while (dir !== dirname(dir)) {
      if (existsSync(join(dir, "package.json"))) {
        const manifest = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
        if (manifest.name === name) return dir;
      }
      dir = dirname(dir);
    }
  } catch {
    // Package is not resolvable from this entry point; fall through to a warning below.
  }
  return null;
}
function copyPackage(name) {
  if (!name || copied.has(name)) return;
  copied.add(name);
  const root = resolvePackageRoot(name);
  if (!root) {
    console.warn(`[prepare-standalone] cannot locate package "${name}", skipping`);
    return;
  }
  const destination = join(standaloneModules, name);
  mkdirSync(dirname(destination), { recursive: true });
  cpSync(root, destination, { recursive: true, dereference: true });
  const manifest = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
  for (const dependency of Object.keys(manifest.dependencies ?? {})) copyPackage(dependency);
}
function walk(dir) {
  const files = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) files.push(...walk(path));
    else if (entry.name.endsWith(".js")) files.push(path);
  }
  return files;
}
for (const file of walk(".jobs")) {
  const source = readFileSync(file, "utf8");
  for (const match of source.matchAll(/require\("([^"]+)"\)/g)) copyPackage(packageName(match[1]));
}
mkdirSync(".next/standalone/licenses/hitokoto", { recursive: true });
for (const file of ["LICENSE", "README.md", "version.json", "download-info.json"]) {
  cpSync(`src/server/data/hitokoto/${file}`, `.next/standalone/licenses/hitokoto/${file}`);
}
console.log("Standalone server and static assets are ready.");
