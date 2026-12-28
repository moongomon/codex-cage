# Cage privacy masking

[简体中文](redaction.md) | [Plugin API](README.en.md)

**The first launch defaults to preview only. Live messages still follow the original path.** Open Privacy masking in Settings and try fictional data. Preview runs on the workstation without calling the upstream model or adding samples to drafts or check history. Saving rules changes configuration only.

## Enable and verify

1. For a source checkout, run `bun run build:redact` in `webui` with Bun and Go 1.26.8 or a compatible later version. Both Dockerfiles include this step. The detector uses [Magpie v0.1.7099](https://github.com/yetone/magpie/tree/v0.1.7099/internal/redact) under the [MIT license](../../webui/plugins/redact/MAGPIE-LICENSE).
2. Choose categories, block actions and optional detectors in preview. Add up to 256 terms, one per line, each 3 to 512 bytes long. Add up to 32 prefix or RE2 rules. A prefix must be followed by at least eight letters, digits, underscores or hyphens. A regex with captures uses its first group. Try a fictional term such as “Fog Harbor” and check for a `{{TERM_…}}` replacement. Keep credentials out of the term list.
3. Save the rules. You can enable masking during a chat. Busy workstations pause new sends and reconnect when current tasks finish. Existing turns remain unprotected. Close temporary chats and voice sessions to allow reconnection. During handoffs or room transfers you may need to retry. Choose **Settings → Privacy masking → Enable masking**. Configuration works without model credentials. Each workstation reconnects to Codex and uses its own credentials for delivery.
4. Send the fictional term in a fresh chat. Expand **Masking checks** below your message and inspect **Before Codex** and **Before the model**. The second check may see only a placeholder and report zero matches. Settings shows a pending or paused state until the first successful outbound check. Testing used isolated mock upstreams. Verify login, model selection, tools and quota behavior on a test workstation before production use.

Tool output is checked both in parts and as a whole. In a JSON tool result, Cage checks the first available string among `output`, `message` and `result` together with adjacent output. It inspects the remaining fields separately. Escapes such as `\x2d`, `\x40` and `\x20` in unit names are preserved when checks pass. Terminal escapes are also checked after decoding and stripping controls. When credentials appear alongside escapes, decoding the masked text must give the same result as masking the decoded text. A doubly escaped backslash or malformed Unicode example in tool code can cause the entire field to be replaced by a placeholder.

When you send another message after a final answer, earlier tool text may contain inline data or escapes that Cage cannot inspect. In that case Cage withholds the text arguments and results of all tools in that completed turn from the model request to avoid sending duplicate fragments. The model retains the dialogue and call relationships but may need to look up tool details again. Local history is unchanged. This handling excludes the current turn, user messages and assistant replies. Split escapes, block rules matching outgoing content and detector failures still stop delivery.

Existing OpenAI threads retain their original ID and provider. Protected requests use the local gateway. Prior protected threads using the legacy provider also appear while protection is enabled. The gateway excludes optional encrypted reasoning replay, internal attribution, sampling metadata and encrypted duplicates of readable agent messages. It leaves local history untouched and blocks encrypted-only agent messages.

## Shared settings and deployment locks

One deployment shares the switch, categories, terms, rules, detectors and block actions across existing and new accounts. The login, checks and placeholder mapping stay separate. To turn off WebUI protection, select **Disable masking** and confirm for all workstations. If a save or switch is unconfirmed, reread the settings before retrying. Concurrent writes based on an older revision are rejected.

Account mode mounts the same persistent `masking-settings` volume on the hub and every worker. Upgrade them together. For a manual multi-process deployment set `CAGE_REDACTION_HOME` to the same writable local directory with SQLite file locking on every instance. Preserve `settings.sqlite` and `initialized`. Single-workstation installations use `$CODEX_HOME/codex-cage/redaction/` and the adjacent `redaction.lock`.

Older private term lists are never published automatically. Review the old `policy.json` locally and enter only rules intended for all accounts. An existing deployment lock blocks that worker until the shared route and checks satisfy its requirements.

For an administrator-enforced route, set one of these values in the environment or Compose `.env` and recreate the services. The WebUI cannot disable this protection.


| Environment setting | Fixed upstream |
| --- | --- |
| `CAGE_REDACTION=chatgpt` | Codex Responses using ChatGPT login |
| `CAGE_REDACTION=api` | Responses using an OpenAI API key |

**Deployment locks survive restarts.** Removing the environment variable or UI does not release the lock. While protected, rule changes may only maintain or strengthen checks. Restore a consistent backup if files are damaged. An empty replacement volume or rollback of the entire store cannot be detected reliably.

## Optional local models and images

Rules work without model weights. For additional detection, run this in the repository root with a destination outside the checkout.

```sh
sh webui/plugins/redact/models.sh "$HOME/cage-redact-models"
```

The script downloads pinned AstrLink Guard and PP-OCR weights from Hugging Face and verifies SHA-256 digests. Mount the directory read-only at `/opt/cage-redact/models` in the worker or set `CAGE_REDACTION_MODELS` to a readable absolute path inside the workstation. Runtime never downloads weights. Select the required detectors and save. Initial CPU checks can take tens of seconds. Missing weights, corruption, timeouts and parsing failures stop delivery. No fallback to weaker rules is available.

- AstrLink Guard detects names, addresses and other potential sensitive values locally. Higher confidence cutoffs may miss more matches. Once locked, the cutoff can only be lowered.
- PP-OCR handles inline PNG and JPEG data and local images in the upload directory. Limits are four images per request, four million pixels per image, 4096 per dimension, 4 MiB per upload and 8 MiB for the JSON including Base64 overhead. Matching lines are painted black and the image is re-encoded as PNG. The original file stays intact. An empty reading stops delivery unless the exact PNG was already fully masked by this worker under the same policy.
- Detection can miss data or misclassify it. Small text, rotation and busy backgrounds are especially challenging. Use fictional test data.

## Checks and records

The [workstation middleware](../../webui/redaction.js) inspects input sent to Codex, including follow-ups, memories, other context and tool results. The [local gateway](../../webui/redaction-gateway.js) checks model requests again, including project instructions, tool parameters, output, prior replies and compaction input. Neither stage relies on Codex hooks. Only HTTP Responses and inspectable compaction requests to fixed destinations are supported. Each forward checks the login, session and policy version. Redirects are disabled. When the upstream outcome is unknown, check the conversation before retrying. The gateway does not replay the request.

Credential detection always runs. Private keys and recovery phrases default to blocking. Personal data categories, case and word boundaries, format preservation for some keys and per-category blocking are configurable. Blocking takes precedence. Unresolved short captures, overlaps, split values and immutable protocol identifiers can stop the entire request.

### Reading past checks

Expand **Masking checks** under the first user message of a protected turn. Follow-ups and later model calls appear in the same list. Each entry shows the stage, time, sources, categories, occurrence count, distinct values and elapsed time when available. **No matches** means a completed inspection found nothing. **No record for this turn** means there is no confirmed association. Older in-memory records cannot be reconstructed. **Retry loading** only reads history.

**Settings → Privacy masking → Check history** also includes blocked checks and inspections without a confirmed turn. Both views show the newest entries first, 50 per page. Settings totals apply to the current page. An inspection does not prove that the model received a request.

The [local history store](../../webui/redaction-history.js) keeps statistics and association IDs in `$CODEX_HOME/codex-cage/redaction/checks.sqlite` without a time or count limit. Preview samples and temporary chats are excluded. Keep the Codex home on persistent storage with enough free space. Archiving or deleting a chat leaves the check log intact. If a required record cannot be written, delivery stops. The log is scoped to the route and login. Switching back restores access. A new API key has a separate history.

The log excludes message bodies, images, credentials and placeholder mappings. Live mappings can expire after five minutes of inactivity, eviction, a login change, thread release or restart.

**Show saved term** only works when a live mapping matches a saved custom term exactly and passes safety checks. Collapsing the record removes the displayed value. Credentials are never automatically substituted into replies, tool arguments, commands, exports or patches. History may retain placeholders. The original features continue to manage local files, drafts, pending queues and memory storage.

## Limits

Protection covers model requests managed by Cage. It cannot retract previously sent data or erase old history. Direct tool networking, browser uploads, third-party MCP servers, separate terminal CLI sessions and local storage are outside its scope. Protected mode blocks unverified account handoffs, agent rooms, remote workstations, realtime voice, migrations, file references, opaque encrypted or signed content and unknown protocols. It does not cover all workstation traffic.

Cage adopts Magpie's local detection, thread mappings, preview, category actions and statistics. To keep checks mandatory, it omits warning-only actions, plaintext allowlists, automatic credential restoration for tools and direct fallback. Full request comparisons and multi-day analytics are unavailable.
