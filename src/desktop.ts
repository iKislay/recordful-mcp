// The Recordful desktop app, for screenshots of a whole screen, a window or an
// area (take_screenshot with a desktop source, list_windows), and recordings of
// a screen or a window (start_recording with a desktop source), and voices
// (list_voices, generate_voice). Once the user
// turns on Settings → AI agents in the app, it opens a localhost endpoint and
// writes its port and a token to ~/.recordful/desktop-agent.json, readable only
// by that user. Nothing else connects it: no pairing, no extension.
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { BridgeError, ErrorCode } from "./protocol/errors.js";

export const desktopFile = (): string =>
  process.env.RECORDFUL_DESKTOP_AGENT_FILE ?? join(homedir(), ".recordful", "desktop-agent.json");

// recordful-ee lib/desktop.ts names the files; /api/desktop always has the latest.
const BUILDS: Record<string, string> = {
  "win32-x64": "Recordful-windows-x64.exe",
  // Windows on Arm runs x64 apps.
  "win32-arm64": "Recordful-windows-x64.exe",
  "darwin-arm64": "Recordful-arm64.dmg",
  "darwin-x64": "Recordful-x64.dmg",
  "linux-x64": "Recordful-linux-x64.AppImage",
};

/** The installer for this computer, or the download page where there is none. */
export const desktopDownload = (os: string = process.platform, arch: string = process.arch): string => {
  const file = BUILDS[`${os}-${arch}`];
  return file ? `https://recordful.app/api/desktop/${file}` : "https://recordful.app/download";
};

/**
 * Whether the desktop app looks installed: its data folder is there once it has been opened.
 * shortcut: an app since uninstalled, or installed and never opened, reads wrong; the hints cover both.
 */
export const desktopInstalled = (os: string = process.platform, home = homedir()): boolean =>
  existsSync(
    os === "win32"
      ? join(process.env.APPDATA ?? join(home, "AppData", "Roaming"), "Recordful")
      : os === "darwin"
        ? join(home, "Library", "Application Support", "Recordful")
        : join(process.env.XDG_CONFIG_HOME ?? join(home, ".config"), "Recordful"),
  );

const SWITCH = 'Settings → AI agents → "Let AI agents screenshot and record"';

/** What the agent tells the user when the app can't be reached. */
const unreachable = (why: string) => {
  const installed = desktopInstalled();
  const download = desktopDownload();
  return new BridgeError(ErrorCode.NotConnected, installed ? why : "The Recordful desktop app isn't installed on this computer.", {
    installed,
    download,
    hint: installed
      ? `Ask the user to open the Recordful desktop app and turn on ${SWITCH}, then retry. If they no longer have it: ${download}`
      : `Tell the user that anything outside the browser works best with the Recordful desktop app, and give them this exact download link: ${download} (once installed: sign in, then turn on ${SWITCH}). Then ask which they prefer: install it, or carry on with the Chrome extension. If they choose Chrome: for a recording, they pick Screen in Recordful's popup and you call start_recording without source (they answer Chrome's picker). Desktop screenshots and voices have no Chrome version. Wait for their answer.`,
  });
};

const notTurnedOn = () => unreachable("The Recordful desktop app isn't letting AI agents screenshot or record.");

/** Calls the desktop app; its JSON answer. */
export async function desktopCall(
  route: string,
  init: { method?: "GET" | "POST"; body?: unknown; signal?: AbortSignal } = {},
  timeoutMs = 120_000,
): Promise<Record<string, unknown>> {
  let agent: { port?: unknown; token?: unknown };
  try {
    agent = JSON.parse(await readFile(desktopFile(), "utf8"));
  } catch {
    throw notTurnedOn();
  }
  if (typeof agent.port !== "number" || typeof agent.token !== "string") throw notTurnedOn();
  let response: Response;
  try {
    response = await fetch(`http://127.0.0.1:${agent.port}${route}`, {
      method: init.method ?? "GET",
      headers: {
        authorization: `Bearer ${agent.token}`,
        ...(init.body === undefined ? {} : { "content-type": "application/json" }),
      },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
      signal: AbortSignal.any([AbortSignal.timeout(timeoutMs), ...(init.signal ? [init.signal] : [])]),
    });
  } catch (err) {
    if (err instanceof Error && err.name === "TimeoutError")
      throw new BridgeError(ErrorCode.Timeout, `The desktop app didn't answer within ${timeoutMs / 1000}s.`);
    if (init.signal?.aborted) throw new BridgeError(ErrorCode.Disconnected, "Cancelled.");
    throw unreachable("The Recordful desktop app isn't running.");
  }
  const data = (await response.json().catch(() => ({}))) as Record<string, unknown>;
  if (response.status === 401) throw notTurnedOn();
  if (response.status === 404)
    throw new BridgeError(ErrorCode.UnknownMethod, "This version of the Recordful desktop app can't do that yet.", {
      hint: "Ask the user to update the Recordful desktop app (https://recordful.app/download), then retry.",
    });
  if (!response.ok)
    throw new BridgeError(
      // The app names what the agent can act on; older versions only answer 400 or 500.
      Object.values(ErrorCode).find((code) => code === data.code) ??
        (response.status === 400 ? ErrorCode.InvalidParams : ErrorCode.Internal),
      typeof data.error === "string" ? data.error : `The desktop app answered ${response.status}.`,
    );
  return data;
}
