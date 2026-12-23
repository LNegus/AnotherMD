// Dev servers for playwright.config.ts (`pnpm test:e2e`), and for any other
// Playwright config that drives the app.
//
// Several test runs can be going at once, one per git worktree. Each run
// starts its own Vite dev server on a port the OS says is free, and talks only
// to that server:
//   - The port is kept in an environment variable. Playwright evaluates the
//     config again in every worker process, and workers inherit the runner's
//     environment, so they all read the port the runner picked.
//   - vite.config.ts reads ANOTHERMD_PORT, and strictPort makes Vite exit
//     rather than move to another port.
//   - reuseExistingServer is false, so Playwright refuses to start if
//     anything already answers at the URL.
//   - Vite and Playwright both use 127.0.0.1. `localhost` can resolve to ::1
//     or 127.0.0.1, and two servers can hold one port number on the two.
// So if another process takes the port between the pick and Vite binding it,
// the run fails before any test runs. It never tests another run's server.
import { createServer, type AddressInfo, type Server } from "node:net";
import { ENGINE_ENV, engineFromEnv } from "./src/editor/engines.ts";

const HOST = "127.0.0.1";

/**
 * For each environment variable in `names`: its port if set, otherwise a
 * free port, which is then written to the variable. The free ports are
 * picked together, so they differ from each other.
 */
export async function reservePorts(names: readonly string[]): Promise<number[]> {
  const unset = names.filter((name) => !process.env[name]);
  const free = await freePorts(unset.length);
  unset.forEach((name, i) => (process.env[name] = String(free[i])));
  return names.map(portFromEnv);
}

/** `http://127.0.0.1:<port>` for the port in environment variable `name`. */
export function serverURL(name: string): string {
  return `http://${HOST}:${portFromEnv(name)}`;
}

function portFromEnv(name: string): number {
  const raw = process.env[name] ?? "";
  const port = Number(raw);
  if (!/^\d+$/.test(raw) || port < 1 || port > 65535)
    throw new Error(`${name}=${raw} is not a port number (1-65535)`);
  return port;
}

// Listen on port 0 so the OS picks, and hold every listener open until all
// are picked.
async function freePorts(count: number): Promise<number[]> {
  const servers = await Promise.all(
    Array.from(
      { length: count },
      () =>
        new Promise<Server>((resolve, reject) => {
          const server = createServer();
          server.once("error", reject);
          server.listen(0, HOST, () => resolve(server));
        }),
    ),
  );
  const ports = servers.map((s) => (s.address() as AddressInfo).port);
  await Promise.all(
    servers.map((s) => new Promise((resolve) => s.close(resolve))),
  );
  return ports;
}

/**
 * `pnpm dev` on the port in environment variable `portVar`, in Vite mode
 * `mode` if given. Playwright waits until `path` answers.
 *
 * Built with the editor engine ANOTHERMD_ENGINE names: CodeMirror 6, the
 * only one (src/editor/engines.ts). It's passed on explicitly, so the server
 * and the specs, which read the same variable (e2e/engine.ts), agree, and
 * `muya` (an earlier engine, since removed) or any other unknown name fails
 * here, before any server starts.
 */
export function devServer(portVar: string, path: string, mode?: string) {
  return {
    command: `pnpm dev --host ${HOST}${mode ? ` --mode ${mode}` : ""}`,
    env: {
      ANOTHERMD_PORT: String(portFromEnv(portVar)),
      [ENGINE_ENV]: engineFromEnv(process.env[ENGINE_ENV]),
    },
    url: `${serverURL(portVar)}${path}`,
    reuseExistingServer: false,
    // Vite's banner shows the URL each run's server is on.
    stdout: "pipe" as const,
    timeout: 120_000,
  };
}
