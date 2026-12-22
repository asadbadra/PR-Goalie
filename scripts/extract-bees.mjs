// Takes the six bee pictures out of the approved design, where they are embedded as base64.
// Run once: node scripts/extract-bees.mjs
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";

const html = readFileSync("docs/design/hive-approved.html", "utf8");
const line = /const BEE_IMGS = (\{.*\});/.exec(html)?.[1];
if (!line) throw new Error("BEE_IMGS was not found in the design");
const images = JSON.parse(line);
mkdirSync("src/dashboard/public/bees", { recursive: true });
for (const name of ["queen", "scout", "nurse", "builder", "guard", "dancer"]) {
  const data = /^data:image\/png;base64,(.+)$/.exec(images[name])?.[1];
  if (!data) throw new Error(`no PNG for ${name}`);
  writeFileSync(`src/dashboard/public/bees/${name}.png`, Buffer.from(data, "base64"));
}
