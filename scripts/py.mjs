// Runs the backend's virtual-environment Python with the given arguments (avoids shell path quoting).
import { spawnSync } from "node:child_process";
import { join } from "node:path";

const py = join("backend", ".venv", process.platform === "win32" ? "Scripts" : "bin", process.platform === "win32" ? "python.exe" : "python");
const r = spawnSync(py, process.argv.slice(2), { stdio: "inherit" });
if (r.error) console.error(`Could not run ${py}: ${r.error.message}. Run npm run setup:backend first.`);
process.exit(r.status ?? 1);
