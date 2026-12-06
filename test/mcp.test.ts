import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, describe, expect, it } from "vitest";
import { BridgeServer } from "../src/bridge/BridgeServer.js";
import { loadConfig } from "../src/config.js";
import { silentLogger } from "../src/logger.js";
import { createMcpServer } from "../src/mcp/createMcpServer.js";
import { connectFakeExtension, memoryPairings, type FakeExtension, type Handler } from "./helpers/fakeExtension.js";

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) await fn();
});

const setup = async (handlers?: Record<string, Handler>) => {
  const config = { ...loadConfig({}), port: 0, connectWaitMs: 200 };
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
  cleanups.push(() => bridge.stop());

  let extension: FakeExtension | null = null;
  if (handlers) {
    extension = connectFakeExtension({ port: bridge.address!.port, handlers });
    cleanups.push(() => extension?.close());
    await extension.ready;
  }

  const server = createMcpServer({ bridge, config, logger: silentLogger, version: "0.0.0-test" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "test", version: "0.0.0" });
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  cleanups.push(() => client.close());
  return { client, bridge };
};

const textOf = (result: Awaited<ReturnType<Client["callTool"]>>) =>
  JSON.parse((result.content as Array<{ text: string }>)[0]!.text);

describe("MCP tools", () => {
  it("lists the recorder and page tools with agent instructions", async () => {
    const { client } = await setup();
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual([
      "add_marker",
      "await_user",
      "click",
      "find",
      "generate_voice",
      "get_status",
      "get_storage",
      "get_summary",
      "get_transcript",
      "get_video",
      "hold",
      "hover",
      "list_recordings",
      "list_voices",
      "list_windows",
      "make_voice_lines",
      "navigate",
      "open_editor",
      "pause_recording",
      "press",
      "probe_capture",
      "resume_recording",
      "screenshot",
      "scroll",
      "see_edit",
      "set_files",
      "snapshot",
      "start_recording",
      "stop_recording",
      "take_screenshot",
      "type",
      "upload_recording",
      "wait_for",
    ]);
    const instructions = client.getInstructions() ?? "";
    // The order agents must follow: plan, the icon click a tab recording needs, start, act, pause, stop.
    const order = ["Plan", "Recordful toolbar icon", "start_recording", "click(ref)", "pause_recording", "stop_recording", "upload_recording", "get_transcript"];
    const positions = order.map((needle) => instructions.indexOf(needle));
    expect(positions.every((p) => p >= 0)).toBe(true);
    expect([...positions].sort((a, b) => a - b)).toEqual(positions);
  });

  it("get_status works without an extension", async () => {
    const { client } = await setup();
    const out = textOf(await client.callTool({ name: "get_status", arguments: {} }));
    expect(out.bridge.extensionConnected).toBe(false);
    expect(out.recorder).toBeNull();
  });

  it("recording tools fail with NOT_CONNECTED and a hint when the extension is absent", async () => {
    const { client } = await setup();
    const result = await client.callTool({ name: "start_recording", arguments: {} });
    expect(result.isError).toBe(true);
    const out = textOf(result);
    expect(out.error.code).toBe("NOT_CONNECTED");
    expect(out.error.data.hint).toBeTruthy();
  });

  it("forwards start_recording to recording.start with the wait budget", async () => {
    const seen: Record<string, unknown>[] = [];
    const { client } = await setup({
      "recording.start": (params) => {
        seen.push(params);
        return { outcome: "recording", recordingType: "tab" };
      },
    });
    const result = await client.callTool({ name: "start_recording", arguments: { tabId: 12, timeoutMs: 5_000 } });
    expect(result.isError).toBeFalsy();
    expect(textOf(result)).toEqual({ outcome: "recording", recordingType: "tab" });
    expect(seen).toEqual([{ tabId: 12, timeoutMs: 5_000 }]);
  });

  it("maps extension errors to isError results", async () => {
    const { client } = await setup({
      "recording.stop": () => {
        throw Object.assign(new Error("No recording in progress"), { code: "NOT_RECORDING" });
      },
    });
    const result = await client.callTool({ name: "stop_recording", arguments: {} });
    expect(result.isError).toBe(true);
    expect(textOf(result).error).toMatchObject({ code: "NOT_RECORDING" });
  });

  it("rejects out-of-range input before it reaches the extension", async () => {
    const calls: unknown[] = [];
    const { client } = await setup({ "recording.start": (p) => calls.push(p) });
    const result = await client.callTool({ name: "start_recording", arguments: { timeoutMs: 5 } });
    expect(result.isError).toBe(true);
    expect(calls).toHaveLength(0);
  });

  it("get_status merges bridge and recorder state", async () => {
    const { client } = await setup({ "status.get": () => ({ state: "idle", recordingType: "tab" }) });
    const out = textOf(await client.callTool({ name: "get_status", arguments: {} }));
    expect(out.bridge.extensionConnected).toBe(true);
    expect(out.recorder).toEqual({ state: "idle", recordingType: "tab" });
  });
});

