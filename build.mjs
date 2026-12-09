import { copyFile, mkdir, readFile } from "node:fs/promises";
import { build } from "esbuild";

const readJson = async (file) => JSON.parse(await readFile(file, "utf8"));
const [manifest, pkg, lock, versions] = await Promise.all(
  ["manifest.json", "package.json", "package-lock.json", "versions.json"].map(readJson),
);
if ([pkg.version, lock.version, lock.packages[""].version].some((version) => version !== manifest.version) ||
    versions[manifest.version] !== manifest.minAppVersion) {
  throw new Error("发布版本或最低 Obsidian 版本不一致，请核对清单、锁文件和 versions.json。");
}

const license = (await readFile("LICENSE", "utf8")).trim();
await mkdir("dist", { recursive: true });
await build({
  entryPoints: ["src/main.ts"],
  outfile: "dist/main.js",
  platform: "browser",
  format: "cjs",
  target: "es2020",
  bundle: true,
  external: ["obsidian", "fs"],
  banner: { js: "/*!\n" + license + "\n*/" },
  minifySyntax: true,
  minifyWhitespace: true,
});
await copyFile("manifest.json", "dist/manifest.json");
await copyFile("styles.css", "dist/styles.css");
