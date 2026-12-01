import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { BridgeServer } from "../src/bridge/BridgeServer.js";
import { loadConfig } from "../src/config.js";
import { desktopCall, desktopDownload, desktopInstalled } from "../src/desktop.js";
import { silentLogger } from "../src/logger.js";
import { createMcpServer } from "../src/mcp/createMcpServer.js";
import { memoryPairings } from "./helpers/fakeExtension.js";

// A stand-in for the Recordful desktop app's endpoint (recordful-app
// electron/agentScreenshots.ts), and the file it writes.
let dir: string;
let app: Server | null = null;
const seen: { method?: string; url?: string; auth?: string; body: unknown }[] = [];

let status: number;
let answer: unknown;

const startApp = async (first = 200, says: unknown = { ok: true, path: "/shot.png" }) => {
  status = first;
  answer = says;
  app = createServer((request: IncomingMessage, response) => {
    let body = "";
    request.on("data", (chunk) => (body += chunk));
    request.on("end", () => {
      seen.push({
        method: request.method,
        url: request.url,
        auth: request.headers.authorization,
        body: body ? JSON.parse(body) : null,
      });
      response.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(answer));
    });
  });
  await new Promise<void>((resolve) => app!.listen(0, "127.0.0.1", resolve));
  const { port } = app.address() as AddressInfo;
  writeFileSync(process.env.RECORDFUL_DESKTOP_AGENT_FILE!, JSON.stringify({ port, token: "t0ken" }));
};

const home = process.env.APPDATA;
const xdg = process.env.XDG_CONFIG_HOME;
/** The app's data folder, as it is once the app has been opened. */
const install = () => {
  const data =
    process.platform === "darwin" ? join(dir, "Library", "Application Support", "Recordful") : join(dir, "Recordful");
  mkdirSync(data, { recursive: true });
};

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "recordful-desktop-"));
  process.env.RECORDFUL_DESKTOP_AGENT_FILE = join(dir, "desktop-agent.json");
  // Where the app's data folder is looked for.
  process.env.APPDATA = dir;
  process.env.XDG_CONFIG_HOME = dir;
  if (process.platform === "darwin") process.env.HOME = dir;
  seen.length = 0;
});
afterEach(async () => {
  await new Promise<void>((resolve) => (app ? app.close(() => resolve()) : resolve()));
  app = null;
  rmSync(dir, { recursive: true, force: true });
  delete process.env.RECORDFUL_DESKTOP_AGENT_FILE;
  if (home === undefined) delete process.env.APPDATA;
  else process.env.APPDATA = home;
  if (xdg === undefined) delete process.env.XDG_CONFIG_HOME;
  else process.env.XDG_CONFIG_HOME = xdg;
});

describe("the desktop app's installer", () => {
  it("is the exact file for this computer, else the download page", () => {
    const at = "https://recordful.app/api/desktop/";
    expect(desktopDownload("win32", "x64")).toBe(`${at}Recordful-windows-x64.exe`);
    expect(desktopDownload("darwin", "arm64")).toBe(`${at}Recordful-arm64.dmg`);
    expect(desktopDownload("darwin", "x64")).toBe(`${at}Recordful-x64.dmg`);
    expect(desktopDownload("linux", "x64")).toBe(`${at}Recordful-linux-x64.AppImage`);
    expect(desktopDownload("linux", "arm64")).toBe("https://recordful.app/download");
  });

  it("is known to be needed from the app's data folder", () => {
    expect(desktopInstalled("win32", dir)).toBe(false);
    mkdirSync(join(dir, "Recordful"));
    expect(desktopInstalled("win32", dir)).toBe(true);
    expect(desktopInstalled("darwin", dir)).toBe(false);
    mkdirSync(join(dir, "Library", "Application Support", "Recordful"), { recursive: true });
    expect(desktopInstalled("darwin", dir)).toBe(true);
  });
});

