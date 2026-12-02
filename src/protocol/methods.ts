// Methods the bridge may call on the extension. Params are validated here
// before they go on the wire; results are passed through to the agent as-is
// (the extension is the source of truth for their shape, see docs/protocol.md).

export const Method = {
  StatusGet: "status.get",
  RecordingStart: "recording.start",
  RecordingStop: "recording.stop",
  RecordingPause: "recording.pause",
  RecordingResume: "recording.resume",
  RecordingMarker: "recording.marker",
  CaptureProbe: "capture.probe",
  // Page tools: act on the tab the user handed to Recordful (see page.ts).
  PageNavigate: "page.navigate",
  PageSnapshot: "page.snapshot",
  PageClick: "page.click",
  PageType: "page.type",
  PagePress: "page.press",
  PageScroll: "page.scroll",
  PageWaitFor: "page.waitFor",
  PageScreenshot: "page.screenshot",
  PageHover: "page.hover",
  // A file for page.setFiles, sent in pieces under the frame cap.
  PageFilePart: "page.filePart",
  PageSetFiles: "page.setFiles",
  // A note in the page asking the person to do a step, until they press Done.
  PageAwaitUser: "page.awaitUser",
  // Work in recordful.app tabs: pictures of a video as edited, the editor
  // opened at a moment, voice lines made there.
  AppStills: "app.stills",
  AppOpenEditor: "app.openEditor",
  AppMakeVoiceLines: "app.makeVoiceLines",
  // A Recordful screenshot of that tab, opened in the screenshot editor.
  ShotTake: "shot.take",
  // Recordings once they exist: uploads, cloud videos, transcripts (see video.ts).
  AccountGet: "account.get",
  TakesList: "takes.list",
  VideoUpload: "video.upload",
  VideoGet: "video.get",
  VideoList: "video.list",
  VideoTranscript: "video.transcript",
  VideoSummary: "video.summary",
  // Managing videos, folders and comments (Recordful Pro).
  VideoUpdate: "video.update",
  VideoDelete: "video.delete",
  VideoRestore: "video.restore",
  TrashList: "trash.list",
  VideoEngagement: "video.engagement",
  VideoComment: "video.comment",
  VideoCommentDelete: "video.commentDelete",
  VideoLike: "video.like",
  VideoMove: "video.move",
  FolderList: "folder.list",
  FolderCreate: "folder.create",
  AnalyticsGet: "analytics.get",
  MembersList: "members.list",
  MembersInvite: "members.invite",
  StorageGet: "storage.get",
  // One JSON-RPC message for recordful.app/mcp, sent with the extension's sign-in
  // (src/core/hostedTools.ts proxies the hosted tools through it).
  CloudMcp: "cloud.mcp",
} as const;
export type Method = (typeof Method)[keyof typeof Method];

export const METHODS: readonly Method[] = Object.values(Method);

export const isMethod = (value: string): value is Method =>
  (METHODS as readonly string[]).includes(value);
