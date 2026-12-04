// start-database.ts: runs by itself before npm run dev (the "predev" script), so pressing Run just works. Starts Docker Desktop if it is
// not running, starts the cockroachdb container if it is stopped, and waits until the database answers. It never creates or changes data.

import { execFileSync, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";

const CONTAINER = "cockroachdb";   // the local CockroachDB container with the telemetry restored (README "Quick start")
const WAIT_SECONDS = 180;

function succeeds(command: string, args: string[]): boolean {   // True when the command exits 0 within 20 s. Called by every step below
  try {
    execFileSync(command, args, { stdio: "ignore", timeout: 20_000 });
    return true;
  } catch {
    return false;
  }
}

async function waitUntil(what: string, ready: () => boolean): Promise<void> {   // Checks every 2 s until ready, or stops with a message after WAIT_SECONDS. Called by main
  for (let waited = 0; waited < WAIT_SECONDS; waited += 2) {
    if (ready()) return;
    await new Promise((resolve) => setTimeout(resolve, 2_000));
  }
  fail(`${what} did not start within ${WAIT_SECONDS} seconds.`);
}

function windowsDockerDesktop(): string | undefined {   // Docker Desktop.exe, found from the docker command (<install>\resources\bin\docker.exe), so any install folder works. Called by startDockerDesktop
  try {
    const dockerCommand = execFileSync("where", ["docker"], { encoding: "utf8", timeout: 20_000 }).split(/\r?\n/)[0].trim();
    const app = join(dirname(dockerCommand), "..", "..", "Docker Desktop.exe");
    return existsSync(app) ? app : undefined;
  } catch {
    return undefined;
  }
}

function startDockerDesktop(): void {   // Opens Docker Desktop in the background (Windows or macOS); otherwise asks to start Docker by hand. Called by main
  const windowsApp = process.platform === "win32" ? windowsDockerDesktop() : undefined;
  if (windowsApp) spawn(windowsApp, [], { detached: true, stdio: "ignore" }).unref();
  else if (process.platform === "darwin") spawn("open", ["-a", "Docker"], { detached: true, stdio: "ignore" }).unref();
  else fail("Docker is not running, and Docker Desktop was not found to start it. Start Docker, then run the dashboard again.");
}

function fail(message: string): never {   // Prints why the dashboard cannot start yet and stops. Called by the steps above and main
  console.error(`\n${message}\n`);
  process.exit(1);
}

async function main(): Promise<void> {   // Docker, then the container, then the database itself. Called when the script starts
  const host = process.env.ANALYTICS_DB_HOST ?? "127.0.0.1";
  if (!["127.0.0.1", "localhost"].includes(host)) return;   // the dashboard reads another database; nothing local to start

  if (!succeeds("docker", ["info"])) {
    console.log("Starting Docker Desktop…");
    startDockerDesktop();
    await waitUntil("Docker", () => succeeds("docker", ["info"]));
  }
  if (!succeeds("docker", ["container", "inspect", CONTAINER])) {
    fail(`There is no Docker container named "${CONTAINER}". Create it with the GameArena telemetry restored (see README "Quick start").`);
  }
  succeeds("docker", ["start", CONTAINER]);   // does nothing when it is already running
  await waitUntil("The database", () => succeeds("docker", ["exec", CONTAINER, "./cockroach", "sql", "--insecure", "-e", "SELECT 1"]));
  console.log("Database ready.");
}

main();
