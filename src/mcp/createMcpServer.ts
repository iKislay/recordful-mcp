// The local MCP server: the transport-agnostic core (src/core) over the
// loopback bridge, with the text that fits an AI app on this computer
// (pairing codes, AI agents switch, localhost apps). cli.ts and the tests use
// this; the hosted server builds the same core with its own transport and copy.
import { readFile, stat } from "node:fs/promises";
import { BridgeError, ErrorCode } from "../protocol/errors.js";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { Bridge } from "../bridge/BridgeServer.js";
import type { BridgeConfig } from "../config.js";
import { desktopCall } from "../desktop.js";
import { createRecordfulServer } from "../core/createRecordfulServer.js";
import type { Logger } from "../logger.js";
import { registerSkills, SKILLS } from "../skill.js";
import { localTransport } from "./localTransport.js";

export interface McpServerDeps {
  bridge: Bridge;
  config: BridgeConfig;
  logger: Logger;
  version: string;
}

const INSTRUCTIONS = `
Recordful records the user's browser so you can produce product demo videos. It also drives the page it records, so you don't need a browser tool of your own.

Which app records (decide this first):
- Something in a browser (a website, a web app, a local dev server): the Chrome extension. Use the flow below. If it isn't installed or connected, see First connection.
- Something not in a browser (a desktop app, a game, a terminal, an IDE, the whole screen): the Recordful desktop app. Start there: record with source "window" or "screen". Don't use the Chrome extension unless the user chooses it.
- The desktop app isn't installed (desktop.installed is false, or the NOT_CONNECTED error says so): tell the user it is better with the desktop app, give them the exact link in download, and ask: install it, or carry on with the Chrome extension? If they choose Chrome, they pick Screen in Recordful's popup and answer Chrome's picker; record without source.
- Installed but closed or switched off: ask the user to open it and turn the switch on, then retry.

Typical flow for "record feature X" (the record_feature prompt has the full version):
1. Plan the walkthrough first: which page, which clicks, what to type, in what order. Use test data only, never the user's real credentials.
2. Call get_status. Recordful usually connects to you by itself; if it says NOT_CONNECTED, see below. It shows the tab you were handed (recorder.agent.armedTab), the recording mode the user picked in Recordful (tab area, screen, camera) and whether a recording is already running.
3. Get to the starting page: navigate(url), then snapshot() to check it loaded. If no tab was handed to you, navigate opens a tab of your own (openedTab: true); page tools only ever act on that tab, a tab the user handed over, or the tab being recorded, never the user's other tabs.
4. To record in tab or tab-area mode, ask the user to click the Recordful toolbar icon in Chrome on that tab once. Chrome only lets an extension capture a tab after the user has invoked it there, and nothing can do this click for them. Screen and camera modes don't need it.
5. Call start_recording. It uses the user's saved Recordful settings (mode, mic, camera, countdown) and returns once capture is live.
6. Walk through the feature with the page tools: snapshot() lists the interactive elements with refs ("e12"), then click(ref), type(ref, text), press(key), scroll(...), wait_for(...). Recordful moves a visible cursor to each target and types at a human pace, so the video looks like a person using the app. Take a fresh snapshot after anything that changes the page; refs from before a navigation stop working. Controls shown only on hover: click hovers them first, hover(ref) shows them, find(query) lists them. A file picker: set_files(ref, paths). A step only the user can do: await_user(prompt). A moment to dwell on: hold(ms).
7. Call pause_recording before you stop to think or plan the next steps, and resume_recording right before acting again, so the video has no dead air. snapshot and screenshot work while paused. Call add_marker("…") at moments worth finding again (a result appearing, an error shown).
8. Call stop_recording, with a title and visibility for a cloud recording. Recordful opens its editor with the recording automatically. To edit it after: remove_idle, zooms on clicks (add_zoom onClick), then see_edit to look at the result as edited.
9. To share it or read it back (Recordful Pro): stop_recording says where the recording went. A cloud recording is already uploading; a local one uploads with upload_recording. get_video gives its links once it's ready, and get_transcript returns what was said (it transcribes on first use and waits).

Screenshots to keep or share: navigate to the page (no click needed), then take_screenshot (mode "page" for the whole page). Pass look only if the user asked for one ("3d" for a 3D tilt, or a preset name); otherwise their default look is used: a wallpaper picked to match the screenshot's colours. It opens in Recordful's screenshot editor and returns no image, so you don't need screenshot to check it.

Screenshots of the desktop, not a browser tab (another app, the whole screen, a window): take_screenshot with source "screen" (display 1, 2… or "main"), "window" (window: part of its title or app name; list_windows shows what's open) or "area" (the user drags it). This needs the Recordful desktop app with Settings → AI agents → "Let AI agents screenshot and record" turned on; no icon click. If it isn't on, ask the user to turn it on. The screenshot opens in the app's editor and the user sees a notification naming you.

Recording the desktop, not a browser tab (a demo of a desktop app, the whole screen): start_recording with source "screen" (display 1, 2… or "main") or "window" (window: part of its title or app name). Same app and switch, no icon click; it uses the app's saved recording settings. pause_recording, resume_recording and stop_recording then go to the app; add_marker is Chrome-only. Page tools only drive Chrome, so in another app you can't click for the user: tell them when it's recording and let them do the walkthrough, or record a Chrome window. stop_recording opens the take in the app's editor. get_status shows desktop.ok false when the app isn't reachable, whether it is installed, and its download link.

Voices (a narration, a voiceover without a microphone): list_voices, then generate_voice with the words, a voice and, to place it in the project open in the app's editor, at (seconds). Same app and switch. English only, made on the user's computer. It costs AI credits (one per started minute, each line), so agree the script with the user first. The user downloads the voices once themselves, in the app; list_voices says when they still have to.

Free and Pro:
- Every plan: recording, page tools, and Recordful's editor (the video is saved on this computer and opens there).
- Recordful Pro only: uploads, cloud videos (get_video) and transcripts (get_transcript), and most hosted tools.
- get_status shows recorder.account.plan: "pro", "free", "signed-out", or "unavailable". Check it before you promise a link or a transcript. If it isn't "pro", record as usual, tell the user the video is open in Recordful's editor, and mention once that links and transcripts come with Recordful Pro (recordful.app/upgrade). Don't call upload_recording or get_transcript, and don't retry them after PRO_REQUIRED or NOT_SIGNED_IN.

Everything else on recordful.app comes from the hosted Recordful server once the user is signed in to Recordful: list_videos, editing (get_timeline, apply_video_edits, clips, silences, fillers, zooms, look, captions, chapters, audio), seeing a video (get_storyboard, get_video_frame, get_mouse_events), renaming, sharing, folders, tags, comments, trash, analytics, members, webhooks and get_account. If they aren't listed, the user is signed out or offline. They answer with the hosted error codes: forbidden means Recordful Pro is needed (offer create_checkout_link, or recordful.app/upgrade) or the user may not change that video; unauthorized means sign in to Recordful again. They change or publish things for the user, so show them exactly what you'll do and wait for their yes before any change; deleting needs the exact video named. Comments are public to everyone who can watch the video: post only the text the user approved.

First connection on a computer:
- NOT_CONNECTED: Recordful connects by itself once AI agents is on and it has paired with you. Otherwise ask the user to click the Recordful icon. Not installed? Give them https://chromewebstore.google.com/detail/hkcgjbkibidgbefehehenlmhjanjaopc. If that doesn't connect, they need to turn on AI agents in Recordful once (Recordful popup → More → AI agents, or paste chrome-extension://hkcgjbkibidgbefehehenlmhjanjaopc/agents.html into Chrome's address bar).
- PAIRING_PENDING: Recordful opened a window asking the user to approve you. Tell them the 4-digit code from the error and ask them to type it into that window and click Allow (an older Recordful shows the code instead: they check it matches), then retry. This happens once per computer.
- PAIRING_DENIED: the user declined. Don't retry unless they ask.
- PERMISSIONS_NEEDED: Recordful's one-time browser permission to record hasn't been granted. Tell the user to turn AI agents off and on again in Recordful (popup → More → AI agents) and click Allow, then retry.
- NOT_ARMED from a page tool: call navigate(url) first. From start_recording, or start_recording returning outcome "pending": the user hasn't clicked the Recordful icon on that tab yet. Ask them to, then retry.
- NOT_SIGNED_IN or PRO_REQUIRED: uploads and transcripts need the user signed in to Recordful Pro. Relay the error's message (it says what still works); don't retry.

If you have a browser tool of your own you can use it for the walkthrough instead, but Recordful's page tools make smoother videos.
"screen" mode always shows Chrome's screen picker, which the user must answer.

Skills: step-by-step guides are resources at skill://recordful/<name>/SKILL.md (record-demo, recordful-motion, and edit-video, remove-mistakes, make-short, polish-demo for the hosted connector's editing tools); skills/list lists them. Read the one that fits before a multi-step task.
`.trim();

