import { copyFile, mkdir, readFile } from "node:fs/promises";
import { build } from "esbuild";

const license = (await readFile("LICENSE", "utf8")).trim();
await mkdir("dist", { recursive: true });
await build({
  entryPoints: ["src/main.ts"],
  outfile: "dist/main.js",
  platform: "browser",
  format: "cjs",
  target: "es2020",
  bundle: true,
  external: ["obsidian"],
  banner: { js: "/*!\n" + license + "\n*/" },
  minifySyntax: true,
  minifyWhitespace: true,
});
await copyFile("manifest.json", "dist/manifest.json");
await copyFile("styles.css", "dist/styles.css");
