// The desktop app answers on a port of its own, chosen at its first start, so the address of
// `bside ui` does not reach it. Ask the system which port the running app listens on.
import { execFileSync } from "node:child_process";

export const DEFAULT_SERVER_URL = "http://127.0.0.1:8787";

/** The loopback port in the output of `lsof -Fn`, or `null`. */
export function desktopPortFrom(lsofOutput: string): number | null {
  const match = /^n127\.0\.0\.1:(\d+)$/m.exec(lsofOutput);
  return match ? Number(match[1]) : null;
}

export function findDesktopPort(): number | null {
  try {
    const output = execFileSync(
      "/usr/sbin/lsof",
      [
        "-nP",
        "-a",
        "+c0",
        "-c",
        "bside-desktop",
        "-iTCP",
        "-sTCP:LISTEN",
        "-Fn",
      ],
      { encoding: "utf8", timeout: 2000, stdio: ["ignore", "pipe", "ignore"] },
    );
    return desktopPortFrom(output);
  } catch {
    // lsof exits with 1 when the app is not running.
    return null;
  }
}

/** An address the person typed is used as it is. Without one, the desktop app comes first. */
export function resolveServerUrl(
  configured: string | undefined,
  findPort: () => number | null,
): string {
  const typed = (configured ?? "").trim().replace(/\/+$/, "");
  if (typed && typed !== DEFAULT_SERVER_URL) {
    return typed;
  }
  const port = findPort();
  return port ? `http://127.0.0.1:${port}` : DEFAULT_SERVER_URL;
}
