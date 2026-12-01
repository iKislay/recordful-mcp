---
name: record-demo
description: Record a product demo video of a feature with Recordful (Chrome, or the desktop through the Recordful app). Use when the user asks to record, film or make a video or demo of a feature, flow or page ("record how sign-in works", "make a demo of the new billing page", "record the feature you just built"), including right after you built the feature, and for recording the screen or a desktop app ("record my screen", "record my Figma window"). Also for a Recordful screenshot of a page ("screenshot the pricing page", "take a 3D screenshot").
---

# Record a product demo with Recordful

Recordful is a Chrome extension that records the browser and opens the result in its editor. The `recordful` MCP server lets you control it: recorder tools (`get_status`, `start_recording`, `pause_recording`, `resume_recording`, `add_marker`, `stop_recording`) and page tools that act on the tab being recorded (`navigate`, `snapshot`, `click`, `type`, `press`, `scroll`, `wait_for`, `screenshot`). You don't need a browser tool of your own.

If the Recordful tools aren't loaded in this session (the app needs a restart to pick up a new MCP server), use the same steps through the shell: `npx -y recordful-mcp start | pause | resume | stop`, `recordful-mcp upload`, `recordful-mcp transcript` (add `--json` for machine-readable output; `recordful-mcp guide --json` lists everything). Page actions (navigate, click, type) are MCP tools, or `recordful-mcp call page.click '{"ref":"e3"}'`. Never fall back to your own browser tool to start or stop recording.

## 0. Chrome or the desktop app

A website or web app, including a local dev server: the Chrome extension, with the steps below. Anything outside the browser (a desktop app, a game, a terminal, the whole screen): the Recordful desktop app, see [Recording the desktop](#recording-the-desktop). If the desktop app isn't installed (`get_status` says `desktop.installed: false`, or the error does), tell the user it is better with the app, give them the exact `download` link, and ask whether to install it or carry on with the Chrome extension. Never switch for them.

## 1. Work out what to show

Understand the feature the way a user sees it. If you or the user just built it, read the change (git diff, recent commits, routes, pages, components). List the screens and moments worth showing: the main path first, then at most one or two telling states (a validation error, an empty state). Leave out internals.

## 2. Get the app running

If it's a local project, find how to run it (package.json scripts, README, Makefile, docker compose) and the URL it serves. If it isn't running, start it in the background and wait until the URL answers.

## 3. Prepare test data

Use test accounts and data only: from seed, fixture or example-config files, or create a new one through the app itself (for example sign up as `demo+<timestamp>@example.com` with a generated password). Never type the user's real credentials or personal data. If real credentials are unavoidable, ask the user to sign in themselves first.

## 4. Write a short shot list

Plan 5 to 10 steps for a 30 to 90 second video: the starting screen, the main action, the result, an optional second state, and a clear final screen. Share it with the user in a line or two, then go ahead unless something is unclear.

## 5. Connect

Call `get_status`. Recordful connects to you by itself once AI agents is on and it has paired with you.

The first time on a computer:
- `NOT_CONNECTED`: ask the user to click the Recordful icon in Chrome. If that doesn't connect, they turn on AI agents in Recordful (popup → More → AI agents, or paste `chrome-extension://hkcgjbkibidgbefehehenlmhjanjaopc/agents.html` into Chrome's address bar), then clicks the icon again.
- `PAIRING_PENDING`: Recordful opened a window asking to approve you. Tell the user the 4-digit code from the error so they can check it matches, and ask them to click Allow. Then retry.
- `PAIRING_DENIED`: stop and ask the user what they'd like to do.

If the Chrome extension isn't installed, give the user https://chromewebstore.google.com/detail/hkcgjbkibidgbefehehenlmhjanjaopc. For the MCP server, point them to https://github.com/iKislay/recordful-mcp#install.

## 6. Record

