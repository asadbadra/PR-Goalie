// Copies the dashboard's page files next to the compiled code, which tsc leaves out.
import { cpSync } from "node:fs";

cpSync("src/dashboard/public", "dist/dashboard/public", { recursive: true });
