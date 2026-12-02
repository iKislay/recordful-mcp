# Reference

## Tools

| Tool | What it does |
| --- | --- |
| `get_status` | Connection, pairing, recorder state (`idle`, `starting`, `recording`, `paused`), recording mode and what it will capture (`willCapture`), the tab handed over |
| `start_recording` | Starts recording the handed-over tab with your Recordful settings (mode, microphone, camera, countdown); returns once capture is live |
| `pause_recording` / `resume_recording` | Pause and resume, so thinking time stays out of the video |
| `add_marker` | Labels this moment of the running recording, timed in the video with pauses left out. Edits can name markers instead of seconds |
| `hold` | Waits `ms` with the recording running, so viewers can take in the screen; marks it so `remove_idle` keeps it |
| `await_user` | Shows a note with a Done button asking the user to do a step (a file picker, a sign-in) and waits for Done; marks the wait while recording |
| `stop_recording` | Stops; Recordful opens its editor and the tool returns the editor tab and the markers. A cloud recording gets `title` and `visibility` (an untitled one is named after the page), and a note when it is public |
| `navigate` | Opens an http(s) URL in the handed-over tab and waits for it to load |
| `snapshot` | Lists interactive elements and headings, each with a ref (`e12`), role, name, value or state, and position. `includeHidden` adds controls shown only on hover; `query`, `role`, `within` narrow it; `changed` lists only what changed. `window.toolbarHeight` is for cropping the browser bar |
| `find` | Elements whose name, role or value contains `query`, hidden ones included |
| `click` | Glides Recordful's cursor to the element and clicks it, with a click highlight in the video. A hover-only control is hovered first; `force` clicks a covered or hidden one; `x`, `y` clicks a point |
| `hover` | Rests the cursor on an element; the page's hover styles apply, so hover-only controls appear (`revealed` lists them) |
| `set_files` | Attaches files from this computer (`paths`) to a file field or drop area, with no file picker |
| `type` | Types into a field at a human pace (or picks an option in a dropdown) |
| `press` | Presses a key (Enter, Tab, Escape, arrows, `Shift+Tab`, `Control+a`…) and performs its usual effect |
| `scroll` | Scrolls smoothly to an element, or by an amount in a direction |
| `wait_for` | Waits for text or an element to appear or go away; keeps waiting across page loads |
| `screenshot` | Returns what the tab shows right now, as an image (for the AI to look at); a tab behind another is brought to the front for it |
| `see_edit` | **Pro.** Pictures of a video as edited (zooms, crop, background, shapes, captions, graphics): up to 4 `times`, or a 16-frame sheet from `from` to `to`. Drawn by recordful.app in a background tab |
| `open_editor` | Opens a video in the web editor at a moment (`t`) and a panel, for a step the user does |
| `make_voice_lines` | **Pro.** Makes a video's waiting voice lines in the web editor in a background tab and saves them; spends AI credits |
| `take_screenshot` | Takes a Recordful screenshot and opens it in Recordful's screenshot editor, in the default look (a wallpaper matching its colours) or `look`: `3d` or a preset name. By default the handed-over tab (`mode`: `visible` or `page`); with the desktop app, `source`: `screen` (`display`), `window` (`window`: part of a title or app name) or `area` (the user drags it). Returns no image |
| `list_windows` | The desktop's open windows (app and title), for `take_screenshot` with `source: "window"`. Needs the Recordful desktop app with AI agents turned on |
| `list_voices` | The desktop app's AI voices (id, name, description), whether they are downloaded (`ready`), and what the user does if not (`next`). Needs the Recordful desktop app with AI agents turned on |
| `generate_voice` | Speaks `text` (up to 5,000 characters, English) with `voice` at `speed` (0.8 to 1.3) and saves a WAV; returns its `path` and `seconds`. With `at`, also places it in the project open in the app's editor. One AI credit per started minute. Errors: `NOT_SIGNED_IN`, `OUT_OF_CREDITS`, `CLOUD_UNREACHABLE`, `VOICES_NOT_DOWNLOADED`, `VOICES_UNSUPPORTED`, `EDITOR_NOT_OPEN`, `VOICE_BUSY`, `VOICE_FAILED`, `VOICE_CANCELLED` |
| `probe_capture` | Diagnostic: whether Recordful can capture the tab right now, and which permissions are granted |
| `list_recordings` | Recordings saved on this computer, newest first, with their `takeId` and `videoId` once uploaded |
| `upload_recording` | **Pro.** Uploads a local recording (default: the last one) and waits until it's up; returns the `videoId` and its view and edit links. Never uploads the same recording twice unless `force` |
| `get_video` | A video's title, length, visibility, links and upload stage (`uploading` → `processing` → `ready`); `wait` keeps checking until it's ready |
| `get_transcript` | **Pro.** What was said, as `text`, `vtt` or both. Transcribes on first use and waits, including for an upload still in progress |
| `get_summary` | **Pro.** The AI summary and chapters; `generate` writes one (spends AI credits) |
| `get_storage` | **Pro.** Cloud storage used, and whether more can be uploaded |

