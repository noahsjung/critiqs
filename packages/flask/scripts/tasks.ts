import { fileURLToPath } from "node:url";
import { pythonPackageTasks } from "../../../scripts/python-package-tasks.ts";

export const { PACKAGE, exec, venv, release, runCli } = pythonPackageTasks(fileURLToPath(new URL("../", import.meta.url)));

if (import.meta.main) await runCli();
