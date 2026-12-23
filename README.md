# dsh-team-discussion

A team discussion mode and Team tab on top of the built-in **Agent Teams** of [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) (`dsh`).

[中文详细说明](README.zh.md)

## What it does

- **Team discussion mode (explicit switch, off by default)**: a lead session stores `teamTimeline.mode = null | 'group'`. When off, the session behaves like stock Agent Teams — AI-to-AI messages, member notices, lead replies, and the native `@` menu remain available. When enabled from the Team page (or `/team {op:'mode',enabled:true}`), the plugin takes over:
  - shared group-chat transcript for all members; messages from the Team page go to members without invoking the lead;
  - sequential replies and optional multi-round discussion; mute, per-member interruption, drag reordering;
  - member and task panels, task assignment / reassignment / completion / reopening / deletion, member spawning with a per-member model, and a single **Settings** panel per member that edits the opening settings which can change after creation: responsibility and model (provider/model/reasoning effort or inherit the lead's current model); member name and creation context are shown read-only; `/team {op:'setModel',...}` and `/team {op:'setDescription',...}`; task deletion uses the native `delete` tombstone;
  - `@member` routing in the Team page and in the Dialogue tab, plus a member-only `@` menu in team-mode sessions;
  - a read-only `team_read_chat` tool for the lead.
- **Team view tab**: a new `团队` conversation view next to `对话`; unopened mode sessions only show a read-only explanation panel.
- **Hero entry**: the `团队` option on the new-session hero reuses the current blank session, enables the mode, and opens the Team view without creating another session or calling the lead model.
- **Team sessions sidebar entry**: lists active team sessions (including blank ones hidden by the sidebar), with single/multi-select archiving, two-step confirmation for bulk archive, and an **Archived blank** view that can restore archived blank team sessions (DSH's own Archived view hides blank sessions).
- **Full message text**: timeline entries, mirror records, shared-context items, **member trigger context and `team_read_chat` all use full message text** — no per-item or per-batch truncation (only the timeline retains the latest 500 state / 250 wire entries). Replies that were truncated by older plugin versions (2000 chars + `…`) show an "Open member session for full reply" link; the full original remains in that member's own session.
- **Direct member-session messages**: a user message typed in a member's own session is recorded as "user → that member" in the team timeline and shared context (it does not broadcast or trigger others; only that member's read cursor advances), so the timeline no longer shows replies without their prompts.
- **Member model changes persist**: a member's chosen model (set at spawn or changed later via **Settings** / `/team {op:'setModel',...}`) is stored in the lead's durable `memberModels` map and re-applied every time the member agent is created; DSH recreates subagent agents with the parent/default model, so without re-applying the choice the member would silently revert. Changes made through a member's own native model selector are also synchronized. Existing sessions recover the member's last explicit selection from its session history.
- **Task board deletion**: tasks can be deleted with a two-step confirmation in the Task board (or `/team {op:'deleteTask',...}`). This uses DSH's native `delete` action (tombstone): the card disappears, the timeline records "已删除" (`deleted`), and deleting a task that still blocks dependent tasks returns the DSH error; a running member is not interrupted.
- **Editable member responsibility**: each member's responsibility is shown in the member row and edited in the merged **Settings** panel (`/team {op:'setDescription', target, description}`; 1–200 chars, single line). The form starts from the current/original responsibility (the original is captured from `team/member` events and preserved separately as `memberOriginalDescriptions`); saving rewrites the full effective text, and a **Reset to original** button puts the original back into the input (not auto-saved). The effective responsibility is written into the member's team system prompt (live members are refreshed immediately; effective from the next turn). The panel also shows member name and creation context read-only; DSH's roster `description` remains immutable, so the plugin keeps the editable override in `chat.memberDescriptions`.
- **Task replies are tagged**: a member's closing reply to a task assignment carries `task`/`taskId` (shown as a "task" chip and as `member (task): ...` in member-trigger context) and still enters the shared context.
- **@ mention menu**: in a team-mode Team tab, typing `@` lists only this team's members (filtering and pick insert `@name `), including when the Team tab is opened from a member session; the menu falls back to the Team view's member cache if projections are slow/failed, so it does not intermittently stay empty. A new member shows up after the team data refreshes.
- **Member-session view routing**: clicking a member's "Session" opens that member's Chat view (single chat; its prompts/replies are still mirrored into the team timeline). If you select the Team tab inside a member session, it shows the parent team with a banner and its input goes to the **team group chat** (parent lead), never to that member; the member's own Chat tab input goes only to the member.
- Chinese and English UI strings.

## Requirements

- DSH Desktop **2.0.18** / `@deepseek-ai/dsh` **0.2.1-rc.2** (the only version tested; the plugin patches internal Agent Teams / conversation / UI APIs and may break on other versions).
- The `@deepseek-ai/dsh-experimental-agent-team-profile` bundle enabled (it is part of the default desktop profile).

## Install

The plugin is a normal DSH bundle (`dsh.bundle` + `dsh.client` in `package.json`, `cordis.patch.yml` in the package root).

- From npm (published package):
  - CLI: `dsh plugin --profile <profile> add dsh-team-discussion`
  - DSH plugin manager: **Plugins → Add plugin** with `dsh-team-discussion`, or `plugin_manager` with the package name.
- From this repository (source):
  - DSH plugin manager: **Plugins → Add plugin**, or `plugin_manager` with the package directory.
  - CLI: `dsh plugin --profile <profile> add github:yyyc24/dsh-team-discussion` (the repository must be reachable and its dependencies resolvable by the host; GitHub source install is untested on the author's side).
- Local development: add `"dsh-team-discussion": "link:<path>"` as a dependency and append `"dsh-team-discussion"` to `dsh.profile.bundles` in the profile's `package.json`, then install dependencies; or use the plugin manager with the local package directory.

No network calls, telemetry, credentials handling, or build scripts are added by this plugin.

## Usage

1. On a new blank session, click **团队** on the hero; or open an existing team session and go to the **团队** tab → **团队讨论模式：开**.
2. Create members, assign tasks, or send messages from the Team page. `@成员 内容` targets one member; `@all 内容` targets everyone.
3. Use the **团队会话** entry in the left sidebar to see active team sessions and manage archived blank team sessions.
4. Turn the mode off on the Team page to return to stock Agent Teams behavior for that session.

## Compatibility and runtime changes

See the full Chinese documentation ([README.zh.md](README.zh.md)) for the behavior matrix and test record. Key points:

- The plugin **does not edit DSH package files**. It works at runtime:
  - Host: registers a `teamTimeline` session projection and a `/team` command; installs the `team_read_chat` tool and a team system prompt only while mode is on; wraps `agent.send` for team notices/standby behavior; guards `agentTeams.sendMessage/createTask/updateTask` only while mode is on; relaxes `agentTeams.roster.memberName` to allow non-kebab names (reserved: `lead`, `all`, `everyone`).
  - Client: registers the Team view, hero option, sidebar panel and `/team` command view; adds global `.td-*` styles; patches `conversation.sendSession` and the `@` reference source for team-mode sessions; writes the built-in conversation view preference; activates a `team` conversation target.
- Mode-off / non-team sessions keep stock behavior in tests. Global effects while loaded: the member-name validation is relaxed for all teams (restored on unload), and the Team tab/hero/sidebar entries are visible.
- On plugin unload the host restores the patched methods, removes tools/prompts, clears timers/caches; the client restores `sendSession` and `@` sources. A re-apply restores old wrappers first to avoid double wrapping.
- Known limits: DSH has no session-delete API, so the panel archives rather than deletes; the Archived blank view only lists archived **team-mode** blank sessions (non-team blank sessions remain hidden by DSH); real-environment end-to-end team flows were not exercised here (only isolated test environment); static imports of `@deepseek-ai/dsh-session` and `@deepseek-ai/dsh-tools` make the plugin sensitive to future DSH package changes; the timeline keeps the latest 500 state / 250 wire entries (per-message text is not truncated); `stateVersion` is 14 (timeline/shared context/member trigger keep full text; old truncated replies in the real instance were backfilled from member sessions with a backup; new task replies are tagged; existing members' models are stored in `chat.memberModels` and reapplied on every member-agent creation; editable responsibilities live in `chat.memberDescriptions` with defaults from `team/member` events, exposed as `teamTimeline.memberDescriptions`; originals are exposed as `teamTimeline.memberOriginalDescriptions`, and creation source/context as `teamTimeline.memberContexts`; task deletion is a DSH tombstone). DSH's native member `description` is immutable — the plugin's editable responsibility is an override used by the Team page and member prompt, not a rewrite of the DSH roster; member name and context are creation-time and shown read-only in Settings.

## Validation

See [TESTING.md](TESTING.md) for the validated scenarios and counts. The integration tests were run in an isolated DSH home with headless Edge + RPC; test scripts are not included in this package.

## License

[MIT](LICENSE)
