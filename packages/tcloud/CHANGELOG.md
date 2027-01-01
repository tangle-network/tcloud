# Changelog

## 1.0.5

- A streamed answer that fails or is cut off now throws a `TCloudError`. Before, `chatStream`, `askStream` and bridge sessions returned normally when the server sent an error event or the stream just ended, and a half answer looked like a whole one. `[DONE]` or a `finish_reason` other than `error` or `timeout` marks the end of a whole answer.
- Leaving the loop early closes the connection.
- `tcloud keys create` and `tcloud keys list` work. They asked an address that only a signed-in browser may use and were refused every time. They now use the account service, as `client.createKey()` and `client.keys()` do: a new key belongs to the key you are logged in with, and the list shows only such keys.
- Every `tcloud` command that fails now ends with exit code 1. `chat`, `models`, `operators`, `credits` and `keys` printed an error and ended with 0.
- `tcloud credits balance` shows the latest transactions instead of crashing. `client.transactions()` returns the list its type promised. It returned an object with the list inside.
- `tcloud login` survives a lost connection while it waits for the browser. `tcloud whoami` says "unknown" for a plan or balance the server could not read, not "free" and $0.
- `tcloud decide --choice action=refund,replacement` sends the options as the README shows it, and `--choice` can be given several times.
- `client.pollVideoJob()` waits for a video as `client.pollAvatarJob()` does for an avatar. Both stop at once when a job was cancelled or has expired.
- `tcloud auth set-key` asks for the key when you give none. `tcloud whoami` and `tcloud auth whoami` show the same details.

## 1.0.4

- Accept the local spending key and commitment for signing; complete generated wallets remain supported.

## 1.0.3

- Export the ShieldedCredits typed-data contract for Router and inference-bazaar; signing and serialized payment headers remain compatible.

## 1.0.2

- Forward `gpuLease` spend and lifetime settings when creating a GPU sandbox. Accelerator and lease types come from the Sandbox SDK.

## 1.0.1

- Import the `AgentProfile*` types from their owner, `@tangle-network/agent-interface` (now a direct dependency), instead of the Sandbox SDK, which is removing its compatibility re-export. The re-exported names and shapes are unchanged. tcloud-agent 1.0.1 does the same.

## 1.0.0

- First stable release, the same code as the last 0.x release. Later compatible changes ship as patch releases ([release versioning](https://github.com/tangle-network/agent-runtime/blob/main/docs/release-versioning.md)).

## 0.8.6

- Move the SDK and `@tangle-network/tcloud-agent` 0.5.0 to Sandbox 1.x (`^1.0.15`). Agent App 0.63.67 and Agent Runtime 1.0.0 peer Sandbox `^1`, so the `<1.0.0` range gave every app a second Sandbox copy or an override. tcloud's Sandbox surface (the `Sandbox` client, `create`, and the re-exported `AgentProfile*` types) typechecks unchanged against 1.0.15.

## 0.8.5

- Accept every Sandbox 0.x release from 0.58.4 (`>=0.58.4 <1.0.0`). tcloud uses only the `Sandbox` client, `create` and the re-exported `AgentProfile*` types, and a range that ended at the next Sandbox minor held every consumer below Sandbox 0.65 until tcloud released again. A consumer now installs tcloud next to Sandbox 0.68 without a second Sandbox copy; its own typecheck covers each later Sandbox minor.

## 0.8.4

- Accept Sandbox 0.61 through 0.64 (`>=0.58.4 <0.65.0`). Sandbox 0.64.0 carries `backend.metadata.isolationPrincipal`, which keeps one UID, HOME and OpenCode session per session and member, so a consumer on 0.64 can install tcloud without a second Sandbox copy. tcloud's Sandbox surface (the `Sandbox` client, `create`, and the re-exported `AgentProfile*` types) is unchanged in 0.64.0.

## 0.7.0

Requires Node 22.12 or later, because commander 15 does.

- Move the SDK and the Pi package to the published Sandbox 0.55 line (`>=0.55.3 <0.56.0`).
- Update commander to 15 and viem to 2.56.9.
- The Pi extension (tcloud-agent) now names its optional peer `@earendil-works/pi-coding-agent` 0.87, the renamed Pi package, and checks against its real types.
- Build with tsdown and TypeScript 7. Export paths, formats and entry file names are unchanged.

## 0.6.0

Requires Node 20.19 or later. GTR proof uses Node 22.

- Forward chat, streaming-chat and search cancellation to the actual HTTP transport and response body. Abort retry waits without another attempt. Preserve cancellation through the relayer.
- Expose per-response `tangle.costUsd` with a receipt/rates source. Never label the legacy aggregate fallback estimate as a reported cost. This avoids concurrent-call accounting races in consumers.
- Meter billed response headers even when token usage is absent. Apply aggregate spend limits to those charges.
- Move the SDK and Pi package to the published Sandbox 0.54 line. No Sandbox REST facade or agent-runner consolidation is included.
- Retain the Pi raw-HTTP deletion already merged in #58.

Knowledge's transport migration must install this published release before it can use these APIs. A packed candidate is only a pre-release build check, not a registry publication.
