// Lets a plain Node process, outside Vitest, import the TypeScript sources.
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const compilerOptions = { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2023 };

registerHooks({
  resolve(specifier, context, nextResolve) {
    const ours = specifier.startsWith(".") && context.parentURL?.endsWith(".ts");
    return nextResolve(ours ? specifier.replace(/\.js$/, ".ts") : specifier, context);
  },
  load(url, context, nextLoad) {
    if (!url.endsWith(".ts")) return nextLoad(url, context);
    const source = readFileSync(fileURLToPath(url), "utf8");
    const { outputText } = ts.transpileModule(source, { compilerOptions });
    return { format: "module", shortCircuit: true, source: outputText };
  },
});
