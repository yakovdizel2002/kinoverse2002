// Produce a single file for the Supabase dashboard's wc-community editor.
import { build } from "esbuild";
import { mkdir, writeFile } from "node:fs/promises";
await mkdir("out/wc-community", { recursive: true });
const result = await build({
  entryPoints: ["supabase/index.js"],
  bundle: true,
  format: "esm",
  platform: "neutral",
  target: "es2022",
  external: ["npm:*"],
  write: false,
});
await writeFile(
  "out/wc-community/index.js",
  "// Generated from supabase/index.js and moderation.mjs. No secrets included.\n" +
    result.outputFiles[0].text,
);
console.log("Supabase dashboard bundle written to out/wc-community/index.js");