While the user is signed in to Recordful, the hosted server's tools (recordful.app/mcp: `list_videos`, editing, seeing, sharing, folders, tags, comments, trash, analytics, members, webhooks, account) are listed here too, by proxy through the extension's sign-in (`cloud.mcp`), with their own names, schemas and results. A local tool of the same name wins. Signed out or offline, they are absent.

Tools that wait report MCP progress (upload percentage, transcription) to apps that ask for it, and always return within their `timeoutMs`; call again to keep waiting. Without a `videoId`, video tools use the last recording (stopped or uploaded in this browser session), else the newest video in the account.

### Plans

`get_status` reports `recorder.account.plan`: `pro`, `free`, `signed-out`, or `unavailable` (a build without cloud features). Recording, page tools and the editor work on every plan. Uploads, cloud videos and transcripts need Pro: on other plans they fail at once with `PRO_REQUIRED` or `NOT_SIGNED_IN`, whose message says what still works and whose `data` carries `plan` and `upgradeUrl`. Hosted tools use the hosted codes instead: `forbidden` for a Pro tool on another plan (`create_checkout_link` gives an upgrade link), `unauthorized` for a sign-in that no longer works.

Page tools use synthetic browser events. Links, buttons, checkboxes, form fields and form submits work. Native dropdown popups, content inside iframes, and actions that need a real user gesture (opening pop-up windows, the clipboard) don't; files go in with `set_files` instead of the picker, and `await_user` hands a step to the user. Details: [protocol.md](protocol.md#page-methods).

## Prompt

`record_feature(feature, url?)`: the full plan-and-record workflow. In Claude Code it's `/mcp__recordful__record_feature`, or `/record-demo` with the plugin.

`make_motion(ask?)`: the recordful-motion skill as one message: how to make a Recordful Motion layer (title, lower third, callout, number callout, chapter or end card) as a HyperFrames composition, its shot recipes and its review checklist.

## Command line

```text
npx -y recordful-mcp                       run the MCP server (what AI apps start)
npx -y recordful-mcp setup                 print the setup snippet for each AI app
npx -y recordful-mcp install --target <app> [--component all|mcp|skill] [--yes]
                                           add the server (and skill) to one AI app's config: claude, cursor, codex,
                                           opencode, vscode, windsurf, gemini. A dry run unless --yes; merges, never replaces
npx -y recordful-mcp prompt                print the paste-into-any-AI setup prompt
npx -y recordful-mcp guide --json          tools, commands, error codes, plans and safety rules for agents
npx -y recordful-mcp start [--tab <id>]    start recording (click the Recordful icon on the tab first)
npx -y recordful-mcp pause | resume | stop
npx -y recordful-mcp recordings            recordings saved on this computer
npx -y recordful-mcp upload [<takeId>] [--title <t>] [--visibility private|workspace|public] [--force] [--no-wait]
npx -y recordful-mcp videos [--limit <n>] [--query <text>]
npx -y recordful-mcp video [<videoId>] [--wait]
npx -y recordful-mcp transcript [<videoId>] [--format text|vtt|json] [--no-wait]
npx -y recordful-mcp status                connection, recorder, plan and pairing state
npx -y recordful-mcp unpair <id>|--all     forget a paired Recordful (or all)
npx -y recordful-mcp call <method> [json]  call one Recordful method directly, for debugging
```

Every command takes `--json` and `--timeout <ms>` (for the waiting ones). Results go to stdout, progress and errors to stderr; the exit code is 0 on success, 1 on an error, 2 when `transcript` isn't ready yet.

The first command starts a small background helper that holds Recordful's connection, so you click the Recordful icon once rather than before every command. It exits after 30 idle minutes. If an AI app's recordful-mcp is already running, commands use its connection instead.

## Configuration

All optional, set through environment variables (for example in your AI app's `env` block for the server).

| Variable | Default | Purpose |
| --- | --- | --- |
| `RECORDFUL_BRIDGE_PORT` | `47823` | Local port. The Chrome Web Store build of Recordful always uses 47823 |
| `RECORDFUL_BRIDGE_ALLOWED_EXTENSION_IDS` | — | Extra extension IDs allowed to connect, comma-separated (e.g. an unpacked development build). The store build is always allowed; `*` allows any (development only) |
| `RECORDFUL_BRIDGE_STATE_PATH` | `~/.recordful/agent-bridge.json` | Where the pairing is kept |
| `RECORDFUL_BRIDGE_TOKEN` | — | Shared secret instead of pairing, for CI and scripted runs against development builds |
| `RECORDFUL_BRIDGE_REQUEST_TIMEOUT_MS` | `15000` | Base timeout per request (recording calls add their own wait) |
| `RECORDFUL_BRIDGE_CONNECT_WAIT_MS` | `8000` | How long a tool waits for Recordful to connect |
| `RECORDFUL_BRIDGE_LOG_LEVEL` | `info` | `debug`, `info`, `warn` or `error`. Logs are JSON lines on stderr |

The first recordful-mcp on the computer owns the port; every other one (a second AI app, the CLI) shares its connection, and takes the port over if the owner exits. So any number of AI apps can use Recordful at once.