describe("desktopCall", () => {
  it("without the app: the download link, and the user is asked before Chrome is used", async () => {
    await expect(desktopCall("/record")).rejects.toMatchObject({
      code: "NOT_CONNECTED",
      message: expect.stringContaining("isn't installed"),
      data: { installed: false, download: desktopDownload(), hint: expect.stringMatching(/ask which they prefer/) },
    });
  });

  it("says how to turn it on when the app hasn't written its file", async () => {
    install();
    await expect(desktopCall("/status")).rejects.toMatchObject({
      code: "NOT_CONNECTED",
      data: { installed: true, hint: expect.stringContaining("Let AI agents screenshot and record") },
    });
  });

  it("says the app isn't running when nothing answers", async () => {
    install();
    writeFileSync(process.env.RECORDFUL_DESKTOP_AGENT_FILE!, JSON.stringify({ port: 1, token: "x" }));
    await expect(desktopCall("/status")).rejects.toMatchObject({ message: expect.stringContaining("isn't running") });
  });

  it("sends the token, and takes a 401 as turned off", async () => {
    await startApp(401, { error: "unauthorized" });
    await expect(desktopCall("/status")).rejects.toMatchObject({ code: "NOT_CONNECTED" });
    expect(seen[0]?.auth).toBe("Bearer t0ken");
  });

  it("passes on the app's own code, and tells an older version to update", async () => {
    await startApp(400, { error: "Out of AI credits.", code: "OUT_OF_CREDITS" });
    await expect(desktopCall("/voice")).rejects.toMatchObject({ code: "OUT_OF_CREDITS", message: "Out of AI credits." });
    answer = { error: "no", code: "MADE_UP" };
    await expect(desktopCall("/voice")).rejects.toMatchObject({ code: "INVALID_PARAMS" });
    status = 404;
    await expect(desktopCall("/voices")).rejects.toMatchObject({
      code: "UNKNOWN_METHOD",
      data: { hint: expect.stringContaining("update") },
    });
  });
});

const connect = async () => {
  const bridge = new BridgeServer({
    port: 0,
    pairings: memoryPairings(),
    pairingTimeoutMs: 1_000,
    allowedExtensionIds: [],
    handshakeTimeoutMs: 1_000,
    heartbeatTimeoutMs: 60_000,
    logger: silentLogger,
  });
  await bridge.start();
  const server = createMcpServer({ bridge, config: { ...loadConfig({}), port: 0 }, logger: silentLogger, version: "0" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "Claude Code", version: "1" });
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  return { client, close: async () => (await client.close(), await bridge.stop()) };
};

describe("take_screenshot from the desktop", () => {
  it("asks the app for a window, with the look and who asked, without the extension", async () => {
    await startApp();
    const { client, close } = await connect();
    const result = await client.callTool({
      name: "take_screenshot",
      arguments: { source: "window", window: "Figma", look: "3d" },
    });
    await close();
    expect(result.isError).toBeFalsy();
    expect(seen).toEqual([
      {
        method: "POST",
        url: "/screenshot",
        auth: "Bearer t0ken",
        body: { source: "window", window: "Figma", look: "3d", agent: "Claude Code" },
      },
    ]);
  });

  it("list_windows reads the app's windows", async () => {
    await startApp(200, { windows: [{ app: "Figma", title: "Design" }] });
    const { client, close } = await connect();
    const result = await client.callTool({ name: "list_windows", arguments: {} });
    await close();
    expect(JSON.stringify(result.content)).toContain("Figma");
    expect(seen[0]).toMatchObject({ method: "GET", url: "/windows" });
  });

  it("records the desktop: start, pause and stop go to the app, not the extension", async () => {
    await startApp(200, { ok: true, recording: true });
    const { client, close } = await connect();
    const call = (name: string, args: Record<string, unknown> = {}) => client.callTool({ name, arguments: args });
    const started = await call("start_recording", { source: "window", window: "Figma" });
    const paused = await call("pause_recording");
    const marked = await call("add_marker", { label: "done" });
    const stopped = await call("stop_recording");
    await close();
    expect([started, paused, stopped].map((r) => r.isError)).toEqual([undefined, undefined, undefined]);
    expect(JSON.stringify(marked.content)).toContain("only in Chrome");
    expect(seen.map((s) => [s.url, s.body])).toEqual([
      ["/record", { action: "start", agent: "Claude Code", source: "window", window: "Figma" }],
      ["/record", { action: "pause", agent: "Claude Code" }],
      ["/record", { action: "stop", agent: "Claude Code" }],
    ]);
  });

  it("get_status has the download link when the app isn't there", async () => {
    const { client, close } = await connect();
    const result = await client.callTool({ name: "get_status", arguments: {} });
    await close();
    const [{ text }] = result.content as [{ text: string }];
    expect(JSON.parse(text).desktop).toMatchObject({ ok: false, installed: false, download: desktopDownload() });
  });

  it("get_status says whether the desktop app is there", async () => {
    await startApp(200, { ok: true, recorder: { recording: false, paused: false } });
    const { client, close } = await connect();
    const result = await client.callTool({ name: "get_status", arguments: {} });
    await close();
    expect(JSON.stringify(result.content)).toContain('\\"recording\\": false');
  });
});

