import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

/** Project name and version, as declared in package.json. */
export function banner(): string {
  // package.json is one level up from both src/ and dist/.
  const manifest = JSON.parse(
    readFileSync(new URL("../package.json", import.meta.url), "utf8"),
  ) as { name: string; version: string };
  return `${manifest.name} ${manifest.version}`;
}

const entryPath = process.argv[1];
if (entryPath && import.meta.url === pathToFileURL(entryPath).href) {
  console.log(banner());
}
