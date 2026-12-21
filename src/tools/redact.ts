const SECRET_NAME = /TOKEN|SECRET|KEY|PASSWORD/i;
// Named like a secret, but only the public name of a project.
const PUBLIC_NAMES = new Set(["SONAR_PROJECT_KEY"]);
const MIN_SECRET_CHARS = 8;

const KNOWN_SHAPES = [
  /\b(?:gh[oprsu]_|github_pat_|glpat-|xox[abp]-|sqp_|sqa_)[\w-]{10,}/g,
  /\bsk-[\w-]{20,}/g,
  /\bAKIA[A-Z0-9]{16}\b/g,
];
const URL_LOGIN = /(:\/\/)[^\s/@:]{1,200}:[^\s/@]{1,200}@/g;

export type Redact = (text: string) => string;

/** Replaces the secrets in `env`, and anything that looks like a common kind of token, with `***`. */
export function createRedactor(env: Record<string, string | undefined>): Redact {
  const secrets = Object.entries(env)
    .filter(([name]) => SECRET_NAME.test(name) && !PUBLIC_NAMES.has(name))
    .map(([, value]) => value?.trim() ?? "")
    // A short value would blank out ordinary words.
    .filter((value) => value.length >= MIN_SECRET_CHARS)
    // Longest first, or a secret that contains another would be left half visible.
    .sort((a, b) => b.length - a.length);

  return (text) => {
    let clean = text;
    for (const secret of secrets) clean = clean.replaceAll(secret, "***");
    for (const shape of KNOWN_SHAPES) clean = clean.replace(shape, "***");
    return clean.replace(URL_LOGIN, "$1***@");
  };
}
