# Security model

recordful-mcp lets a local program start screen and tab recordings and click and type in a browser tab. The design assumes that any process, web page or other extension on the machine may try to abuse it.

## Threats and mitigations

| Threat | Mitigation |
| --- | --- |
| Someone who never asked for AI control gets it | The extension makes no connection at all until the user turns on AI agents (Recordful popup → More → AI agents). Turning it off disconnects at once |
| A remote machine connects | The server binds `127.0.0.1` only, and this isn't configurable |
| A web page (including via DNS rebinding) connects to the port | Browsers always send `Origin` on WebSocket upgrades, and the upgrade is refused unless it's an allowed `chrome-extension://` origin |
| Another extension connects | Only the Chrome Web Store build of Recordful is allowed by default; other IDs must be added explicitly (`RECORDFUL_BRIDGE_ALLOWED_EXTENSION_IDS`) |
| An app the user didn't mean to approve gets paired | Pairing needs the user to type the 4-digit code the agent shows in chat into Recordful's own window, then click Allow (three wrong codes decline). A program the user isn't talking to has no way to show them its code. Pairing is only ever started by a user gesture, never by an automatic reconnect |
| A local process pretends to be the extension | HMAC challenge-response over a per-pairing secret; the secret is never sent after pairing |
| **A rogue local process grabs the port first and tries to control Recordful** | The extension verifies the server's proof and refuses all requests until it passes. An unpaired rogue server can only ask to pair, and the window wants a code the user only ever gets from their agent |
| Replaying a captured handshake | Fresh 32-byte nonces from both sides on every connection; proofs are bound to role and both nonces |
| The agent acts outside the intended tab | Page tools act only on the tab the user handed over by clicking the Recordful icon, a tab the agent opened itself with `navigate`, or the tab being recorded; diagnostics (`capture.probe`, `status.get`) don't reveal other tabs' addresses or titles. A tab the agent opens is an ordinary tab in the user's Chrome profile, signed in wherever the user is, and `navigate` may open any http(s) address: an agent that reads a page can be steered by what the page says, so the agent's instructions tell it to use test data and the user should only connect agents they trust |
| Silent control | The Recordful icon shows an "AI" badge, and the AI agents page names the connected app, while a session is live |
| Secret leakage through logs | Logs go to stderr only, and fields named `token`, `proof`, `secret` or `authorization` are redacted |
| The pairing file readable by other users | Written with mode `0600` in a `0700` directory on POSIX, atomically (write, then rename); on Windows it inherits the user-profile ACL |
| A page talks the agent into uploading the user's files | `set_files` attaches only absolute paths to picture, video, audio, PDF and document files, never hidden files or anything in a hidden folder (`.ssh`, `.env`, `~/.recordful`), 50 MB in all, checked on disk before anything is read |
| Memory exhaustion | 1 MiB frame limit, handshake and pairing deadlines, a single session, heartbeat eviction, and unproven peer sockets that make way for newer ones |
| Test shortcuts reaching users | A baked-in shared secret and port override exist for scripted tests only, and are compiled out of every non-development build |

## Out of scope

- Malware running as the same OS user. It can read the pairing file and could already capture the screen itself.
- Other OS users on a shared computer. 127.0.0.1 is shared between users, and a local program can claim any `Origin`, so another user's program can pair with this user's recordful-mcp as if it were Recordful, receive what the agent sends and answer it. It still can't control this user's Chrome, which only obeys a server that proves the pairing secret.
- A user who approves a pairing without checking the code.

## Revoking access

- In Chrome: Recordful popup → More → AI agents → Paired AI apps → **Forget**, or turn AI agents off.
- On the computer: `npx -y recordful-mcp unpair --all` (or `unpair <extension-id>`). Recordful asks to pair again the next time it's needed.

## Reporting

Report vulnerabilities privately through [GitHub security advisories](https://github.com/iKislay/recordful-mcp/security/advisories/new). Please don't open a public issue.
