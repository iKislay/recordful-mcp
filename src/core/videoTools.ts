// Tools for recordings once they exist: upload a local one, follow a video
// until it's ready, list local recordings, read a transcript back, and check
// storage before an upload. The rest of the library (list, rename, share,
// delete, folders, comments, analytics, members) is the hosted server's,
// offered by proxy (hostedTools.ts). The waiting lives in ../workflows.ts (shared with the CLI); here it
// is wrapped as tools that report MCP progress while they wait.
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { RequestHandlerExtra } from "@modelcontextprotocol/sdk/shared/protocol.js";
import type { CallToolResult, ServerNotification, ServerRequest } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { Method } from "../protocol/methods.js";
import { parseVideoParams, videoParams } from "../protocol/video.js";
import { getVideoAndWait, transcriptAndWait, uploadAndWait, type Call, type Progress } from "../workflows.js";

type Handle = (fn: () => Promise<unknown>) => Promise<CallToolResult>;
export type Extra = RequestHandlerExtra<ServerRequest, ServerNotification>;

// Waits are bounded so a tool call always returns; the agent can call again.
const waitTimeout = (fallback: number) =>
  z
    .number()
    .int()
    .min(1_000)
    .max(30 * 60_000)
    .optional()
    .describe(`How long to wait, in milliseconds (default ${fallback}). If it runs out, call again to keep waiting.`);

// MCP progress notifications, for clients that asked for them.
export const progressFor = (extra: Extra | undefined): Progress => {
  const token = extra?._meta?.progressToken;
  let step = 0;
  return async (message, progress, total) => {
    if (token === undefined || !extra) return;
    step += 1;
    await extra
      .sendNotification({
        method: "notifications/progress",
        params: { progressToken: token, progress: progress ?? step, ...(total ? { total } : {}), message },
      })
      .catch(() => {});
  };
};

export const registerVideoTools = (server: McpServer, call: Call, handle: Handle) => {
  server.registerTool(
    "list_recordings",
    {
      title: "List local recordings",
      description:
        "List the recordings saved on this computer (newest first): each takeId, size, when it was recorded, and its videoId if it was uploaded. Recordings made while signed in to Recordful Pro go straight to the cloud instead; see list_videos.",
      inputSchema: {},
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async () => handle(() => call(Method.TakesList, {})),
  );

  server.registerTool(
    "upload_recording",
    {
      title: "Upload a recording",
      description:
        "Recordful Pro only (check get_status recorder.account.plan first). Upload a local recording to recordful.app and, by default, wait until the upload finishes. Defaults to the last recording. Returns the videoId and its view and edit links. A recording made in the cloud is already uploading, so this just returns it. Then get_transcript reads it back.",
      inputSchema: {
        ...videoParams.upload,
        wait: z.boolean().optional().describe("Wait for the upload to finish (default true)."),
        timeoutMs: waitTimeout(240_000),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    },
    async (args, extra) => handle(() => uploadAndWait(call, args, progressFor(extra))),
  );

  server.registerTool(
    "get_video",
    {
      title: "Get a video",
      description:
        'A Recordful video\'s title, length, who may watch it, its view and edit links, and its upload stage: "uploading" → "processing" → "ready". With wait, keeps checking until it\'s ready. Defaults to the last recording.',
      inputSchema: {
        ...videoParams.get,
        wait: z.boolean().optional().describe('Wait until the video is "ready" (default false).'),
        timeoutMs: waitTimeout(180_000),
      },
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    async (args, extra) => handle(() => getVideoAndWait(call, args, progressFor(extra))),
  );

  server.registerTool(
    "get_summary",
    {
      title: "Read the AI summary and chapters",
      description:
        'Recordful Pro only. A Recordful video\'s AI summary (2 to 4 sentences) and chapters ([{ startSeconds, title }], the first at 0), as shown on its page. Reading is free. If there is none (status "none"), writing one spends the workspace\'s AI credits (about 1 to 2 a summary): ask the user first, then call with generate: true. Needs a transcript (status "no_transcript": call get_transcript first). OUT_OF_CREDITS means none are left this month. Defaults to the last recording.',
      inputSchema: videoParams.summary,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    },
    async (args) => handle(() => call(Method.VideoSummary, parseVideoParams(videoParams.summary, args), 100_000)),
  );

  server.registerTool(
    "get_transcript",
    {
      title: "Read a transcript",
      description:
        'Recordful Pro only (check get_status recorder.account.plan first). Read back what was said in a Recordful video. Starts transcribing if it hasn\'t been yet, and by default waits until it\'s done, including for an upload still in progress. format: "text" (default), "vtt" (timed captions), or "both". With query, returns only the moments that mention it (startMs, endMs, text; up to 30) instead of the whole transcript, so search with it first on long videos. Defaults to the last recording; a recording only on this computer must be uploaded first (upload_recording).',
      inputSchema: {
        ...videoParams.transcript,
        format: z.enum(["text", "vtt", "both"]).optional().describe('"text" (default), "vtt" (with timestamps), or "both".'),
        query: z.string().trim().min(1).max(200).optional().describe("Find what was said about this: returns only the matching moments, with times."),
        wait: z.boolean().optional().describe("Wait until the transcript is ready (default true)."),
        timeoutMs: waitTimeout(300_000),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    },
    async (args, extra) => handle(() => transcriptAndWait(call, args, progressFor(extra))),
  );

  server.registerTool(
    "get_storage",
    {
      title: "Check storage",
      description:
        "Recordful Pro only (check get_status recorder.account.plan first). How much of the user's Recordful cloud storage is used (bytes, percent) and whether more can be uploaded. Read-only.",
      inputSchema: {},
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    async () => handle(() => call(Method.StorageGet, {}, 40_000)),
  );
};
