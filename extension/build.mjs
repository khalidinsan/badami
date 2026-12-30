// Builds the browser extension into the resources of the app, one folder per browser family.
import { build } from "esbuild";
import { cp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";

const here = path.dirname(fileURLToPath(import.meta.url));
const src = path.join(here, "src");

/** The app's own colours and shadows, so the popup never drifts away from it. */
async function tokens() {
  const css = await readFile(path.join(here, "../src/index.css"), "utf8");
  const block = (start) => {
    const from = css.indexOf(start);
    const open = css.indexOf("{", from);
    const close = css.indexOf("\n}", open);
    if (from < 0 || close < 0) throw new Error(`"${start}" is missing in src/index.css`);
    return css.slice(open + 1, close).trim();
  };
  return `:root{${block("@theme {")}${block("\n:root {")}}\n@media (prefers-color-scheme:dark){:root{${block("\n.dark {")}}}\n`;
}

const shared = await tokens();

for (const target of ["chromium", "firefox"]) {
  const out = path.join(here, "../src-tauri/resources/browser-extension", target);
  await rm(out, { recursive: true, force: true });
  await mkdir(out, { recursive: true });
  await build({
    entryPoints: {
      background: path.join(src, "background.ts"),
      fill: path.join(src, "content/fill.ts"),
      watch: path.join(src, "content/watch.ts"),
      popup: path.join(src, "popup/popup.ts"),
      // Firefox can't tell if the menu in a page is really seen, so it has none.
      ...(target === "chromium" && { inline: path.join(src, "content/inline.ts"), menu: path.join(src, "menu/menu.ts") }),
    },
    loader: { ".png": "binary" },
    outdir: out,
    bundle: true,
    format: "iife",
    minify: true,
    target: target === "firefox" ? "firefox142" : "chrome127",
    define: { FIREFOX: String(target === "firefox") },
    logLevel: "warning",
  });
  for (const page of target === "chromium" ? ["popup", "menu"] : ["popup"]) {
    await build({
      stdin: { contents: shared + (await readFile(path.join(src, page, `${page}.css`), "utf8")), loader: "css" },
      outfile: path.join(out, `${page}.css`),
      minify: true,
      logLevel: "warning",
    });
    await cp(path.join(src, page, `${page}.html`), path.join(out, `${page}.html`));
  }
  await cp(path.join(here, "icons"), path.join(out, "icons"), { recursive: true });
  const manifest = JSON.parse(await readFile(path.join(here, `manifest.${target}.json`), "utf8"));
  await writeFile(path.join(out, "manifest.json"), JSON.stringify(manifest, null, 2));
}