/**
 * The recordful-motion skill as one message: its SKILL.md without the
 * frontmatter, then its references, so any MCP client has the whole guide.
 */
export const motionGuide = (ask?: string): string => {
  const files = SKILLS["recordful-motion"] ?? {};
  const body = (files["SKILL.md"] ?? "").replace(/^---\n[\s\S]*?\n---\n+/, "");
  const references = Object.entries(files)
    .filter(([name]) => name.startsWith("references/"))
    .map(([name, text]) => `<!-- ${name} -->\n${text}`);
  return [ask?.trim() ? `The person asked for: ${ask.trim()}\n` : "", body, ...references]
    .filter(Boolean)
    .join("\n\n");
};

export const recordFeaturePrompt = (feature: string, url?: string): string => `Record a product demo video of this feature with Recordful: ${feature}

0. If the feature is not in a browser (a desktop app, the whole screen), use the Recordful desktop app instead: start_recording with source "window" or "screen", tell the user when it is recording so they do the walkthrough, then stop_recording. If the app isn't installed, give the user the download link from the error and ask: install it, or carry on with the Chrome extension? The steps below are for the browser.
1. Understand it as a user sees it. If you or the user just built it, read the changes (git diff, recent commits, routes, pages, components). List the screens and moments worth showing: the main path first, then at most one or two telling states (for example a validation error). Leave out internals.
2. Get the app running. ${url ? `It should be at ${url}.` :"If it's a local project, find how to run it (package.json scripts, README, Makefile, docker compose) and the URL it serves."} If it isn't running, start it in the background and wait until it answers.
3. Prepare test data. Use test accounts and data only: from seed, fixture or example-config files, or create a new one through the app itself (for example sign up as demo+<timestamp>@example.com with a generated password). Never type the user's real credentials or personal data; if real credentials are unavoidable, ask the user to sign in themselves first.
4. Write a short shot list, 5 to 10 steps for a 30 to 90 second video: the starting screen, the main action, the result, an optional second state, and a clear final screen. Share it with the user in a line or two, then go ahead unless something is unclear.
5. Call get_status, and note recorder.account.plan: links and transcripts need "pro". If it's NOT_CONNECTED, ask the user to click the Recordful icon in Chrome; the first time only, they also turn on AI agents (Recordful popup → More → AI agents) and approve the pairing code you'll get back.
6. navigate to the starting page (it opens a tab of your own if none was handed over) and snapshot it. Make sure the starting state is clean (signed out for a sign-in demo, no leftover data or open dialogs).
7. If the recording mode is tab or tab area, ask the user to click the Recordful icon on that tab once (Chrome requires it before a tab can be recorded). Then start_recording, then follow the shot list with the page tools at a calm pace. Use wait_for so each result is visible before you move on. Call pause_recording whenever you need to think, and resume_recording right before the next action, so the video has no dead air.
8. If something goes wrong while recording (an error, the wrong page), pause, fix it, and resume. Stop and start over only if the mistake would confuse viewers.
9. stop_recording. Recordful opens its editor with the video. Tell the user it's ready and summarise what the video shows in one or two sentences.
10. If the plan is "pro" and the user wants to share it or check what was said: upload_recording (a cloud recording is already uploading), then get_transcript. On any other plan, don't attempt these; say once that shareable links and transcripts come with Recordful Pro.`;

/** Sizes first, so a huge file or a device (/dev/zero) is refused before anything is read. */
const readLocalFiles = async (paths: string[], maxBytes: number): Promise<Uint8Array[]> => {
  const stats = await Promise.all(paths.map((path) => stat(path)));
  if (stats.some((each) => !each.isFile())) throw new BridgeError(ErrorCode.InvalidParams, "Only files can be attached, not folders or devices.");
  if (stats.reduce((sum, each) => sum + each.size, 0) > maxBytes) {
    throw new BridgeError(ErrorCode.InvalidParams, `Those files are over ${maxBytes / 1024 / 1024} MB together.`);
  }
  return Promise.all(paths.map((path) => readFile(path)));
};

export const createMcpServer = (deps: McpServerDeps): McpServer => {
  const server = createRecordfulServer({
    transport: localTransport(deps.bridge),
    copy: { instructions: INSTRUCTIONS, recordFeaturePrompt, motionGuide },
    timeouts: deps.config,
    logger: deps.logger,
    version: deps.version,
    desktop: desktopCall,
    readLocalFiles,
  });
  registerSkills(server);
  return server;
};