describe("MCP page tools", () => {
  const recording = () => {
    const seen: Array<{ method: string; params: Record<string, unknown> }> = [];
    const record =
      (method: string, result: unknown = { ok: true }): Handler =>
      (params) => {
        seen.push({ method, params });
        return result;
      };
    return { seen, record };
  };

  it("forwards each page tool to its page.* method with validated params", async () => {
    const { seen, record } = recording();
    const { client } = await setup({
      "page.navigate": record("page.navigate", { url: "https://example.com/", title: "Example" }),
      "page.snapshot": record("page.snapshot", { elements: [{ ref: "e1", role: "link", name: "More" }] }),
      "page.click": record("page.click"),
      "page.type": record("page.type"),
      "page.press": record("page.press"),
      "page.scroll": record("page.scroll"),
      "page.waitFor": record("page.waitFor"),
    });
    const calls: Array<[string, Record<string, unknown>]> = [
      ["navigate", { url: "https://example.com" }],
      ["snapshot", { scope: "viewport" }],
      ["click", { ref: "e1" }],
      ["type", { ref: "e2", text: "hello", clear: true }],
      ["press", { key: "Shift+Tab" }],
      ["scroll", { direction: "down", amount: 400 }],
      ["wait_for", { text: "Welcome", timeoutMs: 2_000 }],
    ];
    for (const [name, args] of calls) {
      const result = await client.callTool({ name, arguments: args });
      expect(result.isError, name).toBeFalsy();
    }
    expect(seen).toEqual([
      { method: "page.navigate", params: { url: "https://example.com" } },
      { method: "page.snapshot", params: { scope: "viewport" } },
      { method: "page.click", params: { ref: "e1" } },
      { method: "page.type", params: { ref: "e2", text: "hello", clear: true } },
      { method: "page.press", params: { key: "Shift+Tab" } },
      { method: "page.scroll", params: { direction: "down", amount: 400 } },
      { method: "page.waitFor", params: { text: "Welcome", timeoutMs: 2_000 } },
    ]);
  });

  it("forwards hover, find, forced and point clicks, and await_user", async () => {
    const { seen, record } = recording();
    const { client } = await setup({
      "page.hover": record("page.hover", { hovered: { ref: "e3" } }),
      "page.snapshot": record("page.snapshot", { elements: [] }),
      "page.click": record("page.click"),
      "page.awaitUser": record("page.awaitUser", { done: true }),
    });
    for (const [name, args] of [
      ["hover", { ref: "e3" }],
      ["find", { query: "favourite" }],
      ["click", { ref: "e4", force: true }],
      ["click", { x: 120, y: 80 }],
      ["await_user", { prompt: "Pick the photos, then press Done" }],
    ] as const) {
      const result = await client.callTool({ name, arguments: args });
      expect(result.isError, name).toBeFalsy();
    }
    expect(seen).toEqual([
      { method: "page.hover", params: { ref: "e3" } },
      { method: "page.snapshot", params: { query: "favourite", includeHidden: true } },
      { method: "page.click", params: { ref: "e4", force: true } },
      { method: "page.click", params: { x: 120, y: 80 } },
      { method: "page.awaitUser", params: { prompt: "Pick the photos, then press Done" } },
    ]);
  });

  it("set_files sends each file in pieces, then attaches them", async () => {
    const { mkdtempSync, writeFileSync } = await import("node:fs");
    const { join } = await import("node:path");
    const { tmpdir } = await import("node:os");
    const dir = mkdtempSync(join(tmpdir(), "set-files-"));
    const big = join(dir, "photo.JPG");
    writeFileSync(big, Buffer.alloc(1_000_000, 7));
    const small = join(dir, "notes.txt");
    writeFileSync(small, "hi");
    const parts: Record<string, string[]> = {};
    let attached: unknown = null;
    const { client } = await setup({
      "page.filePart": (p) => {
        const { id, data } = p as { id: string; data: string };
        (parts[id] ??= []).push(data);
        return { received: parts[id].length };
      },
      "page.setFiles": (p) => {
        attached = p;
        return { attached: ["photo.JPG", "notes.txt"] };
      },
    });
    const result = await client.callTool({ name: "set_files", arguments: { ref: "e9", paths: [big, small] } });
    expect(result.isError).toBeFalsy();
    const ids = Object.keys(parts);
    expect(ids).toHaveLength(2);
    expect(parts[ids[0]!]!.length).toBeGreaterThan(1);
    expect(Buffer.from(parts[ids[0]!]!.join(""), "base64")).toEqual(Buffer.alloc(1_000_000, 7));
    expect(Buffer.from(parts[ids[1]!]!.join(""), "base64").toString()).toBe("hi");
    expect(attached).toEqual({
      ref: "e9",
      files: [
        { id: ids[0], name: "photo.JPG", type: "image/jpeg" },
        { id: ids[1], name: "notes.txt", type: "text/plain" },
      ],
    });
  });

  it("set_files refuses secrets, other types, folders and oversize files before sending anything", async () => {
    const { mkdtempSync, writeFileSync, mkdirSync, openSync, ftruncateSync, closeSync } = await import("node:fs");
    const { join } = await import("node:path");
    const { tmpdir } = await import("node:os");
    const dir = mkdtempSync(join(tmpdir(), "set-files-"));
    mkdirSync(join(dir, "folder.png"));
    const huge = join(dir, "huge.mp4");
    const fd = openSync(huge, "w");
    ftruncateSync(fd, 51 * 1024 * 1024); // sparse: no real disk use
    closeSync(fd);
    writeFileSync(join(dir, "id_rsa"), "key");
    let sent = 0;
    const { client } = await setup({ "page.filePart": () => ({ received: ++sent }), "page.setFiles": () => ({}) });
    for (const path of [
      "photo.png",
      join(dir, ".ssh", "photo.png"),
      join(dir, ".env"),
      join(dir, "id_rsa"),
      join(dir, "agent-bridge.sh"),
      join(dir, "folder.png"),
      huge,
    ]) {
      const result = await client.callTool({ name: "set_files", arguments: { ref: "e9", paths: [path] } });
      expect(result.isError, path).toBe(true);
      expect(textOf(result).error.code, path).toBe("INVALID_PARAMS");
    }
    expect(sent).toBe(0);
  });

  it("hold waits and marks the hold while recording", async () => {
    const { seen, record } = recording();
    const { client } = await setup({ "recording.marker": record("recording.marker", { count: 1 }) });
    const started = Date.now();
    const result = await client.callTool({ name: "hold", arguments: { ms: 300 } });
    expect(Date.now() - started).toBeGreaterThanOrEqual(290);
    expect(textOf(result)).toEqual({ held: 300, marked: true });
    expect(seen).toEqual([{ method: "recording.marker", params: { label: "hold 0.3s" } }]);
  });

  it("stop_recording names an untitled cloud video after the page and says when it is public", async () => {
    const { seen, record } = recording();
    const { client } = await setup({
      "status.get": () => ({ agent: { armedTab: { title: "Client gallery" } } }),
      "recording.stop": () => ({ outcome: "stopped", recording: { kind: "cloud", videoId: "vid123456" } }),
      "video.get": () => ({ videoId: "vid123456", title: "Untitled video - 02 Dec 2026", visibility: "public" }),
      "video.update": record("video.update", { videoId: "vid123456", title: "Client gallery", visibility: "public" }),
    });
    const result = textOf(await client.callTool({ name: "stop_recording", arguments: {} }));
    expect(seen).toEqual([{ method: "video.update", params: { videoId: "vid123456", title: "Client gallery" } }]);
    expect(result.title).toBe("Client gallery");
    expect(result.visibilityNote).toMatch(/public/);
  });

  it("add_marker sends a trimmed label and refuses an empty one", async () => {
    const { seen, record } = recording();
    const { client } = await setup({
      "recording.marker": record("recording.marker", { marker: { atMs: 1200, label: "signed in" }, count: 1 }),
    });
    const ok = await client.callTool({ name: "add_marker", arguments: { label: "  signed in " } });
    expect(textOf(ok)).toEqual({ marker: { atMs: 1200, label: "signed in" }, count: 1 });
    const empty = await client.callTool({ name: "add_marker", arguments: { label: "   " } });
    expect(empty.isError).toBe(true);
    expect(seen).toEqual([{ method: "recording.marker", params: { label: "signed in" } }]);
  });

  it.each([
    ["navigate", { url: "javascript:alert(1)" }],
    ["navigate", { url: "file:///etc/passwd" }],
    ["navigate", { url: "/relative" }],
    ["click", { ref: "button" }],
    ["click", {}],
    ["click", { x: 10 }],
    ["click", { ref: "e1", x: 10, y: 10 }],
    ["hover", {}],
    ["await_user", { prompt: "" }],
    ["type", { ref: "e1", text: "x".repeat(2_001) }],
    ["type", { ref: "e1", text: "hi", delayMs: 1_000 }],
    ["press", { key: "Enter Enter" }],
    ["press", { key: "Hyper+a" }],
    ["scroll", {}],
    ["scroll", { ref: "e1", direction: "down" }],
    ["scroll", { ref: "e1", amount: 50 }],
    ["wait_for", {}],
    ["wait_for", { text: "a", ref: "e1" }],
    ["wait_for", { text: "a", timeoutMs: 120_000 }],
  ])("rejects %s %j before it reaches the extension", async (name, args) => {
    const calls: unknown[] = [];
    const any: Handler = (p) => calls.push(p);
    const { client } = await setup({
      "page.navigate": any,
      "page.click": any,
      "page.type": any,
      "page.press": any,
      "page.scroll": any,
      "page.waitFor": any,
    });
    const result = await client.callTool({ name, arguments: args });
    expect(result.isError).toBe(true);
    expect(calls).toHaveLength(0);
  });

  it("returns screenshots as MCP image content", async () => {
    const { client } = await setup({
      "page.screenshot": () => ({ mimeType: "image/jpeg", data: "aGVsbG8=", width: 1280, height: 800 }),
    });
    const result = await client.callTool({ name: "screenshot", arguments: {} });
    expect(result.isError).toBeFalsy();
    const content = result.content as Array<Record<string, unknown>>;
    expect(content[0]).toEqual({ type: "image", data: "aGVsbG8=", mimeType: "image/jpeg" });
    expect(JSON.parse(content[1]!.text as string)).toEqual({ width: 1280, height: 800 });
  });

  it("take_screenshot sends mode and look, and returns no image", async () => {
    const calls: unknown[] = [];
    const { client } = await setup({ "shot.take": (p: unknown) => (calls.push(p), { ok: true }) });
    const result = await client.callTool({ name: "take_screenshot", arguments: { mode: "page", look: "3d" } });
    expect(result.isError).toBeFalsy();
    expect(calls).toEqual([{ mode: "page", look: "3d" }]);
    expect((result.content as Array<{ type: string }>).every((c) => c.type === "text")).toBe(true);
  });

  it("passes page errors through with their codes", async () => {
    const { client } = await setup({
      "page.click": () => {
        throw Object.assign(new Error("Take a new snapshot"), { code: "STALE_REF" });
      },
    });
    const result = await client.callTool({ name: "click", arguments: { ref: "e9" } });
    expect(result.isError).toBe(true);
    expect(textOf(result).error).toMatchObject({ code: "STALE_REF" });
  });

  it("tells the agent to update a Recordful that predates page tools", async () => {
    // The fake extension answers UNKNOWN_METHOD for anything it has no handler for.
    const { client } = await setup({ "status.get": () => ({ state: "idle" }) });
    const result = await client.callTool({ name: "snapshot", arguments: {} });
    expect(result.isError).toBe(true);
    const { error } = textOf(result);
    expect(error.code).toBe("UNKNOWN_METHOD");
    expect(error.data.hint).toMatch(/update Recordful/);
  });
});