describe("voices", () => {
  it("list_voices reads the app's", async () => {
    await startApp(200, { ready: false, next: "Ask the person to get them", voices: [{ id: "anna" }] });
    const { client, close } = await connect();
    const result = await client.callTool({ name: "list_voices", arguments: {} });
    await close();
    expect(JSON.stringify(result.content)).toContain("Ask the person to get them");
    expect(seen).toMatchObject([{ method: "GET", url: "/voices" }]);
  });

  it("generate_voice sends the line and who asked, and returns the file", async () => {
    await startApp(200, { ok: true, path: "C:/voice.wav", seconds: 2.5 });
    const { client, close } = await connect();
    const result = await client.callTool({
      name: "generate_voice",
      arguments: { text: "Hello", voice: "george", speed: 1.1, at: 3 },
    });
    await close();
    expect(JSON.stringify(result.content)).toContain("C:/voice.wav");
    expect(seen).toEqual([
      {
        method: "POST",
        url: "/voice",
        auth: "Bearer t0ken",
        body: { text: "Hello", voice: "george", speed: 1.1, at: 3, agent: "Claude Code" },
      },
    ]);
  });

  it.each([
    "NOT_SIGNED_IN",
    "OUT_OF_CREDITS",
    "CLOUD_UNREACHABLE",
    "VOICES_UNSUPPORTED",
    "VOICES_NOT_DOWNLOADED",
    "EDITOR_NOT_OPEN",
    "VOICE_BUSY",
  ])("says %s as the app does", async (code) => {
    await startApp(400, { error: `The app says ${code}.`, code });
    const { client, close } = await connect();
    const result = await client.callTool({ name: "generate_voice", arguments: { text: "Hi", voice: "anna" } });
    await close();
    expect(result.isError).toBe(true);
    const [{ text }] = result.content as [{ text: string }];
    expect(JSON.parse(text).error).toMatchObject({ code, message: `The app says ${code}.` });
  });

  it.each([{ text: " " }, { text: "a".repeat(5001) }, { speed: 1.4 }, { speed: 0.7 }, { at: -1 }])(
    "refuses a bad line before asking the app (%#)",
    async (bad) => {
      await startApp();
      const { client, close } = await connect();
      const result = await client.callTool({
        name: "generate_voice",
        arguments: { text: "Hi", voice: "anna", ...bad },
      });
      await close();
      expect(result.isError).toBe(true);
      expect(seen).toEqual([]);
    },
  );

  it("needs the app's switch on", async () => {
    const { client, close } = await connect();
    for (const [name, args] of [["list_voices", {}], ["generate_voice", { text: "Hi", voice: "anna" }]] as const) {
      const result = await client.callTool({ name, arguments: args });
      expect(result.isError).toBe(true);
      expect(JSON.stringify(result.content)).toContain("Let AI agents screenshot and record");
    }
    await close();
  });

  it("hangs up on the app when the agent cancels", async () => {
    const hungUp = new Promise<void>((resolve) => {
      app = createServer((_request, response) => response.on("close", resolve));
    });
    await new Promise<void>((resolve) => app!.listen(0, "127.0.0.1", resolve));
    const { port } = app!.address() as AddressInfo;
    writeFileSync(process.env.RECORDFUL_DESKTOP_AGENT_FILE!, JSON.stringify({ port, token: "t0ken" }));
    const { client, close } = await connect();
    const cancel = new AbortController();
    const asked = client.callTool({ name: "generate_voice", arguments: { text: "Hi", voice: "anna" } }, undefined, {
      signal: cancel.signal,
    });
    setTimeout(() => cancel.abort(), 200);
    await expect(asked).rejects.toThrow();
    await hungUp;
    await close();
  });
});
