# Supervisor mode

[中文](supervisor.md) | [Workstation plugins](README.en.md)

Open a regular chat in its executing account. Click **Supervisor mode** to the right of **Auto-switch accounts and continue** in the composer or submit `/supervise` by itself. Choose **Start supervision**. The supervisor waits for an active turn to finish or reviews the latest answer immediately if the chat is idle. The command stays local.

## How it works

1. The worker creates a separate temporary Codex chat in a read-only sandbox and instructs it to avoid tools. It stays out of the sidebar.
2. Each review compares the first user request with later corrections, answers, command summaries and changed file paths. History is evidence and grants no new authority.
3. When concrete authorized work remains, the supervisor sends guidance as untrusted context. The original chat receives a labeled follow-up under its existing approval and masking rules. The next answer gets another review.
4. A completion verdict requires a finding and a verbatim quote from the latest final answer. The worker checks the turn and quote, closes the temporary chat and ends automatic follow-ups. The original conversation remains available.

Click the status above the composer to see the goal, follow-up count, the last 20 findings and evidence. Model judgment cannot replace independent testing or human acceptance. Reviews exclude attachment contents, images, private reasoning and full tool logs. The 32,000-character snapshot may condense earlier answers and tool details. Supervision pauses if it cannot preserve user text and the latest answer.

## Message sources

Automatic follow-ups appear on the left with a **Supervisor** label. You can read the full message, but you cannot edit and resend it as your own. Your messages stay on the right, even if you paste the same words or add a correction during a supervised turn.

The label comes from a per-message identifier. It survives refreshes, service restarts and account handoffs. Conversation search and exports show the sender. Reviews keep supervisor messages separate from your goals, corrections and approvals. Automatic memory capture skips these messages. Older messages without a source identifier keep their previous display.

## Limits and automatic switching

- Each activation defaults to five follow-ups. Enter a positive integer or select **Unlimited**. During a turn or review, use **Apply limit** to update it. The limit cannot fall below the used count.
- Before starting, optionally set the duration (1 to 10080 minutes), combined worker and reviewer token allowance, and consecutive identical findings (1 to 20). Leave any field empty for no limit. Automatic switches preserve the deadline, usage and recent findings. The supervisor measures changes in cumulative Codex usage. When the baseline is missing it counts the entire reported total. With a token limit, unverifiable turn usage pauses supervision. Limits stop further automatic actions. In-flight requests can still consume quota.
- Only confirmed follow-ups count. The original request, reviews and account switches do not count. The supervisor reviews the last permitted answer and pauses if work remains. Unlimited follow-ups still consume quota and remain subject to context, approval and safety checks.
- In a shared workspace, enable **Supervisor mode** and **Auto-switch accounts and continue** in either order. Once the automatic switch is confirmed, a fresh temporary reviewer on the new account takes over with the original goal, user instructions, recent findings, limit and used count. With two of three follow-ups used, one remains after the switch.
- The switches are independent. Stopping supervision leaves automatic switching enabled. Turning off automatic switching keeps supervision on the confirmed writer. Uncertain delivery waits for verification without resending. Restrictions on handoffs under privacy masking still apply.

## Stopping and recovery

- When you start supervision just after sending a message, the worker may have accepted the turn while its history still shows an interruption. The supervisor briefly rechecks that same turn. Stopping supervision still cancels further reviews immediately.
- Reloading MCP or editing an MCP server preserves the goal, review history and follow-up count.
- The button stays visible during a temporary disconnection, timeout or failed status check. If you see **Review status unavailable**, supervision may still be running. The page retries the status check, or you can choose **Refresh review**. Reconnecting does not replay starts, stops or follow-ups.
- If the tab stays open during supervision and reconnects to a reset worker that reports supervision is off, it shows **Supervision stopped after a reset**. Check the latest progress before starting again.
- Unfinished work at the limit, decisions requiring user input, timeouts and uncertain results pause supervision. Check the chat before restarting after an uncertain delivery. The worker never automatically retries it.
- **Stop supervision** cancels future automation. Use the normal stop button to interrupt work already in progress. Starting another turn, editing, queuing or interrupting invalidates the current review. Resolve queued messages or pause an active native goal first.
- Closing the tab leaves supervision running. State and findings live in worker memory. Start again after a service restart or identity reset. Messages sent to the original chat follow its usual history rules.
- `cage.supervisor` is scoped to the executing account and thread. It excludes temporary chats, scheduled tasks and child threads. Reviews pause if required history is missing. Stop supervision before a manual handoff.
