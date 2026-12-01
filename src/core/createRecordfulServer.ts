// MCP surface: one tool per recorder action. Tools are thin; the extension
// owns recording state and the transport carries requests to it, so this
// layer only validates input, waits for the extension, and shapes results for
// the agent. Transport-agnostic: the local server (src/mcp/createMcpServer.ts)
// and the hosted one (hosted/) both build on it.
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import type { Logger } from "../logger.js";
import { BridgeError, ErrorCode } from "../protocol/errors.js";
import { Method } from "../protocol/methods.js";
import { pageExtraWaitMs, pageParams, parsePageParams, type PageMethod } from "../protocol/page.js";
import type { RecorderTransport, ServerCopy, Timeouts } from "./transport.js";
import { hostedTools } from "./hostedTools.js";
import { type Extra, progressFor, registerVideoTools } from "./videoTools.js";

/** Calls the Recordful desktop app (src/desktop.ts); its JSON answer. */
export type DesktopCall = (
  route: string,
  init?: { method?: "GET" | "POST"; body?: unknown; signal?: AbortSignal },
  timeoutMs?: number,
) => Promise<Record<string, unknown>>;

export interface RecordfulServerDeps {
  transport: RecorderTransport;
  copy: ServerCopy;
  timeouts: Timeouts;
  logger: Logger;
  version: string;
  /** The desktop app, for desktop screenshots, recordings and voices; only where the server runs on the user's computer. */
  desktop?: DesktopCall;
}



const text = (value: unknown): CallToolResult => ({
  content: [{ type: "text", text: typeof value === "string" ? value : JSON.stringify(value, null, 2) }],
});

const failure = (err: unknown): CallToolResult => {
  const e =
    err instanceof BridgeError
      ? err
      : new BridgeError(ErrorCode.Internal, err instanceof Error ? err.message : String(err));
  return {
    isError: true,
    content: [
      {
        type: "text",
        text: JSON.stringify({ error: { code: e.code, message: e.message, data: e.data } }, null, 2),
      },
    ],
  };
};

// Upper bound on how long the extension may spend inside a recording call.
const waitMs = z
  .number()
  .int()
  .min(1_000)
  .max(120_000)
  .optional()
  .describe("Maximum time to wait for the recorder to reach the new state, in milliseconds.");

const tabId = z
  .number()
  .int()
  .nonnegative()
  .optional()
  .describe("Chrome tab ID to target. Defaults to the active tab of the last focused window.");

