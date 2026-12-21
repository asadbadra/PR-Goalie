import { realpath } from "node:fs/promises";
import { isAbsolute, join, relative } from "node:path";

/** Why an agent may not look at something. Its message goes to the model. */
export class Refused extends Error {
  override readonly name = "Refused";
}

const SECRET_NAMES = [/^\.env/i, /\.pem$/i, /\.key$/i, /^id_rsa/i];

/** The same names as git pathspecs, for commands that look at many files at once. */
export const WITHOUT_SECRETS = [".env*", "*.pem", "*.key", "id_rsa*"].flatMap((name) => [
  `:(exclude,icase,glob)**/${name}`,
  `:(exclude,icase,glob)**/${name}/**`,
]);

/** Refuses a path that by its text alone leaves the repository or names something private. */
export function checkPath(path: string): void {
  if (path.trim() === "" || /[\0\n\\]/.test(path)) throw new Refused("that is not a path");
  if (isAbsolute(path)) throw new Refused("only paths inside the repository are allowed");
  for (const part of path.split("/")) {
    if (part === "..") throw new Refused("only paths inside the repository are allowed");
    if (part.toLowerCase() === ".git") throw new Refused("git's own files are private");
    if (SECRET_NAMES.some((name) => name.test(part))) {
      throw new Refused("files that may hold secrets are private");
    }
  }
}

/** The real place of a file in the checkout, with every symbolic link followed and checked again. */
export async function resolveInside(checkout: string, path: string): Promise<string> {
  checkPath(path);
  const root = await realpath(checkout);
  let real: string;
  try {
    real = await realpath(join(root, path));
  } catch {
    throw new Refused("there is no such file");
  }
  const inside = relative(root, real);
  if (inside !== "") checkPath(inside);
  return real;
}