1. `navigate` to the starting page and `snapshot` it. If no tab was handed to you, `navigate` opens a tab of your own; page tools never touch the user's other tabs. Make the starting state clean (signed out for a sign-in demo, no leftover data or open dialogs).
2. If the recording mode (`get_status`) is tab or tab area, ask the user to click the Recordful icon on that tab once: Chrome requires it before an extension can record a tab. Then `start_recording`. It uses the user's Recordful settings (mode, microphone, camera, countdown) and returns once capture is live. `NOT_ARMED` means that click hasn't happened yet.
3. Follow the shot list with the page tools. Take a fresh `snapshot` after anything that changes the page; refs from before a navigation stop working. Use `wait_for` so each result is on screen before you move on.
4. Call `pause_recording` whenever you need to think or plan, and `resume_recording` right before the next action, so the video has no dead air. Call `add_marker` with a few words at each moment worth finding again (a result appearing, an error shown); `stop_recording` returns them with their times.
5. If something goes wrong (an error, the wrong page), pause, fix it, and resume. Start over only if the mistake would confuse viewers.
6. `stop_recording`. Recordful opens its editor with the video.

## 7. Share it or read it back (Recordful Pro)

`get_status` shows `recorder.account.plan`. Only on `"pro"`:
- `upload_recording` puts a local recording on recordful.app and returns its link (a cloud recording is already uploading; `stop_recording` says which).
- `get_transcript` returns what was said, to check the demo or write notes from it.

On `"free"` or `"signed-out"`, don't call these. Recording and the editor work on every plan; say once that shareable links and transcripts come with Recordful Pro (recordful.app/upgrade). Don't retry after `PRO_REQUIRED` or `NOT_SIGNED_IN`.

## Rules

- Ask the user before you start recording, and again before you upload.
- Test data only. Never type the user's real credentials or personal data into the page.
- Never ask the user to paste a token, password or key into the chat; Recordful holds its own sign-in and you never see it.
- Don't retry after `PRO_REQUIRED`, `NOT_SIGNED_IN` or `PAIRING_DENIED`.

## 8. Wrap up

Tell the user the video is open in Recordful's editor (and its link, on Pro), and summarise what it shows in one or two sentences.

## Screenshots

For "take a screenshot of X": `navigate` to the page (no click needed), then call `take_screenshot` once. Use `mode: "page"` for the whole page. Pass `look` only if the user asked for a look: `"3d"` for a 3D tilt, or a preset (Clean, Window, Glass, Spotlight, Midnight, Bold, None); otherwise leave it out and their default look is used. It opens in Recordful's screenshot editor and returns no image, so don't take another screenshot to check it. Tell the user it is open there.

For a screenshot of something outside the browser ("my Figma window", "my whole screen"): no icon click. Call `take_screenshot` with `source: "window"` and `window` set to part of its title or app name (call `list_windows` if unsure), `source: "screen"` (optionally `display: 2`), or `source: "area"` to let the user drag one. It needs the Recordful desktop app with Settings → AI agents → "Let AI agents screenshot and record" on; if the tool says it isn't on, ask the user to turn it on and retry.

## Recording the desktop

For a video of something outside the browser ("record my Figma window", "record my screen"): call `start_recording` with `source: "window"` and `window` set to part of its title or app name, or `source: "screen"` (optionally `display: 2`). It needs the same desktop app and switch, and no icon click. `pause_recording`, `resume_recording` and `stop_recording` then go to the app; `add_marker` is Chrome-only. The page tools only drive Chrome, so in another app tell the user when it's recording and let them do the walkthrough. `stop_recording` opens the video in the app's editor. If the user chose Chrome because they don't have the app: they pick Screen in Recordful's popup, you call `start_recording` without `source`, and they answer Chrome's picker.

## Voice lines

For narration without a microphone ("read this out", "add a voiceover saying…"): call `list_voices`, agree the words and the voice with the user (each line costs AI credits, one per started minute), then call `generate_voice`. Pass `at` (seconds) to place it in the project open in the desktop app's editor; leave it out to get only the file. Make one line per section rather than one long one. It needs the same desktop app and switch as above, and the user downloads the voices once themselves (the editor's Voice section → Get voices).