export const createRecordfulServer = (deps: RecordfulServerDeps): McpServer => {
  const { transport, copy, timeouts, logger } = deps;
  const desktopCall: DesktopCall =
    deps.desktop ??
    (async () => {
      throw new BridgeError(
        ErrorCode.NotConnected,
        "This needs recordful-mcp running on the user's computer, beside the Recordful desktop app.",
      );
    });
  const log = logger.child({ component: "mcp" });
  // shortcut: remembered per server, so after an MCP restart stop_recording goes to the extension; ask the app's /status if that bites.
  let desktopTake = false;
  const agentName = () => server.server.getClientVersion()?.name;
  const desktopRecord = (action: string, body: Record<string, unknown> = {}, timeout = 15_000) =>
    desktopCall("/record", { method: "POST", body: { action, agent: agentName(), ...body } }, timeout);

  const server = new McpServer(
    { name: "recordful", title: "Recordful", version: deps.version },
    {
      instructions: copy.instructions,
      // Adding the hosted tools registers ~110 at once: one list_changed, not one each.
      debouncedNotificationMethods: ["notifications/tools/list_changed"],
    },
  );

  // Every call waits briefly for the extension: Chrome idles service workers,
  // and a cold one needs a moment to wake and dial back in.
  const call = async (
    method: string,
    params: Record<string, unknown>,
    extraWaitMs = 0,
  ): Promise<unknown> => {
    await transport.ready(timeouts.connectWaitMs);
    const started = Date.now();
    try {
      const result = await transport.request(method, params, timeouts.requestTimeoutMs + extraWaitMs);
      // The extension answers, so it may reach recordful.app now.
      void syncHosted();
      return result;
    } finally {
      log.info("tool call", { method, ms: Date.now() - started });
    }
  };

  const handle =
    <A>(fn: (args: A) => Promise<unknown>) =>
    async (args: A): Promise<CallToolResult> => {
      try {
        return text(await fn(args));
      } catch (err) {
        return failure(err);
      }
    };

  server.registerTool(
    "get_status",
    {
      title: "Get recorder status",
      description:
        "Report whether the Recordful extension and the Recordful desktop app are connected (desktop.ok false says if the app is installed, with its download link) and what the recorder is doing (idle, starting, recording, paused), the selected recording mode, the active tab, and which capture permissions are granted. Safe to call any time.",
      inputSchema: {},
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async () => {
      const status = await transport.status();
      // The desktop app answers whether or not Chrome is connected.
      const desktop = deps.desktop
        ? await deps.desktop("/status", {}, 2_000).catch((err: unknown) => ({
            ok: false,
            reason: err instanceof Error ? err.message : String(err),
            ...(err instanceof BridgeError ? (err.data as object | undefined) : {}),
          }))
        : undefined;
      const base = { bridge: status.detail, ...(desktop === undefined ? {} : { desktop }) };
      if (!status.connected) return text({ ...base, recorder: null, hint: status.hint });
      try {
        return text({ ...base, recorder: await call(Method.StatusGet, {}) });
      } catch (err) {
        return failure(err);
      }
    },
  );

  server.registerTool(
    "start_recording",
    {
      title: "Start recording",
      description:
        "Start a Recordful recording using the user's saved Recordful settings (mode, microphone, camera, countdown). Resolves once capture is live, or reports why it could not start. Choose by what is recorded. A website or web app: leave source out, the Chrome extension records it; navigate to the page first. Anything outside the browser (a desktop app, a game, a terminal, the whole screen): source \"window\" or \"screen\", the Recordful desktop app records it, and stop, pause and resume go to the app too. If the app isn't there, the error has its exact download link: show it to the user and ask whether to install it or carry on with Chrome; never switch for them.",
      inputSchema: {
        tabId,
        timeoutMs: waitMs,
        source: z
          .enum(["tab", "screen", "window"])
          .optional()
          .describe(
            "\"tab\" (default): Chrome, with the extension's recording mode. With the Recordful desktop app: \"screen\" a whole display, \"window\" one window by name (see list_windows).",
          ),
        window: pageParams[Method.ShotTake].window,
        display: pageParams[Method.ShotTake].display,
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    handle(
      async ({
        tabId,
        timeoutMs,
        source,
        window,
        display,
      }: {
        tabId?: number;
        timeoutMs?: number;
        source?: "tab" | "screen" | "window";
        window?: string;
        display?: number | "main";
      }) => {
        const wait = timeoutMs ?? 30_000;
        if (!source || source === "tab") return call(Method.RecordingStart, { tabId, timeoutMs: wait }, wait);
        // The app waits up to 60 s itself (countdown, a first permission prompt).
        const started = await desktopRecord("start", { source, window, display }, 75_000);
        desktopTake = true;
        return started;
      },
    ),
  );

  server.registerTool(
    "stop_recording",
    {
      title: "Stop recording",
      description:
        'Stop the current Recordful recording. Recordful then opens its editor with the recording, exactly as when the user clicks Stop. Returns where it went: recording.kind "cloud" (Recordful Pro: already uploading, with its videoId and links) or "local" (saved on this computer as takeId; upload_recording uploads it), plus the markers add_marker placed.',
      inputSchema: { timeoutMs: waitMs },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    handle(async ({ timeoutMs }: { timeoutMs?: number }) => {
      if (desktopTake) {
        desktopTake = false;
        return desktopRecord("stop", {}, 45_000);
      }
      const wait = timeoutMs ?? 30_000;
      // After stopping, a local recording is written out (up to 20 s) and the
      // editor opens (up to 15 s) before the extension answers.
      return call(Method.RecordingStop, { timeoutMs: wait }, wait + 40_000);
    }),
  );

  server.registerTool(
    "pause_recording",
    {
      title: "Pause recording",
      description:
        "Pause the current recording. Use it while you plan the next step so the video has no dead air. No-op if already paused.",
      inputSchema: {},
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    handle(async () => (desktopTake ? desktopRecord("pause") : call(Method.RecordingPause, {}, 10_000))),
  );

  server.registerTool(
    "resume_recording",
    {
      title: "Resume recording",
      description: "Resume a paused recording. No-op if not paused.",
      inputSchema: {},
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    handle(async () => (desktopTake ? desktopRecord("resume") : call(Method.RecordingResume, {}, 10_000))),
  );

  server.registerTool(
    "add_marker",
    {
      title: "Add a marker",
      description:
        'Mark this moment of the running recording with a short label ("signed in", "error shown"). It is timed on the video clock, pauses left out, and stop_recording returns every marker as { atMs, label }, so you can point the user to moments or edit around them later.',
      inputSchema: { label: z.string().trim().min(1).max(200).describe("What happens at this moment, in a few words.") },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    handle(async ({ label }: { label: string }) => {
      if (desktopTake)
        throw new BridgeError(ErrorCode.InvalidParams, "Markers are only in Chrome recordings for now.");
      return call(Method.RecordingMarker, { label }, 10_000);
    }),
  );

  server.registerTool(
    "probe_capture",
    {
      title: "Probe capture permissions",
      description:
        "Diagnostic: check, without recording, whether the extension can capture the target tab right now with no user click, and which optional Chrome permissions are granted. Refuses while a recording is running.",
      inputSchema: { tabId },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    handle(async ({ tabId }: { tabId?: number }) => call(Method.CaptureProbe, { tabId })),
  );

  // ---- page tools ----------------------------------------------------------
  // The extension performs these in the tab the user handed it, so agents
  // without a browser tool can do the walkthrough themselves.

  const pageCall = async (method: PageMethod, args: unknown): Promise<unknown> => {
    const params = parsePageParams(method, args) as Record<string, unknown>;
    try {
      return await call(method, params, pageExtraWaitMs(method, params));
    } catch (err) {
      if (err instanceof BridgeError && err.code === ErrorCode.UnknownMethod) {
        throw new BridgeError(err.code, err.message, {
          hint: "This version of Recordful predates page tools. Ask the user to update Recordful (chrome://extensions → Update) and try again.",
        });
      }
      throw err;
    }
  };

  const pageTool = (
    name: string,
    method: PageMethod,
    title: string,
    description: string,
    annotations: { readOnlyHint: boolean },
  ) =>
    server.registerTool(
      name,
      {
        title,
        description,
        inputSchema: pageParams[method],
        annotations: { destructiveHint: false, idempotentHint: false, openWorldHint: true, ...annotations },
      },
      handle(async (args: unknown) => pageCall(method, args)),
    );

  pageTool(
    "navigate",
    Method.PageNavigate,
    "Open a URL",
    "Open an http(s) URL in the tab the user handed to Recordful and wait for it to load. Returns the final URL and title. Refs from earlier snapshots stop working.",
    { readOnlyHint: false },
  );

  pageTool(
    "snapshot",
    Method.PageSnapshot,
    "List page elements",
    "List the interactive elements (links, buttons, fields, checkboxes, tabs, menu items) and headings in the recorded tab, each with a ref to pass to click/type/scroll/wait_for, its role, accessible name, current value or state, and bounding box in CSS pixels. Refs stay the same for an element while it stays on the page.",
    { readOnlyHint: true },
  );

  pageTool(
    "click",
    Method.PageClick,
    "Click an element",
    "Move Recordful's visible cursor to the element, scrolling it into view if needed, and click it, with a click highlight in the video. Reports a navigation the click started. Fails with ELEMENT_OBSCURED (naming what is on top, with its ref) if something covers it.",
    { readOnlyHint: false },
  );

  pageTool(
    "type",
    Method.PageType,
    "Type into a field",
    "Click the field, then type the text at a human pace (text inputs, text areas, content-editable areas). Set clear to replace what is already there. Use press for Enter, Tab and other keys.",
    { readOnlyHint: false },
  );

  pageTool(
    "press",
    Method.PagePress,
    "Press a key",
    "Press a key in the focused element, e.g. Enter to submit a form, Tab to move focus, Escape to close a dialog, ArrowDown in a menu, Shift+Tab, Control+a. Recordful also performs the key's usual effect (submitting, moving focus, deleting), since pages ignore synthetic keys otherwise.",
    { readOnlyHint: false },
  );

  pageTool(
    "scroll",
    Method.PageScroll,
    "Scroll",
    "Scroll smoothly: either bring an element (ref) into view, or scroll the page in a direction, by amount pixels or most of a screen.",
    { readOnlyHint: false },
  );

  pageTool(
    "wait_for",
    Method.PageWaitFor,
    "Wait for the page",
    'Wait until text appears on the page or an element (ref) becomes visible, or with state "hidden" until it goes away. Keeps waiting across navigations. Fails with WAIT_TIMEOUT if it doesn\'t happen in time.',
    { readOnlyHint: true },
  );

  server.registerTool(
    "screenshot",
    {
      title: "Screenshot the page",
      description:
        "Capture what the recorded tab shows right now, as an image, to check the page looks right. The tab must be the active tab of its window.",
      inputSchema: pageParams[Method.PageScreenshot],
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    async (args: unknown): Promise<CallToolResult> => {
      try {
        const shot = (await pageCall(Method.PageScreenshot, args)) as Record<string, unknown> | null;
        const { data, mimeType, ...meta } = shot ?? {};
        if (typeof data !== "string" || typeof mimeType !== "string") {
          throw new BridgeError(ErrorCode.Internal, "The extension returned no image.");
        }
        return {
          content: [
            { type: "image", data, mimeType },
            { type: "text", text: JSON.stringify(meta, null, 2) },
          ],
        };
      } catch (err) {
        return failure(err);
      }
    },
  );

  server.registerTool(
    "take_screenshot",
    {
      title: "Take a Recordful screenshot",
      description:
        "Take a screenshot with Recordful and open it in Recordful's screenshot editor, styled (wallpaper, padding, shadow). By default the tab handed to Recordful in Chrome; with source screen, window or area, the Recordful desktop app takes it from the desktop. Use this when the user wants a screenshot to keep or share; use screenshot only to look at the page yourself. Returns no image.",
      inputSchema: pageParams[Method.ShotTake],
      annotations: { destructiveHint: false, idempotentHint: false, openWorldHint: true, readOnlyHint: false },
    },
    handle(async (args: unknown) => {
      const { source, window, display, ...tab } = parsePageParams(Method.ShotTake, args);
      if (!source || source === "tab") return pageCall(Method.ShotTake, tab);
      return desktopCall(
        "/screenshot",
        {
          method: "POST",
          body: { source, window, display, look: tab.look, agent: agentName() },
        },
        // The user drags an area themselves.
        source === "area" ? 180_000 : 30_000,
      );
    }),
  );

  server.registerTool(
    "list_windows",
    {
      title: "List desktop windows",
      description:
        'List the windows open on the desktop (app and title, no pictures), for take_screenshot with source "window". Needs the Recordful desktop app with AI agents turned on in its Settings.',
      inputSchema: {},
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    handle(async () => desktopCall("/windows")),
  );

  // ---- voices (the desktop app's, made on the user's computer) ---------------

  server.registerTool(
    "list_voices",
    {
      title: "List voices",
      description:
        "List the AI voices the Recordful desktop app can speak with (id, name, description), and whether they can be used yet: ready false comes with next, what the user has to do first (the voices are a one-time download only they can start, in the app). Call it before generate_voice. Needs the Recordful desktop app with AI agents turned on in its Settings.",
      inputSchema: {},
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    handle(async () => desktopCall("/voices")),
  );

  server.registerTool(
    "generate_voice",
    {
      title: "Generate a voice line",
      description:
        "Speak text with one of the Recordful desktop app's voices (English) and save it as a WAV file on the user's computer; returns its path and length in seconds. With at, it is also placed on the timeline of the project open in the app's editor, and must fit before the video's end. Costs the user AI credits: one per started minute of speech, charged for each line made, so confirm the script with them first and don't remake lines unasked. A failure says nothing was charged, or that asking for the same line again charges once. Made on the computer, about 4 to 5 times faster than it is spoken; split a long script into one line per section.",
      inputSchema: {
        text: z.string().trim().min(1).max(5000).describe("What to say, up to 5,000 characters."),
        voice: z.string().trim().min(1).max(40).describe('A voice id from list_voices, e.g. "anna".'),
        speed: z.number().min(0.8).max(1.3).optional().describe("0.8 to 1.3 (default 1)."),
        at: z
          .number()
          .min(0)
          .optional()
          .describe(
            "Where to place it in the project open in the app's editor, in seconds of the video as it plays. Leave it out to only save the file.",
          ),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async (args: { text: string; voice: string; speed?: number; at?: number }, extra: Extra) => {
      // Long lines take minutes: progress keeps clients that ask for it waiting.
      const tell = progressFor(extra);
      const beat = setInterval(() => void tell("Making the voice"), 10_000);
      try {
        // Under fetch's own five-minute limit. Gone before then, the app stops without charging.
        return text(
          await desktopCall(
            "/voice",
            { method: "POST", body: { ...args, agent: agentName() }, signal: extra.signal },
            280_000,
          ),
        );
      } catch (err) {
        return failure(err);
      } finally {
        clearInterval(beat);
      }
    },
  );

  // ---- recordings: upload, videos, transcripts ------------------------------

  const handleTool = async (fn: () => Promise<unknown>) => {
    try {
      return text(await fn());
    } catch (err) {
      return failure(err);
    }
  };
  registerVideoTools(server, call, handleTool);

  // ---- everything else on recordful.app, by proxy (hostedTools.ts) ------------
  // After the local tools, so those win on a name clash.

  const syncHosted = hostedTools(server, call, failure, deps.version, log);
  void syncHosted();

  // ---- prompts -------------------------------------------------------------
  // The whole "record the feature I just built" workflow, shipped with the
  // server so every MCP client gets it (Claude Code lists it as
  // /mcp__recordful__record_feature).

  server.registerPrompt(
    "record_feature",
    {
      title: "Record a feature demo",
      description:
        "Plan and record a short product demo of a feature with Recordful: work out the user-facing flow, get the app running with test data, record a clean walkthrough, and open it in the editor.",
      argsSchema: {
        feature: z.string().describe("The feature to show, e.g. \"sign up and sign in\" or \"the new billing page\"."),
        url: z
          .string()
          .optional()
          .describe("Where the app runs, e.g. http://localhost:3000. Leave empty to work it out from the project."),
      },
    },
    ({ feature, url }) => ({
      messages: [{ role: "user", content: { type: "text", text: copy.recordFeaturePrompt(feature, url) } }],
    }),
  );

  // How to make a motion layer that looks directed rather than generated
  // (the recordful-motion skill), for clients that don't load skills.
  server.registerPrompt(
    "make_motion",
    {
      title: "Make a motion graphic",
      description:
        "Make a title, lower third, callout, number callout, chapter card or end card for a Recordful video as a HyperFrames composition, with shot recipes and a review checklist that keep it from looking AI-generated.",
      argsSchema: {
        ask: z
          .string()
          .optional()
          .describe('What to make, e.g. "a lower third for Ana, head of design, at 0:04".'),
      },
    },
    ({ ask }) => ({
      messages: [{ role: "user", content: { type: "text", text: copy.motionGuide(ask) } }],
    }),
  );

  return server;
};
