# Validation summary

Validated on **DSH Desktop 2.0.18 / `@deepseek-ai/dsh` 0.2.1-rc.2** in an isolated `DSH_HOME` (separate profile, Web host + headless Edge, real input events), and installed into a real desktop profile through the DSH plugin manager. Integration test scripts are kept in the development workspace outside this package and are not included here; this file records what was exercised.

## Mode-off compatibility (stock Agent Teams)

| Area | Result |
|---|---|
| Mode on/off switch; off restores AI↔AI private messages, member notices, lead reply, `/team` tool removal, no further mirror records | 24/24 |
| Non-team and mode-off team behavior, built-in `send_message` guard only in group mode | 15/15 |
| Group chat does not write lead turns/inbox/logs; only plugin mirror records | 10/10 |
| `team_read_chat` tool available only in group mode and read-only | 4/4 |

## Team discussion mode

| Area | Result |
|---|---|
| Sequential order, mute, discussion rounds, queue preemption | 14/14 |
| Shared context, discussion chains, new messages during a chain | 16/16 |
| `@` member routing, `@all`, mode-off native `@`, member-only menu | 14/14 (at-lock), 10/10 (mention UI), 5/5 (native `@` reference) |
| Blank-session hero start (reuse session, no fake prompt, no lead turn) | 10/10 |
| Sidebar/hero styling and Team tab activation | 9/9 |

## Team sessions panel

| Area | Result |
|---|---|
| Archived sessions excluded; auto-refresh; restore | 6/6 |
| Bulk archive confirmation, single archive, multi-select, archive selected | 16/16 |
| Archived blank view (list, single restore, restore all, re-archive) | 11/11 |

## Robustness / lifecycle (latest fixes)

| Area | Result |
|---|---|
| Team page → Dialogue → close mode while Team view is unmounted → `@member` in Dialogue yields clean native user message; Team tab is not stolen back; host defensively unboxes stale group control messages for team leads | 5/5 |
| Real profile install via plugin manager: `application: applied`, no warnings; client slots `team-sessions`, `team`, `team-discussion-hero` active and unique; host log no plugin errors | passed |
| Real profile live disable → enable: both `applied`, no warnings; slots removed/restored; host loaded again; no plugin errors | passed |
| Long messages: 2564-char user message and 2508-char member reply are complete in timeline projection, mirror records and Team page UI (no ellipsis) | 7/7 |
| Full model context: member trigger carries a 5012-char message in full (trigger 5134 chars); a 16264-char batch (5012 + 11252) is delivered in full (trigger 16390 chars, both start/end markers); `team_read_chat` uses full text | 2/2 |
| Legacy truncated replies: old entries (2000 chars + `…`) show a link to open the member session, where the full reply is stored (verified in the real instance: 3 truncated replies, full originals 2267 / 6601 / 2507 chars) | verified (read-only scan + UI link) |
| Member-session direct user message: timeline `user → member` entry + lead `member-user:` mirror; target's next trigger excludes its own direct prompt (seen advanced), other member's trigger includes it; task reply carries `task`/`taskId` and appears as `name (task): ...` in shared context; a non-task reply is untagged | 8/8 |
| Real main-instance backfill: 3 old truncated replies replaced with full 2267/6601/2507-char texts; seq 100 old task reply tagged `task:true, taskId:task-1`; v11 projection of the modified copy verified (lengths, no ellipsis, task tag, 116 events, seq order unchanged) | passed (backup + copy validation) |
| Member model change: cold member gets pending `memberModels` → after trigger `modelSelection.next` is the new model and pending is cleared; live member changes immediately; `inherit:true` uses the lead's current (or default) model; lead unchanged; bad member/model rejected | 6/6 |
| Edge UI: member row "Model" button opens the form pre-filled with current provider/model/effort; selecting another model and submitting updates the member row and shows the success notice | passed (headless Edge) |
| Member-session Team tab routing: after opening a member session, "Chat" tab is selected (single chat); switching to the member's "Team" tab shows the parent team plus `hint.memberSession`; input there becomes a team user entry (`targetName=团队`, `targetId=lead`), not a direct member message; member session has no direct user message for it | passed (headless Edge) |
| Member model persistence: spawn-selected model and setModel-changed model both stay on all subsequent member triggers (including across member-agent recreation); `memberModels` mapping is not cleared | 8/8 |
| Task deletion: pending/unassigned and assigned tasks disappear from the task board after `deleteTask`; timeline records status `deleted` with "已删除"; deleting again or a missing task returns an error; other tasks stay | 8/8 |
| Member responsibility edit: spawn writes the role mapping; wire exposes merged defaults+override plus `memberOriginalDescriptions`/`memberContexts`; setDescription updates it while the original stays; a triggered member's reply repeats the new role marker (proves it reached the system prompt); empty/too-long/multiline/missing-member inputs error; invalid edits keep the previous mapping | 13/13 |
| Legacy session migration: a copy of the real `session-10fc8c96` log (created before role mapping existed) rebuilds via v14 projection and restores the custom DeepSeek responsibility, default gpt responsibility, originals and creation context (`spawn`/`fresh`) | 5/5 |
| Edge UI (merged Settings): one "Settings" button; panel prefilled with current responsibility (original as base) and read-only name/context; save updates the row and closes the panel; reopening shows the edited responsibility; "Reset to original" puts the original back; editing responsibility and model in one panel saves both (row and `memberModels` updated); task delete uses two-step confirm, card disappears, timeline shows "已删除" | 10/10 |
| @ mention menu: lead Team tab lists members only; after opening a member session "Chat" is selected; member Team tab shows parent team, banner, and its @ menu lists parent members without native references; adding a new member while that tab is open refreshes the @ menu to include it | 5/5 |

## Not covered

- Real-environment end-to-end team-session flow (install/slot/start-stop only; no real sessions were created or modified).
- Real DSH upgrade changes; multi-window Desktop; system file picker attachments; touch/IME input.
- Large-scale archived-session scan performance.
