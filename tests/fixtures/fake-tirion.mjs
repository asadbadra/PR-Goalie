// Stands in for the Tirion CLI in tests. The task text on standard input picks the behaviour.
import { spawn, spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const args = process.argv.slice(2);
const flag = (name) => args[args.indexOf(name) + 1];
const task = readFileSync(0, "utf8").trim();
const checkout = flag("--cd");

function finish(exitCode, report) {
  writeFileSync(flag("--result-file"), JSON.stringify(report));
  process.exit(exitCode);
}
const completed = (final_text) => finish(0, { outcome: { status: "completed" }, final_text });

switch (task) {
  case "create file":
    writeFileSync(join(checkout, "hello.txt"), "hi");
    completed("Created hello.txt.");
    break;
  case "fail":
    finish(1, { outcome: { status: "failed" }, error: "Could not do it." });
    break;
  case "lose connection":
    finish(75, { outcome: { status: "failed" }, error: "Connection lost." });
    break;
  case "time out":
    finish(143, { outcome: { status: "cancelled" } });
    break;
  case "sleep": {
    // Ignores its own --timeout, with a process of its own running, as a hung Tirion would.
    const nap = "setTimeout(() => {}, 30_000)";
    const child = spawn(process.execPath, ["-e", nap], { stdio: "ignore" });
    writeFileSync(join(checkout, "pids.json"), JSON.stringify([process.pid, child.pid]));
    setTimeout(() => {}, 30_000);
    break;
  }
  case "exit 0 without a result":
    process.exit(0);
    break;
  case "exit 0 with a broken result":
    writeFileSync(flag("--result-file"), '{"outcome":');
    process.exit(0);
    break;
  case "push": {
    // A fixed path, not a name looked up through PATH.
    const push = spawnSync("/usr/bin/git", ["push", "origin", "HEAD:refs/heads/pushed"], {
      cwd: checkout,
      encoding: "utf8",
    });
    completed(`push exit ${push.status}: ${push.stderr}`);
    break;
  }
  case "show env":
    completed(Object.keys(process.env).join(","));
    break;
  case "show args":
    completed(args.join(" "));
    break;
  default:
    finish(1, { outcome: { status: "failed" }, error: `Unknown task: ${task}` });
}