describe("MCP prompts and pairing", () => {
  it("offers the record_feature workflow as a prompt", async () => {
    const { client } = await setup();
    const { prompts } = await client.listPrompts();
    expect(prompts.map((p) => p.name)).toEqual(["record_feature", "make_motion"]);
    expect(prompts[0]?.arguments?.map((a) => [a.name, a.required ?? false])).toEqual([
      ["feature", true],
      ["url", false],
    ]);
    const prompt = await client.getPrompt({
      name: "record_feature",
      arguments: { feature: "sign up and sign in", url: "http://localhost:3000" },
    });
    const text = (prompt.messages[0]?.content as { text: string }).text;
    expect(text).toContain("sign up and sign in");
    expect(text).toContain("It should be at http://localhost:3000.");
    expect(text).toMatch(/test accounts and data only/);
    expect(text).toMatch(/start_recording/);
  });

  it("offers the motion guide, with its shots and review, as a prompt", async () => {
    const { client } = await setup();
    const prompt = await client.getPrompt({ name: "make_motion", arguments: { ask: "a lower third for Ana" } });
    const text = (prompt.messages[0]?.content as { text: string }).text;
    expect(text).toMatch(/^The person asked for: a lower third for Ana/);
    expect(text).not.toMatch(/^---/m);
    expect(text).toMatch(/Turn the ask into numbers/);
    expect(text).toMatch(/<!-- references\/shots\.md -->/);
    expect(text).toMatch(/<!-- references\/review\.md -->/);
    expect(text).toMatch(/Banned by default/);
  });

  it("works out where the app runs when no url is given", async () => {
    const { client } = await setup();
    const prompt = await client.getPrompt({ name: "record_feature", arguments: { feature: "billing" } });
    expect((prompt.messages[0]?.content as { text: string }).text).toMatch(/find how to run it/);
  });

  it("get_status shows an open pairing prompt and its code", async () => {
    const { client, bridge } = await setup();
    const extension = connectFakeExtension({ port: bridge.address!.port, token: null, pairing: "ignore" });
    cleanups.push(() => extension.close());
    const code = await extension.pairCode;
    const out = textOf(await client.callTool({ name: "get_status", arguments: {} }));
    expect(out.bridge.pairing).toMatchObject({ code });
    expect(out.hint).toContain(code);
  });

  it("returns PAIRING_PENDING with the code to a tool waiting on a new extension", async () => {
    const { client, bridge } = await setup();
    const call = client.callTool({ name: "start_recording", arguments: {} });
    const extension = connectFakeExtension({ port: bridge.address!.port, token: null, pairing: "ignore" });
    cleanups.push(() => extension.close());
    const code = await extension.pairCode;
    const result = await call;
    expect(result.isError).toBe(true);
    expect(textOf(result).error).toMatchObject({ code: "PAIRING_PENDING", data: { code } });
  });
});
