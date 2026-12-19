/* dsh-team-discussion — Client half (browser bundle).
 * Registers a "Team" conversation view tab: unified group-chat style timeline,
 * member/task side panel, task dispatch and spawn forms, plus member actions.
 * All mutations go through the host `/team` command so UI and text share one path.
 */
window.__ModuleLoader__.load({
  id: 'dsh-team-discussion',
  factory(require) {
    const module = { exports: {} };
    const React = require('react');
    const h = React.createElement;
    const { useEffect, useLayoutEffect, useMemo, useRef, useState } = React;

    const NS = 'dsh-team-discussion';
    const ASIDE_KEY = 'dsh-team-discussion:aside-collapsed';
    // 团队时间线滚动记忆：按 lead 会话保存 {top, atBottom}；无缓存时自动滚动到底部。
    const SCROLL_KEY = 'dsh-team-discussion:scroll:';
    const scrollMemory = new Map();
    const isNearBottom = (el, threshold = 48) => el.scrollHeight - el.scrollTop - el.clientHeight <= threshold;
    const readScrollState = (sessionId) => {
      try {
        if (scrollMemory.has(sessionId)) return scrollMemory.get(sessionId);
        if (typeof window === 'undefined' || !window.localStorage) return undefined;
        const raw = window.localStorage.getItem(SCROLL_KEY + sessionId);
        if (raw === null || raw === undefined) return undefined;
        const parsed = JSON.parse(raw);
        if (!parsed || typeof parsed !== 'object' || typeof parsed.top !== 'number' || !Number.isFinite(parsed.top)) return undefined;
        const state = { top: Math.max(0, parsed.top), atBottom: parsed.atBottom === true };
        scrollMemory.set(sessionId, state);
        return state;
      } catch (error) { return undefined; }
    };
    const writeScrollState = (sessionId, state) => {
      try {
        const record = { top: Math.max(0, state.top), atBottom: state.atBottom === true };
        scrollMemory.set(sessionId, record);
        if (scrollMemory.size > 200) {
          const oldest = scrollMemory.keys().next().value;
          if (oldest !== undefined) scrollMemory.delete(oldest);
        }
        if (typeof window !== 'undefined' && window.localStorage) {
          window.localStorage.setItem(SCROLL_KEY + sessionId, JSON.stringify(record));
        }
      } catch (error) { /* ignore */ }
    };

    const zh = {
      'view.label': '团队',
      'view.chat': '对话',
      'header.title': '团队讨论',
      'header.summary': '{members} 位成员 · {running} 个运行中 · {tasks} 个任务',
      'header.assign': '派任务',
      'header.spawn': '新建成员',
      'header.asideCollapse': '收起侧栏',
      'header.asideExpand': '展开侧栏',
      'header.sequential': '顺序回复',
      'header.sequentialTitle': '开启后：成员依次回复，下一个成员能看到上一个成员的回复；关闭则同时回复',
      'header.discussion': '讨论模式',
      'header.discussionTitle': '开启后：按成员顺序一轮接一轮持续讨论（一轮结束后从第一位成员重新开始）；可设置轮次或不限轮次；关闭后当前成员说完即停止后续讨论',
      'discussion.rounds': '轮次',
      'discussion.unlimited': '不限',
      'discussion.roundUnit': '轮',
      'members.dragHint': '拖动调整顺序（从上到下依次发言）',
      'mention.section': '团队成员',
      'mention.muted': '已禁言（@ 不会触发回复）',
      'mode.label': '团队讨论模式',
      'mode.title': '团队讨论模式未开启',
      'mode.body': '当前会话按内置 Agent Teams 原版工作：AI 之间的私信、成员通知与 lead 回复保持原样。开启后由本页接管：群聊共享上下文、顺序/讨论、@ 成员（仅本会话成员）、成员禁言、任务与成员管理。可随时关闭；关闭后恢复原版 AI 私信/通知，进行中的群聊回合会停止。',
      'mode.members': '当前会话已有 {members} 名成员（内置 Agent Teams 创建）；开启后这些成员会转入团队讨论模式。',
      'mode.enable': '开启团队讨论模式',
      'mode.enableTitle': '开启团队讨论模式（AI 私信/成员通知改由团队时间线接管）',
      'mode.disableTitle': '关闭团队讨论模式（恢复原版 AI 私信/成员通知；进行中的群聊回合会停止）',
      'mode.sendBlocked': '团队讨论模式未开启：请先在「团队」页开启团队讨论模式（这条消息没有发送）。',
      'send.bridgeMissing': '发送通道未就绪：团队页输入可能直接发给 lead（发送桥安装失败）。请刷新页面或检查插件/DSH 版本。',
      'state.on': '开',
      'state.off': '关',
      hint: '本页是团队群聊：你发的消息会发给所有成员，成员共享同一份群聊上下文，不经过 lead。输入 @ 会列出本会话成员；@成员名 内容 只让该成员回复；@all 让全体回复。开启「顺序回复」后成员依次回复，下一位能看到上一位的回复。lead 是本会话主助手，请在「对话」标签找它；还没有成员时消息直接交给 lead。注意：直接点成员「会话」进去打字只发给该成员本人，不会广播或触发团队轮次；团队讨论请在本页发送（或在「对话」里 @all）；这种成员单聊的提问与回复仍会记入时间线和共享上下文。',
      'hint.memberSession': '当前是从成员会话打开父团队页：在本页输入会发送到团队群聊（不会发给该成员个人）；要和该成员单聊请切到「对话」，在「对话」里的输入只发给该成员。',
      loading: '正在加载团队…',
      'needMember': '还没有成员，先创建一个成员再派任务。',
      'empty.title': '还没有团队成员',
      'empty.body': '创建一个成员开始多 Agent 协作：每个成员可以单独选模型、接收独立任务，讨论过程会显示在这里。',
      'empty.spawn': '新建第一个成员',
      'empty.timeline': '还没有讨论消息。用下方输入框 @成员名 发言，或点击「派任务」。',
      'team.failure': '团队持久记录异常：{message}',
      'members.title': '成员',
      'members.lead': 'lead（主助手）',
      'members.inherit': '继承 lead 模型',
      'members.say': '发消息',
      'members.model': '改模型',
      'members.role': '改职责',
      'members.settings': '改设置',
      'members.mute': '禁言',
      'members.unmute': '解除禁言',
      'members.muted': '已禁言',
      'members.interrupt': '中断',
      'members.open': '会话',
      'members.running': '运行中',
      'members.idle': '空闲',
      'members.provisioning': '创建中',
      'members.failed': '失败',
      'tasks.title': '任务板',
      'tasks.empty': '暂无任务',
      'tasks.unowned': '未指派',
      'tasks.deps': '依赖',
      'tasks.scopes': '写入范围',
      'tasks.complete': '完成',
      'tasks.reopen': '重开',
      'tasks.delete': '删除',
      'tasks.deleteConfirm': '确认删除',
      'tasks.expand': '详情',
      'tasks.collapse': '收起',
      'tasks.blocked': '被前置依赖阻塞',
      'status.pending': '待处理',
      'status.in_progress': '进行中',
      'status.completed': '已完成',
      'status.deleted': '已删除',
      'panel.assign': '派任务',
      'panel.spawn': '新建成员',
      'panel.say': '给 {name} 发消息',
      'panel.model': '修改成员模型 — {name}',
      'panel.role': '修改职责描述 — {name}',
      'panel.settings': '修改成员设置 — {name}',
      'panel.close': '关闭',
      'form.owner': '负责人',
      'form.ownerNone': '暂不指派',
      'form.subject': '任务标题',
      'form.subjectPlaceholder': '例如：调研竞品定价',
      'form.description': '任务说明',
      'form.descriptionPlaceholder': '要做什么、交付什么、验收标准',
      'form.name': '成员名',
      'form.nameHint': '默认使用模型名，可改成任意名称（最多 64 个字符）',
      'form.nameAuto': '默认：{name}',
      'form.role': '职责描述（选填）',
      'form.roleLabel': '职责描述',
      'form.rolePlaceholder': '可选；留空则使用“团队成员：<成员名>”',
      'form.roleEditNote': '以当前职责为底稿修改：保存后成员提示词使用修改后的完整职责（下一回合生效），原职责保留在记录中，可点「恢复为原职责」填回；1–200 字，单行。',
      'form.restoreOriginal': '恢复为原职责',
      'form.identityNote': '成员名、上下文为开局时确定，创建后不可修改。',
      'form.contextForkMember': '继承创建时对话（fork）',
      'form.save': '保存',
      'msg.noChange': '没有修改',
      'form.roleTooLong': '职责描述最多 200 个字符',
      'form.roleSingleLine': '职责描述不能包含换行或控制字符',
      'form.prompt': '初始任务（选填）',
      'form.promptPlaceholder': '可选；留空则成员创建后仅待命（不调用模型）；填写则立即按此任务开始',
      'form.context': '上下文',
      'form.contextFresh': '全新上下文',
      'form.contextFork': '继承当前对话（fork）',
      'form.model': '模型',
      'form.provider': '提供方',
      'form.modelId': '模型',
      'form.effort': '推理强度',
      'form.effortDefault': '默认',
      'form.modelLoading': '正在读取模型目录…',
      'form.modelError': '模型目录读取失败：{message}',
      'form.modelFallback': '模型目录不可用；成员将继承 lead 模型。',
      'form.modelInherit': '继承 lead 模型',
      'form.modelInheritLead': '使用 lead 当前模型（{model}）',
      'form.modelNote': '模型为选填项：不选则继承 lead 模型；选择后成员首回合即用所选模型，不改变全局默认模型。',
      'form.modelChangeNote': '只影响该成员：修改后从该成员下一次请求/回合生效并持续保持（成员空闲或进程重建后会自动重新应用）；不改变 lead 或全局默认模型。',
      'form.defaultRole': '团队成员：{name}',
      'form.standbyPrompt': '待命：只回复“已就绪”，等待 lead 在团队中分配任务，不要执行其他操作。',
      'form.defaultName': '成员',
      'form.optionalNote': '成员名默认为模型名，支持任意字符；其余项均可留空。初始任务留空时，成员创建后静默待命（不调用模型、不会回复“已就绪”），首次在群聊中被触发时才调用模型；团队群聊提示词仍会写入成员的 system prompt。',
      'form.submit': '提交',
      'form.cancel': '取消',
      'form.busy': '提交中…',
      'form.nameInvalid': '成员名需为 1–64 个字符，不能含换行或控制字符，且不能是 lead、all、everyone。',
      'form.nameTaken': '成员 "{name}" 已存在。',
      'form.needRole': '请填写职责描述。',
      'form.needPrompt': '请填写初始任务。',
      'form.needSubject': '请填写任务标题。',
      'form.needText': '请填写消息内容。',
      'form.sayPlaceholder': '输入要发给该成员的内容',
      'msg.done': '操作完成',
      'record.user': '用户',
      'record.team': '团队',
      'record.to': '→',
      'entry.closing': '完成回复',
      'entry.task': '任务',
      'entry.joined': '{name} 加入了群聊',
      'entry.truncatedHint': '这条是旧版本截断的历史回复；完整内容在该成员的会话里。',
      'entry.openMember': '打开成员会话查看完整回复',
      'hero.label': '团队',
      'hero.starting': '正在开启团队…',
      'hero.title': '在当前新会话中开启团队讨论模式并打开「团队」视图（不创建新会话、不给 lead 发开场消息、不调用 lead 模型）',
      'hero.error': '无法进入团队：{message}',
      'hero.noWorkspace': '没有可用的工作区，请先选择或新建一个工作区。',
      'panel.label': '团队会话',
      'panel.title': '团队会话',
      'panel.subtitle': '所有已开启团队讨论模式的会话（包括侧边栏暂未显示的空白团队会话）。点击进入「团队」视图。',
      'panel.refresh': '刷新',
      'panel.loading': '正在查找团队会话…',
      'panel.emptyTitle': '还没有团队会话',
      'panel.emptyBody': '在空白新会话页点「团队」开始，或在任意会话的「团队」页开启团队讨论模式。',
      'panel.untitled': '未命名团队会话',
      'panel.notStarted': '尚未发言',
      'panel.members': '{count} 位成员',
      'panel.modeOn': '团队讨论模式：开',
      'panel.time.now': '刚刚',
      'panel.time.minutes': '{count} 分钟前',
      'panel.time.hours': '{count} 小时前',
      'panel.time.days': '{count} 天前',
      'panel.archived': '该会话已归档，不在团队会话中。',
      'panel.archiveBlank': '归档空白会话',
      'panel.archiveBlankCount': '归档空白会话（{count}）',
      'panel.archiveBlankTitle': '归档所有尚未发言的空白团队会话（归档后不在团队会话/侧边栏显示，可在“已归档”中恢复；其中正在运行的成员/任务会被停止）',
      'panel.archiving': '正在归档…',
      'panel.archiveDone': '已归档 {count} 条团队会话（可在“已归档”中恢复）',
      'panel.archiveFailed': '有 {count} 条归档失败：{message}',
      'panel.archiveBlankConfirm': '确认归档这 {count} 条空白团队会话？归档后不在团队会话/侧边栏显示，可在“已归档”中恢复；其中正在运行的成员/任务会被停止。',
      'panel.archiveSelectedConfirm': '确认归档选中的 {count} 条团队会话？归档后不在团队会话/侧边栏显示，可在“已归档”中恢复；其中正在运行的成员/任务会被停止。',
      'panel.confirmArchive': '确认归档',
      'panel.cancel': '取消',
      'panel.multiSelect': '多选',
      'panel.multiSelectDone': '完成',
      'panel.selectAll': '全选',
      'panel.clearSelection': '取消全选',
      'panel.selectedCount': '已选 {count}',
      'panel.archiveSelected': '归档所选',
      'panel.archiveSelectedCount': '归档所选（{count}）',
      'panel.archiveOne': '归档',
      'panel.archiveOneTitle': '归档该会话（归档后不在团队会话/侧边栏显示，可在“已归档”中恢复；正在运行的成员/任务会被停止）',
      'panel.tab.active': '当前团队会话',
      'panel.tab.archived': '已归档空白',
      'panel.archivedSubtitle': '已归档且尚未发言的空白团队会话（DSH 的“已归档”界面不显示空白会话，可在这里恢复）。',
      'panel.archivedEmptyTitle': '没有已归档的空白团队会话',
      'panel.archivedEmptyBody': '被归档的空白团队会话会出现在这里，可以在这里恢复。',
      'panel.restoreOne': '恢复',
      'panel.restoreOneTitle': '恢复该会话（取消归档，回到当前团队会话）',
      'panel.restoreAll': '恢复全部',
      'panel.restoreAllCount': '恢复全部（{count}）',
      'panel.restoring': '正在恢复…',
      'panel.restoreDone': '已恢复 {count} 条空白团队会话',
      'panel.restoreFailed': '有 {count} 条恢复失败：{message}',
    };

    const en = {
      'view.label': 'Team',
      'view.chat': 'Chat',
      'header.title': 'Team discussion',
      'header.summary': '{members} members · {running} running · {tasks} tasks',
      'header.assign': 'Assign task',
      'header.spawn': 'New member',
      'header.asideCollapse': 'Hide panel',
      'header.asideExpand': 'Show panel',
      'header.sequential': 'Sequential',
      'header.sequentialTitle': 'On: members reply one by one, and the next member sees the previous reply. Off: all reply at once.',
      'header.discussion': 'Discussion',
      'header.discussionTitle': 'On: members keep discussing round after round in their list order (after the last member, it restarts from the first); set a round limit or unlimited; turning it off stops the chain after the current member.',
      'discussion.rounds': 'Rounds',
      'discussion.unlimited': 'Unlimited',
      'discussion.roundUnit': 'rounds',
      'members.dragHint': 'Drag to reorder (speaks top to bottom)',
      'mention.section': 'Team members',
      'mention.muted': 'Muted (@ will not trigger a reply)',
      'mode.label': 'Team discussion mode',
      'mode.title': 'Team discussion mode is off',
      'mode.body': 'This session currently runs stock Agent Teams: AI-to-AI private messages, member notices and lead replies work as usual. Turn it on to let this page take over: group chat with shared context, sequential/discussion rounds, @ mentions (current members only), mute, tasks and member management. You can turn it off anytime; private messages/notices return to stock and any running group round stops.',
      'mode.members': 'This session already has {members} member(s) created via built-in Agent Teams; enabling moves them into team discussion mode.',
      'mode.enable': 'Enable team discussion mode',
      'mode.enableTitle': 'Turn on team discussion mode (AI private messages/notices are then handled by the team timeline)',
      'mode.disableTitle': 'Turn off team discussion mode (restores stock AI private messages/notices; a running group round stops)',
      'mode.sendBlocked': 'Team discussion mode is off: enable it on the Team tab first (this message was not sent).',
      'send.bridgeMissing': 'Send bridge is unavailable: team-page input may go directly to the lead (bridge install failed). Refresh the page or check the plugin/DSH version.',
      'state.on': 'on',
      'state.off': 'off',
      hint: 'This tab is the team group chat: your messages go to all members, who share one conversation context; the lead is not involved. Type @ to pick from this conversation\'s members; @name message triggers only that member; @all triggers everyone. With Sequential on, members reply one after another and each sees the previous reply. The lead is this session\'s main assistant — talk to it from the Chat tab. With no members yet, messages go to the lead. Note: typing inside a member\'s own session (opened via "Session") goes only to that member — it does not broadcast or trigger a team round. For team discussion send from this tab (or @all in Chat); such direct member-session prompts and replies are still recorded in the timeline and shared context.',
      'hint.memberSession': 'You are viewing the parent team from a member session: input on this tab goes to the team group chat (not to that member personally). To chat with the member alone, switch to "Chat" — input there goes only to that member.',
      loading: 'Loading team…',
      'needMember': 'Create a member first, then assign a task.',
      'empty.title': 'No teammates yet',
      'empty.body': 'Create a member to start multi-agent work: each member can use its own model, receive its own tasks, and the discussion appears here.',
      'empty.spawn': 'Create the first member',
      'empty.timeline': 'No messages yet. Use @name in the composer or click "Assign task".',
      'team.failure': 'Team records are invalid: {message}',
      'members.title': 'Members',
      'members.lead': 'lead (main assistant)',
      'members.inherit': 'inherits lead model',
      'members.say': 'Message',
      'members.model': 'Model',
      'members.role': 'Role',
      'members.settings': 'Settings',
      'members.mute': 'Mute',
      'members.unmute': 'Unmute',
      'members.muted': 'muted',
      'members.interrupt': 'Interrupt',
      'members.open': 'Session',
      'members.running': 'running',
      'members.idle': 'idle',
      'members.provisioning': 'starting',
      'members.failed': 'failed',
      'tasks.title': 'Task board',
      'tasks.empty': 'No tasks',
      'tasks.unowned': 'Unassigned',
      'tasks.deps': 'Blocked by',
      'tasks.scopes': 'Write scopes',
      'tasks.complete': 'Done',
      'tasks.reopen': 'Reopen',
      'tasks.delete': 'Delete',
      'tasks.deleteConfirm': 'Confirm delete',
      'tasks.expand': 'Details',
      'tasks.collapse': 'Hide',
      'tasks.blocked': 'blocked by dependencies',
      'status.pending': 'pending',
      'status.in_progress': 'in progress',
      'status.completed': 'done',
      'status.deleted': 'deleted',
      'panel.assign': 'Assign a task',
      'panel.spawn': 'New member',
      'panel.say': 'Message {name}',
      'panel.model': 'Change member model — {name}',
      'panel.role': 'Change responsibility — {name}',
      'panel.settings': 'Member settings — {name}',
      'panel.close': 'Close',
      'form.owner': 'Assignee',
      'form.ownerNone': 'Leave unassigned',
      'form.subject': 'Title',
      'form.subjectPlaceholder': 'e.g. Research competitor pricing',
      'form.description': 'Description',
      'form.descriptionPlaceholder': 'What to do, deliverable, acceptance criteria',
      'form.name': 'Name',
      'form.nameHint': 'Defaults to the model name; any characters up to 64',
      'form.nameAuto': 'Default: {name}',
      'form.role': 'Responsibility (optional)',
      'form.roleLabel': 'Responsibility',
      'form.rolePlaceholder': 'Optional; defaults to "Team member: <name>"',
      'form.roleEditNote': 'Edit from the current responsibility: the edited full text is used in the member\'s team prompt (effective next turn); the original responsibility stays on record and can be restored with "Reset to original". 1–200 characters, single line.',
      'form.restoreOriginal': 'Reset to original',
      'form.identityNote': 'Name and context are fixed at creation and cannot be changed.',
      'form.contextForkMember': 'Forked at creation (fork)',
      'form.save': 'Save',
      'msg.noChange': 'No changes',
      'form.roleTooLong': 'Responsibility must be at most 200 characters.',
      'form.roleSingleLine': 'Responsibility cannot contain line breaks or control characters.',
      'form.prompt': 'Initial task (optional)',
      'form.promptPlaceholder': 'Optional; left blank, the member is created on standby without calling the model; filled, it starts on this task immediately',
      'form.context': 'Context',
      'form.contextFresh': 'Fresh context',
      'form.contextFork': 'Fork current conversation',
      'form.model': 'Model',
      'form.provider': 'Provider',
      'form.modelId': 'Model',
      'form.effort': 'Reasoning effort',
      'form.effortDefault': 'default',
      'form.modelLoading': 'Loading model catalog…',
      'form.modelError': 'Failed to load model catalog: {message}',
      'form.modelFallback': 'Model catalog unavailable; the member will inherit the lead model.',
      'form.modelInherit': 'Inherit lead model',
      'form.modelInheritLead': 'Use the lead\'s current model ({model})',
      'form.modelNote': 'The model is optional: left unset, the member inherits the lead model; a chosen model applies from the member\'s first turn and does not change the global default.',
      'form.modelChangeNote': 'Affects this member only: takes effect from its next request/turn and persists (it is reapplied automatically when the member is offline or its agent is recreated); does not change the lead or the global default model.',
      'form.defaultRole': 'Team member: {name}',
      'form.standbyPrompt': 'Stand by: reply only "Ready" and wait for the lead to assign tasks. Do nothing else.',
      'form.defaultName': 'Member',
      'form.optionalNote': 'The name defaults to the model name and accepts any characters; every other field is optional. With no initial task, the member is created silently on standby (no model call, no "ready" reply) and only calls the model when first triggered in the group chat; the team-group prompt is still added to its system prompt.',
      'form.submit': 'Submit',
      'form.cancel': 'Cancel',
      'form.busy': 'Submitting…',
      'form.nameInvalid': 'Use 1-64 characters without line breaks or control characters; lead, all and everyone are reserved.',
      'form.nameTaken': 'Member "{name}" already exists.',
      'form.needRole': 'Enter a responsibility.',
      'form.needPrompt': 'Enter an initial task.',
      'form.needSubject': 'Enter a task title.',
      'form.needText': 'Enter a message.',
      'form.sayPlaceholder': 'Message to send',
      'msg.done': 'Done',
      'record.user': 'User',
      'record.team': 'Team',
      'record.to': '→',
      'entry.closing': 'final reply',
      'entry.task': 'task',
      'entry.joined': '{name} joined the group',
      'entry.truncatedHint': 'This is a truncated reply from an older version; the full text is in the member session.',
      'entry.openMember': 'Open member session for full reply',
      'hero.label': 'Team',
      'hero.starting': 'Starting team…',
      'hero.title': 'Turn on team discussion mode in this new session and open the Team view (no new session, no opening message to lead, no lead model call)',
      'hero.error': 'Could not open the team: {message}',
      'hero.noWorkspace': 'No workspace is available. Choose or create a workspace first.',
      'panel.label': 'Team sessions',
      'panel.title': 'Team sessions',
      'panel.subtitle': 'Every session with team discussion mode on, including blank team sessions hidden from the sidebar. Open one to jump to its Team view.',
      'panel.refresh': 'Refresh',
      'panel.loading': 'Looking for team sessions…',
      'panel.emptyTitle': 'No team sessions yet',
      'panel.emptyBody': 'Click Team on a blank new session, or turn on team discussion mode on any session’s Team tab.',
      'panel.untitled': 'Untitled team session',
      'panel.notStarted': 'No messages yet',
      'panel.members': '{count} member(s)',
      'panel.modeOn': 'Team discussion mode: on',
      'panel.time.now': 'just now',
      'panel.time.minutes': '{count} min ago',
      'panel.time.hours': '{count} h ago',
      'panel.time.days': '{count} d ago',
      'panel.archived': 'This session is archived and is not listed in Team sessions.',
      'panel.archiveBlank': 'Archive blank sessions',
      'panel.archiveBlankCount': 'Archive blank ({count})',
      'panel.archiveBlankTitle': 'Archive all blank team sessions with no messages yet (hidden from Team sessions and the sidebar; restore from Archived; running members/tasks are stopped)',
      'panel.archiving': 'Archiving…',
      'panel.archiveDone': 'Archived {count} team session(s) (restore from Archived)',
      'panel.archiveFailed': '{count} session(s) failed to archive: {message}',
      'panel.archiveBlankConfirm': 'Archive these {count} blank team session(s)? They will leave Team sessions and the sidebar until restored from Archived; running members/tasks are stopped.',
      'panel.archiveSelectedConfirm': 'Archive the selected {count} team session(s)? They will leave Team sessions and the sidebar until restored from Archived; running members/tasks are stopped.',
      'panel.confirmArchive': 'Archive',
      'panel.cancel': 'Cancel',
      'panel.multiSelect': 'Select',
      'panel.multiSelectDone': 'Done',
      'panel.selectAll': 'Select all',
      'panel.clearSelection': 'Clear',
      'panel.selectedCount': '{count} selected',
      'panel.archiveSelected': 'Archive selected',
      'panel.archiveSelectedCount': 'Archive selected ({count})',
      'panel.archiveOne': 'Archive',
      'panel.archiveOneTitle': 'Archive this session (hidden from Team sessions and the sidebar until restored from Archived; running members/tasks are stopped)',
      'panel.tab.active': 'Active team sessions',
      'panel.tab.archived': 'Archived blank',
      'panel.archivedSubtitle': 'Archived team sessions with no messages yet (DSH Archived does not show blank sessions; restore them here).',
      'panel.archivedEmptyTitle': 'No archived blank team sessions',
      'panel.archivedEmptyBody': 'Archived blank team sessions appear here and can be restored here.',
      'panel.restoreOne': 'Restore',
      'panel.restoreOneTitle': 'Restore this session (unarchive; returns to Active team sessions)',
      'panel.restoreAll': 'Restore all',
      'panel.restoreAllCount': 'Restore all ({count})',
      'panel.restoring': 'Restoring…',
      'panel.restoreDone': 'Restored {count} blank team session(s)',
      'panel.restoreFailed': '{count} session(s) failed to restore: {message}',
    };

    const CSS = `
.td-root{height:100%;min-height:0;overflow:hidden;display:flex;flex-direction:column;color:var(--dsw-alias-label-primary);font-size:13px;line-height:1.5}
.td-inner{height:100%;min-height:0;width:100%;max-width:1260px;margin:0 auto;padding:10px 20px 14px;box-sizing:border-box;display:flex;flex-direction:column;gap:10px}
.td-header{display:flex;align-items:center;gap:10px;flex-wrap:wrap;flex:none}
.td-title{margin:0;font-size:15px;font-weight:600}
.td-sub{color:var(--dsw-alias-label-secondary);font-size:12px}
.td-spacer{flex:1 1 auto}
.td-actions{display:flex;gap:8px;align-items:center;flex-wrap:wrap}
.td-btn{appearance:none;border:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);border-radius:8px;padding:5px 10px;font-size:12px;line-height:1.4;cursor:pointer;font-family:inherit;white-space:nowrap}
.td-btn:hover:not(:disabled){background:var(--dsw-alias-bg-layer-2)}
.td-btn:disabled{opacity:.5;cursor:default}
.td-btn:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:1px}
.td-btn-danger{color:var(--dsw-alias-state-error-primary,#e5484d);border-color:color-mix(in srgb,var(--dsw-alias-state-error-primary,#e5484d) 45%,transparent)}
.td-btn-primary{border-color:color-mix(in srgb,var(--dsw-alias-brand-primary) 45%,transparent);background:color-mix(in srgb,var(--dsw-alias-brand-primary) 14%,var(--dsw-alias-bg-layer-1))}
.td-btn-primary:hover:not(:disabled){background:color-mix(in srgb,var(--dsw-alias-brand-primary) 22%,var(--dsw-alias-bg-layer-1))}
.td-btn-sm{padding:3px 8px;font-size:11.5px;border-radius:7px}
.td-hint{color:var(--dsw-alias-label-secondary);font-size:11.5px;flex:none}
.td-banner{flex:none;border-radius:9px;padding:7px 10px;font-size:12px;display:flex;gap:8px;align-items:flex-start;border:1px solid transparent}
.td-banner-ok{border-color:color-mix(in srgb,var(--dsw-alias-state-success-primary) 40%,transparent);background:color-mix(in srgb,var(--dsw-alias-state-success-primary) 10%,transparent)}
.td-banner-error{border-color:color-mix(in srgb,var(--dsw-alias-state-error-primary) 45%,transparent);background:color-mix(in srgb,var(--dsw-alias-state-error-primary) 10%,transparent)}
.td-banner-info{border-color:color-mix(in srgb,var(--dsw-alias-brand-primary) 35%,transparent);background:color-mix(in srgb,var(--dsw-alias-brand-primary) 8%,transparent)}
.td-banner-text{flex:1 1 auto;white-space:pre-wrap;overflow-wrap:anywhere}
.td-x{border:0;background:transparent;color:var(--dsw-alias-label-secondary);cursor:pointer;font-size:15px;line-height:1;padding:0 2px;flex:none}
.td-content{flex:1 1 auto;min-height:0;display:grid;grid-template-columns:minmax(0,1fr) 330px;gap:14px}
.td-content-wide{grid-template-columns:minmax(0,1fr)}
.td-main{min-width:0;min-height:0;display:flex;flex-direction:column;gap:10px}
.td-main-empty{flex:1 1 auto}
.td-timeline{flex:1 1 auto;min-height:0;overflow-y:auto;display:flex;flex-direction:column;gap:10px;padding:2px 2px 8px;overscroll-behavior:contain}
.td-aside{min-height:0;overflow-y:auto;display:flex;flex-direction:column;gap:10px;padding:0 2px 8px;overscroll-behavior:contain}
.td-card{border:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-1);border-radius:12px;padding:10px 12px}
.td-panel{border:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-1);border-radius:12px;padding:12px 14px;display:flex;flex-direction:column;gap:9px;flex:none}
.td-panel-head{display:flex;align-items:center;gap:8px}
.td-panel-title{font-size:13px;font-weight:600;margin:0;flex:1 1 auto}
.td-form-grid{display:grid;grid-template-columns:1fr 1fr;gap:8px 10px}
.td-form-grid-3{display:grid;grid-template-columns:1fr 1fr 1fr;gap:8px 10px}
.td-form-hint{display:block;font-size:11px;color:var(--dsw-alias-label-secondary);margin-top:2px;line-height:1.4}
.td-field{display:flex;flex-direction:column;gap:4px;min-width:0}
.td-field-full{grid-column:1/-1}
.td-label{font-size:11.5px;color:var(--dsw-alias-label-secondary)}
.td-input,.td-select,.td-textarea{width:100%;box-sizing:border-box;border:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary);border-radius:8px;padding:6px 8px;font-size:13px;font-family:inherit;line-height:1.45}
.td-textarea{resize:vertical;min-height:64px}
.td-input:focus,.td-select:focus,.td-textarea:focus{outline:2px solid color-mix(in srgb,var(--dsw-alias-brand-primary) 60%,transparent);outline-offset:-1px}
.td-form-foot{display:flex;align-items:center;gap:8px;justify-content:flex-end;flex-wrap:wrap}
.td-form-error{color:var(--dsw-alias-state-error-primary);font-size:12px;flex:1 1 auto;white-space:pre-wrap;overflow-wrap:anywhere}
.td-form-note{color:var(--dsw-alias-label-secondary);font-size:11.5px}
.td-section-title{display:flex;align-items:center;gap:6px;font-size:12px;font-weight:600;color:var(--dsw-alias-label-primary);margin:0 0 6px;flex:none}
.td-section-count{color:var(--dsw-alias-label-secondary);font-weight:400}
.td-members{display:flex;flex-direction:column;gap:6px}
.td-member{display:flex;align-items:center;gap:8px;padding:7px 8px;border:1px solid var(--dsw-alias-border-l1);border-radius:10px;background:var(--dsw-alias-bg-layer-1)}
.td-member-main{flex:1 1 auto;min-width:0;display:flex;flex-direction:column;gap:2px}
.td-member-name{display:flex;align-items:center;gap:6px;font-size:12.5px;font-weight:600;min-width:0}
.td-member-name-text{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.td-member-sub{color:var(--dsw-alias-label-secondary);font-size:11px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.td-member-role{color:var(--dsw-alias-label-secondary);font-size:11px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;opacity:.9}
.td-role-row{display:flex;gap:6px;align-items:center;width:100%}
.td-role-row .td-input{flex:1 1 auto;min-width:0}
.td-member-actions{display:flex;gap:4px;flex-wrap:wrap;justify-content:flex-end;max-width:190px}
.td-member-muted{opacity:.68}
.td-member[draggable="true"]{cursor:grab}
.td-member-dragging{opacity:.55}
.td-drag-handle{cursor:grab;color:var(--dsw-alias-label-tertiary);font-size:11px;line-height:1;user-select:none;flex:none}
.td-rounds{display:inline-flex;align-items:center;gap:4px;font-size:12px;color:var(--dsw-alias-label-secondary)}
.td-rounds select{appearance:auto;border:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);border-radius:7px;padding:3px 6px;font-size:12px}
.td-cmd-error{color:var(--dsw-alias-label-error,#e5484d);font-size:12px;line-height:1.5;padding:2px 0;white-space:pre-wrap}
.td-dot{width:8px;height:8px;border-radius:50%;flex:none;display:inline-block;background:var(--dsw-alias-state-idle-primary)}
.td-dot-running{background:var(--dsw-alias-state-success-primary)}
.td-dot-warn{background:var(--dsw-alias-state-warn-primary)}
.td-dot-error{background:var(--dsw-alias-state-error-primary)}
.td-dot-brand{background:var(--dsw-alias-brand-primary)}
.td-tasks{display:flex;flex-direction:column;gap:6px}
.td-task{display:flex;flex-direction:column;gap:5px;padding:8px 9px;border:1px solid var(--dsw-alias-border-l1);border-radius:10px;background:var(--dsw-alias-bg-layer-1)}
.td-task-head{display:flex;align-items:flex-start;gap:6px;min-width:0}
.td-task-head .td-dot{margin-top:5px}
.td-task-id{font-size:11px;color:var(--dsw-alias-label-secondary);font-variant-numeric:tabular-nums;flex:none;margin-top:1px}
.td-task-subject{font-size:12.5px;font-weight:600;min-width:0;overflow-wrap:anywhere}
.td-task-meta{display:flex;align-items:center;gap:6px;flex-wrap:wrap;font-size:11px;color:var(--dsw-alias-label-secondary)}
.td-task-meta select{max-width:140px;padding:2px 5px;font-size:11px;border-radius:6px;border:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary)}
.td-task-desc{font-size:11.5px;color:var(--dsw-alias-label-secondary);white-space:pre-wrap;overflow-wrap:anywhere;border-top:1px dashed var(--dsw-alias-border-l1);padding-top:5px;margin-top:1px}
.td-chips{display:inline-flex;gap:4px;flex-wrap:wrap}
.td-chip-task{border-color:color-mix(in srgb,var(--dsw-alias-brand-primary) 45%,transparent);background:color-mix(in srgb,var(--dsw-alias-brand-primary) 8%,transparent);color:var(--dsw-alias-brand-primary)}
.td-chip{font-size:10.5px;padding:1px 6px;border-radius:999px;border:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-secondary);white-space:nowrap}
.td-entry{display:flex;gap:8px;align-items:flex-start;max-width:100%}
.td-entry-user{align-self:flex-end;flex-direction:row-reverse;max-width:86%}
.td-avatar{width:26px;height:26px;border-radius:50%;flex:none;display:flex;align-items:center;justify-content:center;font-size:10.5px;font-weight:700;background:color-mix(in srgb,var(--td-tone,var(--dsw-alias-brand-primary)) 18%,transparent);border:1px solid color-mix(in srgb,var(--td-tone,var(--dsw-alias-brand-primary)) 42%,transparent);color:var(--dsw-alias-label-primary);overflow:hidden}
.td-tone-0{--td-tone:var(--dsw-alias-brand-primary)}
.td-tone-1{--td-tone:var(--dsw-alias-state-success-primary)}
.td-tone-2{--td-tone:var(--dsw-alias-state-warn-primary)}
.td-tone-3{--td-tone:var(--dsw-alias-state-idle-primary)}
.td-bubble{min-width:0;border:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-1);border-radius:10px;padding:7px 10px;display:flex;flex-direction:column;gap:3px}
.td-entry-user .td-bubble{border-color:color-mix(in srgb,var(--dsw-alias-brand-primary) 40%,transparent);background:color-mix(in srgb,var(--dsw-alias-brand-primary) 8%,var(--dsw-alias-bg-layer-1))}
.td-bubble-meta{display:flex;align-items:center;gap:5px;flex-wrap:wrap;font-size:11px;color:var(--dsw-alias-label-secondary)}
.td-who{font-weight:600;color:var(--dsw-alias-label-primary)}
.td-who-lead{color:var(--dsw-alias-brand-primary)}
.td-arrow{color:var(--dsw-alias-label-secondary)}
.td-time{color:var(--dsw-alias-label-secondary);font-variant-numeric:tabular-nums;font-size:10.5px}
.td-text{font-size:13px;white-space:pre-wrap;overflow-wrap:anywhere;color:var(--dsw-alias-label-primary)}
.td-entry-more{display:flex;align-items:center;gap:6px;flex-wrap:wrap;margin-top:6px;font-size:11px;line-height:1.5;color:var(--dsw-alias-label-secondary)}
.td-link-btn{appearance:none;border:none;background:transparent;padding:0;margin:0;color:var(--dsw-alias-brand-primary);font:inherit;line-height:inherit;cursor:pointer;text-decoration:underline}
.td-link-btn:hover{color:var(--dsw-alias-label-primary)}
.td-sys{align-self:center;font-size:11.5px;color:var(--dsw-alias-label-secondary);border:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-1);border-radius:999px;padding:2px 10px;max-width:92%;text-align:center;overflow-wrap:anywhere}
.td-empty{flex:1 1 auto;min-height:0;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:8px;text-align:center;color:var(--dsw-alias-label-secondary);padding:24px}
.td-empty-title{font-size:14px;font-weight:600;color:var(--dsw-alias-label-primary);margin:0}
.td-empty-text{font-size:12px;max-width:440px;margin:0;line-height:1.6}
.td-loading{padding:24px;text-align:center;color:var(--dsw-alias-label-secondary);font-size:12px}
.td-hero-wrap{display:inline-flex;align-items:center;gap:4px;min-width:0}
/* hero「团队」与「标准模式」同一 chip 风格：无边框/透明底/28px 高/13px 500 字重，hover 用 DSH 的 interactive-bg-hover */
.td-hero-btn{display:inline-flex;align-items:center;gap:4px;min-width:0;min-height:28px;padding:0 8px;border:none;background:transparent;color:var(--dsw-alias-label-primary);border-radius:var(--dsw-radius-sm);font-size:13px;font-weight:500;line-height:20px;cursor:pointer;font-family:inherit;white-space:nowrap}
.td-hero-btn:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover)}
.td-hero-btn:disabled{cursor:default;color:var(--dsw-alias-label-quaternary);opacity:1}
.td-hero-btn:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:1px}
.td-hero-icon{color:var(--dsw-alias-label-primary);flex:none;display:block}
.td-hero-btn:disabled .td-hero-icon{color:var(--dsw-alias-label-quaternary)}
.td-hero-label{overflow:hidden;text-overflow:ellipsis;min-width:0}
.td-hero-error{font-size:11px;color:var(--dsw-alias-state-error-primary);white-space:nowrap;max-width:220px;overflow:hidden;text-overflow:ellipsis}
/* DSH hero 的选项行默认把 conversation.hero.options 用 margin-left:auto 推到最右；本插件入口在时改为紧跟「标准模式」（带 :has 限定，不影响没有本入口的页面） */
[class*="_heroWorkspaceRow"]:has(.td-hero-wrap) > [class*="_heroOptions"]{margin-left:0}
/* 左侧栏「团队会话」主面板 */
.td-sessions-page{height:100%;min-height:0;overflow-y:auto;box-sizing:border-box;background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary);font-size:13px;line-height:1.5}
.td-sessions-inner{max-width:920px;margin:0 auto;padding:30px 32px 44px;box-sizing:border-box}
.td-sessions-head{display:flex;align-items:flex-start;gap:12px;margin-bottom:4px}
.td-sessions-head-main{flex:1 1 auto;min-width:0}
.td-sessions-title{margin:0;font-size:20px;font-weight:600;line-height:1.3;letter-spacing:.1px}
.td-sessions-sub{margin:6px 0 0;color:var(--dsw-alias-label-secondary);font-size:12.5px;line-height:1.6}
.td-sessions-tabs{display:inline-flex;align-items:center;gap:2px;margin-top:12px;padding:2px;border:1px solid var(--dsw-alias-border-l1);border-radius:9px;background:var(--dsw-alias-bg-layer-1);align-self:flex-start;max-width:100%;box-sizing:border-box}
.td-sessions-tab{appearance:none;border:none;background:transparent;color:var(--dsw-alias-label-secondary);border-radius:7px;padding:4px 10px;font-size:12px;font-weight:500;line-height:20px;cursor:pointer;font-family:inherit;white-space:nowrap}
.td-sessions-tab:hover:not(:disabled){color:var(--dsw-alias-label-primary)}
.td-sessions-tab:disabled{opacity:.5;cursor:default}
.td-sessions-tab:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:1px}
.td-sessions-tab-active,.td-sessions-tab-active:hover:not(:disabled){background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary)}
.td-sessions-actions{display:flex;align-items:center;gap:6px;flex:none;flex-wrap:wrap;justify-content:flex-end}
.td-sessions-selinfo{font-size:12px;color:var(--dsw-alias-label-secondary);white-space:nowrap}
.td-sessions-confirm{display:flex;align-items:center;gap:8px;margin-top:12px;border:1px solid color-mix(in srgb,var(--dsw-alias-brand-primary) 45%,transparent);background:color-mix(in srgb,var(--dsw-alias-brand-primary) 8%,var(--dsw-alias-bg-layer-1));border-radius:10px;padding:9px 10px}
.td-sessions-confirm-text{flex:1 1 auto;min-width:0;font-size:12.5px;line-height:1.6;color:var(--dsw-alias-label-primary);overflow-wrap:anywhere}
.td-sessions-status{margin-top:10px;color:var(--dsw-alias-state-success-primary);font-size:12px;line-height:1.5}
.td-sessions-list{display:flex;flex-direction:column;gap:8px;margin-top:18px}
.td-session-card{display:flex;align-items:center;gap:12px;width:100%;box-sizing:border-box;appearance:none;text-align:left;border:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);border-radius:12px;padding:12px 14px;font:inherit;cursor:pointer}
.td-session-card:hover{background:var(--dsw-alias-bg-layer-2);border-color:var(--dsw-alias-border-l2)}
.td-session-card:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:1px}
.td-session-card-selected{border-color:color-mix(in srgb,var(--dsw-alias-brand-primary) 50%,transparent);background:color-mix(in srgb,var(--dsw-alias-brand-primary) 8%,var(--dsw-alias-bg-layer-1))}
.td-session-card-selected:hover{background:color-mix(in srgb,var(--dsw-alias-brand-primary) 12%,var(--dsw-alias-bg-layer-1))}
.td-session-check{flex:none;width:15px;height:15px;margin:0 2px 0 0;accent-color:var(--dsw-alias-brand-primary);cursor:pointer}
.td-session-archive{flex:none;white-space:nowrap}
.td-session-restore{flex:none;white-space:nowrap}
.td-session-card-static{cursor:default}
.td-session-card-static:hover{background:var(--dsw-alias-bg-layer-1);border-color:var(--dsw-alias-border-l1)}
.td-session-icon{display:inline-flex;align-items:center;justify-content:center;width:32px;height:32px;border-radius:9px;background:color-mix(in srgb,var(--dsw-alias-brand-primary) 11%,transparent);color:var(--dsw-alias-brand-primary);flex:none}
.td-session-main{flex:1 1 auto;min-width:0;display:flex;flex-direction:column;gap:4px}
.td-session-name{display:flex;align-items:center;gap:8px;min-width:0;font-size:13.5px;font-weight:600;line-height:1.4}
.td-session-name-text{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-width:0}
.td-session-tag{flex:none;font-size:10.5px;font-weight:500;line-height:1.6;color:var(--dsw-alias-label-secondary);background:color-mix(in srgb,var(--dsw-alias-label-secondary) 12%,transparent);border-radius:999px;padding:0 7px}
.td-session-meta{display:flex;align-items:center;gap:6px;flex-wrap:wrap;color:var(--dsw-alias-label-secondary);font-size:11.5px;line-height:1.5}
.td-session-sep{color:var(--dsw-alias-label-tertiary,var(--dsw-alias-label-secondary))}
.td-session-arrow{color:var(--dsw-alias-label-caption);flex:none;display:block}
.td-sessions-state{margin-top:22px;padding:26px;border:1px dashed var(--dsw-alias-border-l2);border-radius:12px;text-align:center;color:var(--dsw-alias-label-secondary);font-size:12.5px}
.td-sessions-error{margin-top:12px;border:1px solid color-mix(in srgb,var(--dsw-alias-state-error-primary) 45%,transparent);background:color-mix(in srgb,var(--dsw-alias-state-error-primary) 9%,transparent);border-radius:9px;padding:8px 10px;color:var(--dsw-alias-state-error-primary);font-size:12px;white-space:pre-wrap;overflow-wrap:anywhere}
.td-sessions-empty{margin-top:22px;padding:34px 24px;border:1px dashed var(--dsw-alias-border-l2);border-radius:14px;text-align:center;color:var(--dsw-alias-label-secondary);display:flex;flex-direction:column;align-items:center;gap:6px}
.td-sessions-empty-title{margin:0;font-size:14px;font-weight:600;color:var(--dsw-alias-label-primary)}
.td-sessions-empty-text{margin:0;font-size:12px;line-height:1.6;max-width:460px}
@media (max-width:900px){
  .td-content{grid-template-columns:1fr;grid-template-rows:minmax(0,1fr) minmax(0,38%)}
  .td-inner{padding:8px 12px 10px}
  .td-form-grid-3{grid-template-columns:1fr}
}
`;

    function fmtTime(at) {
      if (typeof at !== 'number' || !Number.isFinite(at)) return '';
      const date = new Date(at);
      const now = new Date();
      const hh = String(date.getHours()).padStart(2, '0');
      const mm = String(date.getMinutes()).padStart(2, '0');
      if (date.toDateString() === now.toDateString()) return hh + ':' + mm;
      return (date.getMonth() + 1) + '/' + date.getDate() + ' ' + hh + ':' + mm;
    }

    function initials(name) {
      const value = String(name == null ? '' : name).trim();
      if (value.length === 0) return '?';
      if (/^[a-zA-Z]/.test(value)) {
        const parts = value.split(/[-_\s]+/).filter(Boolean);
        if (parts.length > 1) return parts.slice(0, 2).map((part) => part[0]).join('').toUpperCase();
        return value.slice(0, 2).toUpperCase();
      }
      return value.slice(0, 1);
    }

    function errorText(error) {
      return error && error.message ? error.message : String(error);
    }

    function toneClassFor(members, name) {
      if (name === 'lead') return 'td-tone-0';
      let index = 0;
      for (const member of members) {
        if (member.role !== 'teammate') continue;
        if (member.name === name) return 'td-tone-' + ((index % 3) + 1);
        index += 1;
      }
      return 'td-tone-0';
    }

    function StatusDot({ state }) {
      return h('span', { className: 'td-dot td-dot-' + state, 'aria-hidden': true });
    }

    function memberState(member, running) {
      if (member.phase === 'failed') return 'error';
      if (member.phase === 'provisioning') return 'warn';
      return running ? 'running' : 'idle';
    }

    function taskDotState(task) {
      if (task.status === 'completed') return 'running';
      if (task.status === 'in_progress') return 'brand';
      if (task.status === 'pending') return task.ready ? 'idle' : 'warn';
      return 'idle';
    }

    function Field({ labelText, full, children }) {
      return h('label', { className: 'td-field' + (full ? ' td-field-full' : '') },
        h('span', { className: 'td-label' }, labelText),
        children);
    }

    function PanelShell({ title, onClose, t, children }) {
      return h('div', { className: 'td-panel', role: 'region', 'aria-label': title },
        h('div', { className: 'td-panel-head' },
          h('h3', { className: 'td-panel-title' }, title),
          h('button', { type: 'button', className: 'td-x', 'aria-label': t('panel.close'), onClick: onClose }, '×')),
        children);
    }

    function SpawnForm({ env, t, leadSessionId, leadModel, existingNames, onClose, onSuccess }) {
      const [name, setName] = useState('');
      const [nameAuto, setNameAuto] = useState(true);
      const [role, setRole] = useState('');
      const [prompt, setPrompt] = useState('');
      const [context, setContext] = useState('fresh');
      const [catalog, setCatalog] = useState(null);
      const [catalogError, setCatalogError] = useState(null);
      // provider 为空 = 不单独指定模型（继承 lead 模型），这是默认且选填。
      const [provider, setProvider] = useState('');
      const [model, setModel] = useState('');
      const [effort, setEffort] = useState('');
      const [busy, setBusy] = useState(false);
      const [error, setError] = useState(null);

      useEffect(() => {
        let alive = true;
        env.loadCatalog()
          .then((value) => { if (alive) setCatalog(value); })
          .catch((err) => { if (alive) setCatalogError(errorText(err)); });
        return () => { alive = false; };
      }, []);

      const groups = useMemo(() => {
        if (!catalog || !Array.isArray(catalog.groups)) return [];
        return catalog.groups.filter((group) => group && typeof group.id === 'string' && Array.isArray(group.models));
      }, [catalog]);

      const providerGroup = provider ? groups.find((group) => group.id === provider) : undefined;
      const selectedModel = useMemo(() => {
        if (!providerGroup) return '';
        if (model && providerGroup.models.some((entry) => entry.id === model)) return model;
        if (leadModel && providerGroup.id === leadModel.provider && providerGroup.models.some((entry) => entry.id === leadModel.model)) return leadModel.model;
        return providerGroup.models[0] ? providerGroup.models[0].id : '';
      }, [providerGroup, model, leadModel]);
      const modelInfo = providerGroup ? providerGroup.models.find((entry) => entry.id === selectedModel) : undefined;
      const efforts = modelInfo && modelInfo.reasoning && Array.isArray(modelInfo.reasoning.efforts) ? modelInfo.reasoning.efforts : [];
      const selectedEffort = efforts.some((entry) => entry.id === effort) ? effort : '';

      // 成员名默认 = 当前选中的模型名；未选模型时 = lead 的模型名。
      const leadModelLabel = useMemo(() => {
        if (!leadModel) return '';
        const group = groups.find((entry) => entry.id === leadModel.provider);
        const info = group ? group.models.find((entry) => entry.id === leadModel.model) : undefined;
        return (info && (info.name || info.id)) || leadModel.model || '';
      }, [groups, leadModel]);
      const modelDefaultName = (providerGroup && selectedModel)
        ? ((modelInfo && (modelInfo.name || modelInfo.id)) || selectedModel)
        : (leadModelLabel || '');
      const defaultName = (() => {
        let root = typeof modelDefaultName === 'string' ? modelDefaultName.trim() : '';
        root = root.replace(/[\u0000-\u001f\u007f]/gu, '');
        if (root.length === 0) root = t('form.defaultName');
        const lower = root.toLowerCase();
        if (lower === 'lead' || lower === 'all' || lower === 'everyone') root = root + ' agent';
        root = root.slice(0, 64);
        if (!existingNames.includes(root)) return root;
        for (let index = 2; index < 1000; index += 1) {
          const suffix = '-' + index;
          const candidate = root.slice(0, 64 - suffix.length) + suffix;
          if (!existingNames.includes(candidate)) return candidate;
        }
        return root.slice(0, 52) + '-' + Date.now().toString(36).slice(-6);
      })();
      const shownName = nameAuto ? defaultName : name;

      const submit = async (event) => {
        event.preventDefault();
        if (busy) return;
        const trimmedName = (nameAuto ? defaultName : name.trim()).trim();
        if (trimmedName.length === 0 || trimmedName.length > 64 || /[\u0000-\u001f\u007f]/u.test(trimmedName)) {
          setError(t('form.nameInvalid'));
          return;
        }
        const lower = trimmedName.toLowerCase();
        if (lower === 'lead' || lower === 'all' || lower === 'everyone') {
          setError(t('form.nameInvalid'));
          return;
        }
        if (existingNames.includes(trimmedName)) { setError(t('form.nameTaken', { name: trimmedName })); return; }
        setBusy(true);
        setError(null);
        try {
          const payload = {
            op: 'spawn',
            name: trimmedName,
            description: role.trim().length > 0 ? role.trim() : t('form.defaultRole', { name: trimmedName }),
            // 留空时把默认提示词交给 host：host 会附上“团队群聊”提示词（让成员知道自己在团队中）。
            ...(prompt.trim().length > 0 ? { prompt: prompt.trim() } : {}),
            context,
          };
          if (providerGroup && selectedModel) {
            payload.model = { provider: providerGroup.id, model: selectedModel, ...(selectedEffort ? { reasoningEffort: selectedEffort } : {}) };
          }
          const result = await env.callTeam(leadSessionId, payload);
          onSuccess(result);
        } catch (err) {
          setError(errorText(err));
        } finally {
          setBusy(false);
        }
      };

      return h(PanelShell, { title: t('panel.spawn'), onClose, t },
        h('form', { onSubmit: submit, className: 'td-form' },
          h('div', { className: 'td-form-grid' },
            h(Field, { labelText: t('form.name') },
              h('input', {
                className: 'td-input', value: shownName, autoFocus: true, disabled: busy, maxLength: 64,
                placeholder: t('form.nameHint'), spellCheck: false, autoComplete: 'off', title: t('form.nameHint'),
                onChange: (event) => { setName(event.target.value); setNameAuto(false); },
              }),
              h('span', { className: 'td-form-hint' }, nameAuto ? t('form.nameAuto', { name: defaultName }) : t('form.nameHint'))),
            h(Field, { labelText: t('form.context') },
              h('select', { className: 'td-select', value: context, disabled: busy, onChange: (event) => setContext(event.target.value) },
                h('option', { value: 'fresh' }, t('form.contextFresh')),
                h('option', { value: 'fork' }, t('form.contextFork'))))),
          h(Field, { labelText: t('form.role'), full: true },
            h('input', {
              className: 'td-input', value: role, disabled: busy, maxLength: 200,
              placeholder: t('form.rolePlaceholder'),
              onChange: (event) => setRole(event.target.value),
            })),
          h(Field, { labelText: t('form.prompt'), full: true },
            h('textarea', {
              className: 'td-textarea', value: prompt, disabled: busy, rows: 3,
              placeholder: t('form.promptPlaceholder'),
              onChange: (event) => setPrompt(event.target.value),
            })),
          h('div', { className: 'td-form-grid-3' },
            h(Field, { labelText: t('form.provider') },
              h('select', {
                className: 'td-select', value: provider, disabled: busy,
                onChange: (event) => { setProvider(event.target.value); setModel(''); setEffort(''); },
              },
                h('option', { value: '' }, t('form.modelInherit')),
                groups.map((group) => h('option', { key: group.id, value: group.id }, group.name || group.id)))),
            h(Field, { labelText: t('form.modelId') },
              providerGroup
                ? h('select', {
                    className: 'td-select', value: selectedModel, disabled: busy,
                    onChange: (event) => { setModel(event.target.value); setEffort(''); },
                  }, providerGroup.models.map((entry) => h('option', { key: entry.id, value: entry.id }, entry.name || entry.id)))
                : h('input', { className: 'td-input', value: '', readOnly: true, disabled: true, placeholder: t('form.modelInherit') })),
            h(Field, { labelText: t('form.effort') },
              providerGroup && efforts.length > 0
                ? h('select', { className: 'td-select', value: selectedEffort, disabled: busy, onChange: (event) => setEffort(event.target.value) },
                    h('option', { value: '' }, t('form.effortDefault')),
                    efforts.map((entry) => h('option', { key: entry.id, value: entry.id }, entry.name || entry.id)))
                : h('input', { className: 'td-input', value: '', disabled: true, placeholder: '—' }))),
          catalogError !== null ? h('div', { className: 'td-form-error' }, t('form.modelError', { message: catalogError })) : null,
          h('div', { className: 'td-form-note' }, t('form.modelNote')),
          h('div', { className: 'td-form-note' }, t('form.optionalNote')),
          h('div', { className: 'td-form-foot' },
            error !== null ? h('span', { className: 'td-form-error' }, error) : null,
            h('button', { type: 'button', className: 'td-btn', disabled: busy, onClick: onClose }, t('form.cancel')),
            h('button', { type: 'submit', className: 'td-btn td-btn-primary', disabled: busy }, busy ? t('form.busy') : t('form.submit')))));
    }

    // 修改已存在成员的开局设置：职责（以当前/原职责为底稿整段改写）+ 模型；成员名/上下文只读展示。
    // 一次保存只提交实际改动的项；原职责保留在记录中，可用「恢复为原职责」填回。
    function MemberSettingsForm({ env, t, leadSessionId, target, currentDescription, originalDescription, memberContext, currentModel, leadModel, onClose, onSuccess }) {
      const initialDescription = typeof currentDescription === 'string' ? currentDescription : '';
      const original = typeof originalDescription === 'string' ? originalDescription : '';
      const [description, setDescription] = useState(initialDescription);
      const [provider, setProvider] = useState(currentModel && typeof currentModel.provider === 'string' ? currentModel.provider : '');
      const [model, setModel] = useState(currentModel && typeof currentModel.model === 'string' ? currentModel.model : '');
      const [effort, setEffort] = useState(currentModel && typeof currentModel.reasoningEffort === 'string' ? currentModel.reasoningEffort : '');
      const [catalog, setCatalog] = useState(null);
      const [catalogError, setCatalogError] = useState(null);
      const [busy, setBusy] = useState(false);
      const [error, setError] = useState(null);

      useEffect(() => {
        let alive = true;
        env.loadCatalog()
          .then((value) => { if (alive) setCatalog(value); })
          .catch((err) => { if (alive) setCatalogError(errorText(err)); });
        return () => { alive = false; };
      }, []);

      const groups = useMemo(() => {
        if (!catalog || !Array.isArray(catalog.groups)) return [];
        return catalog.groups.filter((group) => group && typeof group.id === 'string' && Array.isArray(group.models));
      }, [catalog]);
      const providerGroup = provider ? groups.find((group) => group.id === provider) : undefined;
      const selectedModel = useMemo(() => {
        if (!providerGroup) return '';
        if (model && providerGroup.models.some((entry) => entry.id === model)) return model;
        return providerGroup.models[0] ? providerGroup.models[0].id : '';
      }, [providerGroup, model]);
      const modelInfo = providerGroup ? providerGroup.models.find((entry) => entry.id === selectedModel) : undefined;
      const efforts = modelInfo && modelInfo.reasoning && Array.isArray(modelInfo.reasoning.efforts) ? modelInfo.reasoning.efforts : [];
      const selectedEffort = efforts.some((entry) => entry.id === effort) ? effort : '';
      const leadLabel = leadModel && typeof leadModel === 'object'
        ? (leadModel.provider ? leadModel.provider + '/' : '') + leadModel.model + (leadModel.reasoningEffort ? ' · ' + leadModel.reasoningEffort : '')
        : '';
      const inheritLabel = leadLabel.length > 0 ? t('form.modelInheritLead', { model: leadLabel }) : t('form.modelInherit');
      const contextLabel = memberContext && memberContext.context === 'fork'
        ? t('form.contextForkMember')
        : memberContext && memberContext.context === 'fresh'
          ? t('form.contextFresh')
          : '—';

      const normalizeSelection = (selection) => (selection && typeof selection === 'object' && typeof selection.provider === 'string' && typeof selection.model === 'string'
        ? { provider: selection.provider, model: selection.model, ...(typeof selection.reasoningEffort === 'string' && selection.reasoningEffort.length > 0 ? { reasoningEffort: selection.reasoningEffort } : {}) }
        : null);
      const sameSelection = (left, right) => {
        const a = normalizeSelection(left);
        const b = normalizeSelection(right);
        if (a === null || b === null) return a === b;
        return a.provider === b.provider && a.model === b.model && (a.reasoningEffort ?? '') === (b.reasoningEffort ?? '');
      };

      const submit = async (event) => {
        event.preventDefault();
        if (busy) return;
        const text = description.trim();
        if (text.length === 0) { setError(t('form.needRole')); return; }
        if (text.length > 200) { setError(t('form.roleTooLong')); return; }
        if (/[\u0000-\u001f\u007f]/u.test(text)) { setError(t('form.roleSingleLine')); return; }
        const desiredModel = providerGroup && selectedModel
          ? { provider: providerGroup.id, model: selectedModel, ...(selectedEffort ? { reasoningEffort: selectedEffort } : {}) }
          : null;
        const roleChanged = text !== initialDescription.trim();
        const modelChanged = !sameSelection(desiredModel, currentModel);
        if (!roleChanged && !modelChanged) {
          onSuccess({ kind: 'success', text: t('msg.noChange') });
          return;
        }
        setBusy(true);
        setError(null);
        try {
          const texts = [];
          if (roleChanged) {
            const result = await env.callTeam(leadSessionId, { op: 'setDescription', target: target.name, description: text });
            if (result && typeof result.text === 'string' && result.text.length > 0) texts.push(result.text);
          }
          if (modelChanged) {
            const payload = { op: 'setModel', target: target.name };
            if (desiredModel !== null) payload.model = desiredModel;
            else payload.inherit = true;
            const result = await env.callTeam(leadSessionId, payload);
            if (result && typeof result.text === 'string' && result.text.length > 0) texts.push(result.text);
          }
          onSuccess({ kind: 'success', text: texts.join('；') });
        } catch (err) {
          setError(errorText(err));
        } finally {
          setBusy(false);
        }
      };

      return h(PanelShell, { title: t('panel.settings', { name: target.name }), onClose, t },
        h('form', { onSubmit: submit, className: 'td-form' },
          h('div', { className: 'td-form-grid' },
            h(Field, { labelText: t('form.name') },
              h('input', { className: 'td-input', name: 'memberName', value: target.name, readOnly: true, disabled: true })),
            h(Field, { labelText: t('form.context') },
              h('input', { className: 'td-input', name: 'memberContext', value: contextLabel, readOnly: true, disabled: true }))),
          h('div', { className: 'td-form-note' }, t('form.identityNote')),
          h(Field, { labelText: t('form.roleLabel'), full: true },
            h('div', { className: 'td-role-row' },
              h('input', {
                className: 'td-input', name: 'role', value: description, autoFocus: true, disabled: busy, maxLength: 200,
                placeholder: t('form.rolePlaceholder'),
                onChange: (event) => setDescription(event.target.value),
              }),
              original.length > 0 && description.trim() !== original
                ? h('button', { type: 'button', className: 'td-btn td-btn-sm', disabled: busy, onClick: () => setDescription(original) }, t('form.restoreOriginal'))
                : null)),
          h('div', { className: 'td-form-note' }, t('form.roleEditNote')),
          h('div', { className: 'td-form-grid' },
            h(Field, { labelText: t('form.provider') },
              h('select', {
                className: 'td-select', value: provider, disabled: busy,
                onChange: (event) => { setProvider(event.target.value); setModel(''); setEffort(''); },
              },
                h('option', { value: '' }, inheritLabel),
                groups.map((group) => h('option', { key: group.id, value: group.id }, group.name || group.id)))),
            h(Field, { labelText: t('form.modelId') },
              providerGroup
                ? h('select', {
                    className: 'td-select', value: selectedModel, disabled: busy,
                    onChange: (event) => { setModel(event.target.value); setEffort(''); },
                  }, providerGroup.models.map((entry) => h('option', { key: entry.id, value: entry.id }, entry.name || entry.id)))
                : h('input', { className: 'td-input', value: '', readOnly: true, disabled: true, placeholder: t('form.modelInherit') })),
            h(Field, { labelText: t('form.effort') },
              providerGroup && efforts.length > 0
                ? h('select', { className: 'td-select', value: selectedEffort, disabled: busy, onChange: (event) => setEffort(event.target.value) },
                    h('option', { value: '' }, t('form.effortDefault')),
                    efforts.map((entry) => h('option', { key: entry.id, value: entry.id }, entry.name || entry.id)))
                : h('input', { className: 'td-input', value: '', disabled: true, placeholder: '—' }))),
          catalogError !== null ? h('div', { className: 'td-form-error' }, t('form.modelError', { message: catalogError })) : null,
          h('div', { className: 'td-form-note' }, t('form.modelChangeNote')),
          h('div', { className: 'td-form-foot' },
            error !== null ? h('span', { className: 'td-form-error' }, error) : null,
            h('button', { type: 'button', className: 'td-btn', disabled: busy, onClick: onClose }, t('form.cancel')),
            h('button', { type: 'submit', className: 'td-btn td-btn-primary', disabled: busy }, busy ? t('form.busy') : t('form.save')))));
    }

    function AssignForm({ env, t, leadSessionId, teammates, onClose, onSuccess }) {
      const [subject, setSubject] = useState('');
      const [description, setDescription] = useState('');
      const [owner, setOwner] = useState('');
      const [busy, setBusy] = useState(false);
      const [error, setError] = useState(null);

      const submit = async (event) => {
        event.preventDefault();
        if (busy) return;
        const trimmedSubject = subject.trim();
        if (trimmedSubject.length === 0) { setError(t('form.needSubject')); return; }
        setBusy(true);
        setError(null);
        try {
          const payload = {
            op: 'assignTask',
            subject: trimmedSubject,
            description: description.trim().length > 0 ? description.trim() : trimmedSubject,
          };
          if (owner.length > 0) payload.owner = owner;
          const result = await env.callTeam(leadSessionId, payload);
          onSuccess(result);
        } catch (err) {
          setError(errorText(err));
        } finally {
          setBusy(false);
        }
      };

      return h(PanelShell, { title: t('panel.assign'), onClose, t },
        h('form', { onSubmit: submit, className: 'td-form' },
          h('div', { className: 'td-form-grid' },
            h(Field, { labelText: t('form.subject') },
              h('input', {
                className: 'td-input', value: subject, autoFocus: true, disabled: busy, maxLength: 200,
                placeholder: t('form.subjectPlaceholder'),
                onChange: (event) => setSubject(event.target.value),
              })),
            h(Field, { labelText: t('form.owner') },
              h('select', { className: 'td-select', value: owner, disabled: busy, onChange: (event) => setOwner(event.target.value) },
                h('option', { value: '' }, t('form.ownerNone')),
                teammates.map((member) => h('option', { key: member.id, value: member.name }, member.name))))),
          h(Field, { labelText: t('form.description'), full: true },
            h('textarea', {
              className: 'td-textarea', value: description, disabled: busy, rows: 3,
              placeholder: t('form.descriptionPlaceholder'),
              onChange: (event) => setDescription(event.target.value),
            })),
          h('div', { className: 'td-form-foot' },
            error !== null ? h('span', { className: 'td-form-error' }, error) : null,
            h('button', { type: 'button', className: 'td-btn', disabled: busy, onClick: onClose }, t('form.cancel')),
            h('button', { type: 'submit', className: 'td-btn td-btn-primary', disabled: busy }, busy ? t('form.busy') : t('form.submit')))));
    }

    function SayForm({ env, t, leadSessionId, target, onClose, onSuccess }) {
      const [text, setText] = useState('');
      const [busy, setBusy] = useState(false);
      const [error, setError] = useState(null);

      const submit = async (event) => {
        event.preventDefault();
        if (busy) return;
        if (text.trim().length === 0) { setError(t('form.needText')); return; }
        setBusy(true);
        setError(null);
        try {
          const result = await env.callTeam(leadSessionId, { op: 'say', target, text: text.trim() });
          onSuccess(result);
        } catch (err) {
          setError(errorText(err));
        } finally {
          setBusy(false);
        }
      };

      return h(PanelShell, { title: t('panel.say', { name: target }), onClose, t },
        h('form', { onSubmit: submit, className: 'td-form' },
          h(Field, { labelText: t('form.description'), full: true },
            h('textarea', {
              className: 'td-textarea', value: text, autoFocus: true, disabled: busy, rows: 3,
              placeholder: t('form.sayPlaceholder'),
              onChange: (event) => setText(event.target.value),
            })),
          h('div', { className: 'td-form-foot' },
            error !== null ? h('span', { className: 'td-form-error' }, error) : null,
            h('button', { type: 'button', className: 'td-btn', disabled: busy, onClick: onClose }, t('form.cancel')),
            h('button', { type: 'submit', className: 'td-btn td-btn-primary', disabled: busy }, busy ? t('form.busy') : t('form.submit')))));
    }

    function TaskCard({ task, teammates, t, busy, onAct, onOpenMember, expanded, onToggle }) {
      const [confirmDelete, setConfirmDelete] = useState(false);
      const ownerName = task.ownerName;
      const options = [''].concat(teammates.map((member) => member.name));
      if (ownerName && !options.includes(ownerName)) options.push(ownerName);
      const selectValue = ownerName || '';
      const canReassign = !busy && task.status !== 'completed' && task.status !== 'deleted' && !(task.status === 'pending' && task.ready === false);
      const description = typeof task.description === 'string' ? task.description : '';
      const showDetails = description.length > 0 && description !== task.subject;
      const status = t('status.' + task.status);

      return h('div', { className: 'td-task' },
        h('div', { className: 'td-task-head' },
          h(StatusDot, { state: taskDotState(task) }),
          h('span', { className: 'td-task-id' }, task.id),
          h('span', { className: 'td-task-subject' }, task.subject)),
        h('div', { className: 'td-task-meta' },
          h('span', { title: task.ready === false ? t('tasks.blocked') : status }, status),
          h('select', {
            value: selectValue,
            disabled: !canReassign,
            title: task.ready === false ? t('tasks.blocked') : undefined,
            'aria-label': t('form.owner'),
            onChange: (event) => {
              const next = event.target.value;
              onAct('reassign', { op: 'reassignTask', taskId: task.id, ...(next ? { owner: next } : {}) });
            },
          }, options.map((name) => h('option', { key: name || '__none', value: name }, name === '' ? t('tasks.unowned') : name))),
          task.status === 'in_progress' && !busy
            ? h('button', { type: 'button', className: 'td-btn td-btn-sm', onClick: () => onAct('complete', { op: 'completeTask', taskId: task.id }) }, t('tasks.complete'))
            : null,
          task.status === 'completed' && !busy
            ? h('button', { type: 'button', className: 'td-btn td-btn-sm', onClick: () => onAct('reopen', { op: 'reopenTask', taskId: task.id }) }, t('tasks.reopen'))
            : null,
          !busy && task.status !== 'deleted'
            ? h('button', {
                type: 'button',
                className: 'td-btn td-btn-sm' + (confirmDelete ? ' td-btn-danger' : ''),
                disabled: busy,
                onClick: () => {
                  if (confirmDelete) {
                    setConfirmDelete(false);
                    onAct('delete', { op: 'deleteTask', taskId: task.id });
                  } else {
                    setConfirmDelete(true);
                  }
                },
              }, confirmDelete ? t('tasks.deleteConfirm') : t('tasks.delete'))
            : null,
          confirmDelete && !busy
            ? h('button', { type: 'button', className: 'td-btn td-btn-sm', disabled: busy, onClick: () => setConfirmDelete(false) }, t('form.cancel'))
            : null,
          showDetails
            ? h('button', { type: 'button', className: 'td-btn td-btn-sm', onClick: () => onToggle(task.id) }, expanded ? t('tasks.collapse') : t('tasks.expand'))
            : null),
        task.blockedBy && task.blockedBy.length > 0
          ? h('div', { className: 'td-task-meta' }, h('span', null, t('tasks.deps') + ':'),
              h('span', { className: 'td-chips' }, task.blockedBy.map((id) => h('span', { key: id, className: 'td-chip' }, id))))
          : null,
        task.writeScopes && task.writeScopes.length > 0
          ? h('div', { className: 'td-task-meta' }, h('span', null, t('tasks.scopes') + ':'),
              h('span', { className: 'td-chips' }, task.writeScopes.map((scope) => h('span', { key: scope, className: 'td-chip' }, scope))))
          : null,
        showDetails && expanded ? h('div', { className: 'td-task-desc' }, description) : null);
    }

    function MemberRow({ member, isLead, running, model, description, muted, t, busy, onSay, onModel, onMute, onInterrupt, onOpen, draggable, dragging, onDragStart, onDragOver, onDrop, onDragEnd }) {
      const state = muted ? 'idle' : memberState(member, running);
      const statusText = muted
        ? t('members.muted')
        : t('members.' + (member.phase === 'failed' ? 'failed' : member.phase === 'provisioning' ? 'provisioning' : running ? 'running' : 'idle'));
      const modelText = model ? (model.provider ? model.provider + '/' : '') + model.model : '—';
      const roleText = isLead ? '' : (typeof description === 'string' ? description.trim() : '');
      return h('div', {
        className: 'td-member' + (muted ? ' td-member-muted' : '') + (dragging ? ' td-member-dragging' : ''),
        'data-member': member.name,
        'data-muted': muted ? 'true' : undefined,
        draggable: draggable === true ? true : undefined,
        onDragStart: draggable === true ? (event) => onDragStart(member, event) : undefined,
        onDragOver: draggable === true ? (event) => onDragOver(member, event) : undefined,
        onDrop: draggable === true ? (event) => onDrop(member, event) : undefined,
        onDragEnd: draggable === true ? (event) => onDragEnd(member, event) : undefined,
      },
        h('div', { className: 'td-member-main' },
          h('div', { className: 'td-member-name' },
            draggable === true ? h('span', { className: 'td-drag-handle', title: t('members.dragHint'), 'aria-hidden': true }, '⋮⋮') : null,
            h(StatusDot, { state }),
            h('span', { className: 'td-member-name-text' }, isLead ? t('members.lead') : member.name),
            h('span', { className: 'td-sub', title: statusText }, statusText)),
          h('div', { className: 'td-member-sub', title: modelText }, modelText),
          roleText.length > 0 ? h('div', { className: 'td-member-role', title: roleText }, roleText) : null),
        h('div', { className: 'td-member-actions' },
          h('button', { type: 'button', className: 'td-btn td-btn-sm', onClick: () => onOpen(member) }, t('members.open')),
          !isLead ? h('button', { type: 'button', className: 'td-btn td-btn-sm', onClick: () => onModel(member) }, t('members.settings')) : null,
          !isLead ? h('button', { type: 'button', className: 'td-btn td-btn-sm', disabled: busy, 'aria-pressed': muted, onClick: () => onMute(member) }, t(muted ? 'members.unmute' : 'members.mute')) : null,
          !isLead && !muted ? h('button', { type: 'button', className: 'td-btn td-btn-sm', disabled: busy, onClick: () => onSay(member) }, t('members.say')) : null,
          !isLead && running ? h('button', { type: 'button', className: 'td-btn td-btn-sm', disabled: busy, onClick: () => onInterrupt(member) }, t('members.interrupt')) : null));
    }

    function Entry({ entry, members, t, onOpenMember }) {
      if (entry.kind === 'task' || entry.kind === 'notice') {
        return h('div', { className: 'td-sys' }, entry.text);
      }
      if (entry.kind === 'join') {
        return h('div', { className: 'td-sys' }, t('entry.joined', { name: entry.name || '' }));
      }
      const displayName = (name) => name === 'lead'
        ? t('members.lead')
        : name === '用户'
          ? t('record.user')
          : name === '团队'
            ? t('record.team')
            : name;
      const rawSender = entry.kind === 'user' ? '用户' : (entry.senderName || '?');
      const senderName = entry.kind === 'user' ? t('record.user') : displayName(rawSender);
      const tone = entry.kind === 'user' ? 'td-tone-0' : toneClassFor(members, entry.senderName);
      const rawTarget = entry.targetName || '';
      const targetName = rawTarget ? displayName(rawTarget) : '';
      // v10 之前写入的成员回复最多 2000 字 + “…”；原文仍在该成员的会话里，给出直达入口（新消息全文显示，不出现此提示）。
      const oldTruncatedReply = entry.kind === 'message' && entry.closing === true && rawSender !== '用户' && rawSender !== 'lead'
        && typeof entry.text === 'string' && entry.text.length >= 2000 && entry.text.endsWith('…');
      const memberForEntry = oldTruncatedReply ? members.find((member) => member && member.name === rawSender && member.role === 'teammate') : undefined;
      return h('div', { className: 'td-entry' + (entry.kind === 'user' ? ' td-entry-user' : '') },
        h('div', { className: 'td-avatar ' + tone, 'aria-hidden': true }, initials(senderName)),
        h('div', { className: 'td-bubble' },
          h('div', { className: 'td-bubble-meta' },
            h('span', { className: 'td-who' + (rawSender === 'lead' ? ' td-who-lead' : '') }, senderName),
            targetName ? h('span', { className: 'td-arrow' }, t('record.to')) : null,
            targetName ? h('span', { className: 'td-who' + (rawTarget === 'lead' ? ' td-who-lead' : '') }, targetName) : null,
            entry.task === true ? h('span', { className: 'td-chip td-chip-task' }, t('entry.task')) : null,
            entry.closing ? h('span', { className: 'td-chip' }, t('entry.closing')) : null,
            h('span', { className: 'td-time' }, fmtTime(entry.at))),
          h('div', { className: 'td-text' }, entry.text || ''),
          memberForEntry !== undefined && typeof onOpenMember === 'function'
            ? h('div', { className: 'td-entry-more' },
                h('span', { className: 'td-entry-more-text' }, t('entry.truncatedHint')),
                h('button', { type: 'button', className: 'td-link-btn', onClick: () => onOpenMember(memberForEntry) }, t('entry.openMember')))
            : null));
    }

    function makeTeamView(env) {
      return function TeamView(props) {
        const { sessionId, useSession, useSessions } = props;
        const t = props.t || env.tLabel;
        const leadSessionId = useSession((snapshot) => snapshot && snapshot.subagent && snapshot.subagent.address && snapshot.subagent.address.parentSessionId) || sessionId;
        const projections = useSessions((state) => state.projectionsBySession);
        const summaries = useSessions((state) => state.byId);

        const leadValues = projections && projections[leadSessionId] ? projections[leadSessionId].values : undefined;
        const team = leadValues ? leadValues.agentTeam : undefined;
        const timeline = leadValues ? leadValues.teamTimeline : undefined;
        // 成员修改模型但当时不在线：lead 的 chat.memberModels 暂存新选择，优先显示；成员上线应用后清除。
        const memberModelOverrides = timeline && timeline.memberModels && typeof timeline.memberModels === 'object' ? timeline.memberModels : {};
        // 成员职责描述覆盖（可编辑）；没有覆盖时回退到 DSH 成员自己的 description。
        const memberDescriptionOverrides = timeline && timeline.memberDescriptions && typeof timeline.memberDescriptions === 'object' ? timeline.memberDescriptions : {};
        // 团队讨论模式：只有显式开启（mode === 'group'）的会话才由本页接管群聊/私信/通知；否则保持原版 Agent Teams。
        const groupMode = timeline !== undefined && timeline !== null && timeline.mode === 'group';
        const events = timeline && Array.isArray(timeline.events) ? timeline.events : [];
        const members = team && Array.isArray(team.members) ? team.members : [];
        const tasks = team && Array.isArray(team.tasks) ? team.tasks.filter((task) => task.status !== 'deleted') : [];
        const teammates = members.filter((member) => member.role === 'teammate');
        const leadMember = members.find((member) => member.role === 'lead') || { id: leadSessionId, name: 'lead', role: 'lead', phase: 'active' };
        // 成员顺序：以 Host 持久化的 chat.order 为准（右侧成员栏从上到下 = 顺序/讨论模式的发言顺序）。
        const orderNames = timeline && Array.isArray(timeline.order) ? timeline.order : [];
        const orderRank = new Map(orderNames.map((name, index) => [name, index]));
        const orderedTeammates = teammates.map((member, index) => ({ member, index })).sort((a, b) => {
          const ra = orderRank.has(a.member.name) ? orderRank.get(a.member.name) : Number.MAX_SAFE_INTEGER;
          const rb = orderRank.has(b.member.name) ? orderRank.get(b.member.name) : Number.MAX_SAFE_INTEGER;
          return (ra - rb) || (a.index - b.index);
        }).map((entry) => entry.member);
        const orderedMembers = [leadMember].concat(orderedTeammates);
        const baseOrderNames = orderedTeammates.map((member) => member.name);
        // 讨论模式配置（Host 持久化在 teamTimeline.discussion）：enabled + rounds（null=不限轮次）。
        const discussion = timeline && timeline.discussion && typeof timeline.discussion === 'object' ? timeline.discussion : { enabled: false, rounds: 2 };
        const discussionEnabled = discussion.enabled === true;
        const discussionRounds = discussion.rounds === null || discussion.rounds === undefined ? null : discussion.rounds;
        const mutedNames = timeline && Array.isArray(timeline.muted) ? timeline.muted : [];
        const mutedSet = new Set(mutedNames);
        const assignable = teammates.filter((member) => !mutedSet.has(member.name));
        const groupIntercept = teammates.length > 0;
        // 当前是成员（子）会话，但本页显示的是父团队页（团队页按父会话数据渲染）。
        const viewerIsMember = typeof sessionId === 'string' && typeof leadSessionId === 'string' && sessionId !== leadSessionId;
        const groupMemberKey = teammates.map((member) => member.name).join('\u0000');
        // 顺序回复开关以 Host 的持久状态为准（teamTimeline.sequential；跨重启/多窗口一致）。
        const sequential = timeline !== undefined && timeline !== null && timeline.sequential === true;
        const runState = (id) => summaries && summaries[id] ? summaries[id].running === true : false;
        const runningCount = orderedMembers.filter((member) => member.phase === 'active' && runState(member.id)).length;
        const modelOf = (id) => {
          const values = projections && projections[id] ? projections[id].values : undefined;
          return values && values.modelSelection ? values.modelSelection.next : undefined;
        };
        const modelForMember = (member) => {
          if (member.role === 'lead') return modelOf(member.id);
          const pending = memberModelOverrides[member.name];
          if (pending && typeof pending === 'object' && typeof pending.provider === 'string' && typeof pending.model === 'string') return pending;
          return modelOf(member.id);
        };
        const descriptionForMember = (member) => {
          if (!member) return '';
          const override = memberDescriptionOverrides[member.name];
          if (typeof override === 'string' && override.length > 0) return override;
          return typeof member.description === 'string' ? member.description : '';
        };
        const memberOriginalDescriptions = timeline && timeline.memberOriginalDescriptions && typeof timeline.memberOriginalDescriptions === 'object' ? timeline.memberOriginalDescriptions : {};
        const originalDescriptionForMember = (member) => (member && typeof memberOriginalDescriptions[member.name] === 'string' ? memberOriginalDescriptions[member.name] : '');
        const memberContexts = timeline && timeline.memberContexts && typeof timeline.memberContexts === 'object' ? timeline.memberContexts : {};
        const contextForMember = (member) => (member && memberContexts[member.name] && typeof memberContexts[member.name] === 'object' ? memberContexts[member.name] : undefined);
        const leadModel = modelOf(leadSessionId);

        const [panel, setPanel] = useState(null);
        const [notice, setNotice] = useState(null);
        const [busy, setBusy] = useState(null);
        const [expandedTasks, setExpandedTasks] = useState({});
        // 成员栏拖动排序：拖动中只做本地预览（dragOrder），松手后才提交一次 reorder 命令。
        const [dragName, setDragName] = useState(null);
        const [dragOrder, setDragOrder] = useState(null);
        const dragOrderRef = useRef(null);
        const [asideCollapsed, setAsideCollapsed] = useState(() => {
          try { return window.localStorage.getItem(ASIDE_KEY) === '1'; } catch { return false; }
        });
        const loaded = team !== undefined || timeline !== undefined;
        const listRef = useRef(null);
        const scrollRestoredRef = useRef(null);
        const atBottomRef = useRef(true);

        // 滚动记忆：切换到团队页时恢复上次位置；无缓存（或上次在底部）时滚动到底部；
        // 之后只在“本来就在底部”时跟随新消息，用户上滚阅读时不打扰。
        useEffect(() => {
          const el = listRef.current;
          if (!el || !loaded) return undefined;
          let frame = 0;
          const apply = () => {
            try {
              if (scrollRestoredRef.current !== leadSessionId) {
                scrollRestoredRef.current = leadSessionId;
                const saved = readScrollState(leadSessionId);
                if (saved === undefined || saved.atBottom === true) {
                  atBottomRef.current = true;
                  el.scrollTop = el.scrollHeight;
                } else {
                  const max = Math.max(0, el.scrollHeight - el.clientHeight);
                  el.scrollTop = Math.max(0, Math.min(saved.top, max));
                  atBottomRef.current = isNearBottom(el);
                }
                return;
              }
              if (atBottomRef.current) el.scrollTop = el.scrollHeight;
            } catch (error) { /* ignore */ }
          };
          frame = window.requestAnimationFrame(apply);
          return () => { if (frame !== 0) window.cancelAnimationFrame(frame); };
        }, [leadSessionId, loaded, events.length]);

        const onTimelineScroll = (event) => {
          const el = event.currentTarget;
          const nearBottom = isNearBottom(el);
          atBottomRef.current = nearBottom;
          writeScrollState(leadSessionId, { top: el.scrollTop, atBottom: nearBottom });
        };

        // 离开团队页时兜底保存当前滚动位置（滚动过程中 onScroll 已持续保存）。
        useLayoutEffect(() => () => {
          const el = listRef.current;
          try { if (el) writeScrollState(leadSessionId, { top: el.scrollTop, atBottom: isNearBottom(el) }); } catch (error) { /* ignore */ }
        }, [leadSessionId]);

        useEffect(() => {
          if (!notice || notice.kind !== 'ok') return undefined;
          const timer = setTimeout(() => {
            setNotice((current) => (current === notice ? null : current));
          }, 6000);
          return () => clearTimeout(timer);
        }, [notice]);

        useEffect(() => {
          setPanel(null);
          setNotice(null);
        }, [leadSessionId]);

        // 客户端拦截：团队页（有成员时）的输入提交由 env.bridge 标记，走控制消息通道（lead.send 拦截），
        // 不进入 lead 的 inbox/turn，也不产生命令审计/空回合；同时缓存成员名单供「对话」里的 @成员 拦截。
        // 顺序回复开关由 Host 持久化在 teamTimeline 投影（sequential）里，挂载/卸载不再发任何状态命令。
        useEffect(() => {
          if (!groupIntercept) {
            if (env.bridge.activeSessionId === sessionId) { env.bridge.activeSessionId = null; env.bridge.activeLead = null; env.bridge.activeMode = false; }
            env.bridge.knownLeads.delete(leadSessionId);
            if (typeof env.invalidateTeamMention === 'function') {
              env.invalidateTeamMention(leadSessionId);
              if (sessionId !== leadSessionId) env.invalidateTeamMention(sessionId);
            }
            return undefined;
          }
          // 团队页输入拦截：有成员就设置 activeLead（未开启模式时发送会被明确拒绝，而不是落到 lead）；
          // 只有团队讨论模式开启时才缓存成员名单（供对话 @ 拦截与 @ 菜单回退）。
          if (typeof env.ensureSendBridge === 'function') {
            let bridgeReady = false;
            try { bridgeReady = env.ensureSendBridge() === true; } catch (error) { bridgeReady = false; }
            if (!bridgeReady) {
              try { console.warn('[dsh-team-discussion] send bridge unavailable; team composer may fall back to native send'); } catch (error) { /* ignore */ }
              // 不静默降级：若发送桥装不上，团队页输入可能直接发给 lead，给用户明确提示。
              try { setNotice({ kind: 'error', text: t('send.bridgeMissing') }); } catch (error) { /* ignore */ }
            }
          }
          env.bridge.activeSessionId = sessionId;
          env.bridge.activeLead = leadSessionId;
          env.bridge.activeMode = groupMode === true;
          if (groupMode === true) {
            // 只缓存可用的 teammate（与 Host/@ 菜单过滤一致）；@ 菜单优先用这份缓存，避免投影往返竞态。
            env.bridge.knownLeads.set(leadSessionId, teammates.filter((member) => member.phase !== 'failed' && member.phase !== 'provisioning').map((member) => member.name));
          } else env.bridge.knownLeads.delete(leadSessionId);
          if (typeof env.invalidateTeamMention === 'function') {
            env.invalidateTeamMention(leadSessionId);
            if (sessionId !== leadSessionId) env.invalidateTeamMention(sessionId);
          }
          return () => {
            if (env.bridge.activeSessionId === sessionId) {
              env.bridge.activeSessionId = null;
              env.bridge.activeLead = null;
              env.bridge.activeMode = false;
            }
            // 离开团队页后不保留成员缓存：对话里的 @ 一律以实时 mode 为准，避免模式关闭后旧缓存触发控制消息。
            env.bridge.knownLeads.delete(leadSessionId);
            if (typeof env.invalidateTeamMention === 'function') {
              env.invalidateTeamMention(leadSessionId);
              if (sessionId !== leadSessionId) env.invalidateTeamMention(sessionId);
            }
          };
        }, [sessionId, leadSessionId, groupIntercept, groupMode, groupMemberKey]);

        useEffect(() => {
          if (!groupMode) { setPanel(null); }
        }, [groupMode]);

        // 团队页按“可见高度”定高：时间线/成员栏各自内部滚动，成员与任务面板固定可见，
        // 不再把整页撑高（整页滚动会导致滚轮作用在外层、侧栏滚出视野）。
        const rootRef = useRef(null);
        const [viewHeight, setViewHeight] = useState(null);
        useLayoutEffect(() => {
          const root = rootRef.current;
          if (!root) return undefined;
          let scrollBody = null;
          let composer = null;
          let observer = null;
          let frame = 0;
          const measure = () => {
            if (!scrollBody) return;
            const composerHeight = composer ? composer.getBoundingClientRect().height : 0;
            const next = Math.max(180, Math.floor(scrollBody.clientHeight - composerHeight - 1));
            setViewHeight((current) => (current === next ? current : next));
          };
          const schedule = () => {
            if (frame !== 0) return;
            frame = window.requestAnimationFrame(() => { frame = 0; measure(); });
          };
          let el = root.parentElement;
          while (el) {
            const style = window.getComputedStyle(el);
            if (style.overflowY === 'auto' || style.overflowY === 'scroll') { scrollBody = el; break; }
            el = el.parentElement;
          }
          if (scrollBody) {
            const children = Array.from(scrollBody.children);
            composer = children.reverse().find((child) => !child.contains(root)) || null;
            if (typeof ResizeObserver !== 'undefined') {
              observer = new ResizeObserver(schedule);
              observer.observe(scrollBody);
              if (composer) observer.observe(composer);
            }
            window.addEventListener('resize', schedule);
            measure();
          }
          return () => {
            if (frame !== 0) window.cancelAnimationFrame(frame);
            if (observer) observer.disconnect();
            window.removeEventListener('resize', schedule);
          };
        }, [leadSessionId]);

        // 侧栏（成员 / 任务板）收起偏好持久化。
        useEffect(() => {
          try { window.localStorage.setItem(ASIDE_KEY, asideCollapsed ? '1' : '0'); } catch { /* ignore */ }
        }, [asideCollapsed]);

        const act = async (label, payload) => {
          if (busy !== null) return;
          setBusy(label);
          setNotice(null);
          try {
            const result = await env.callTeam(leadSessionId, payload);
            setNotice({ kind: 'ok', text: (result && result.text) || t('msg.done') });
          } catch (err) {
            setNotice({ kind: 'error', text: errorText(err) });
          } finally {
            setBusy(null);
          }
        };

        const openPanel = (next) => {
          setNotice(null);
          setPanel(next);
        };

        // 成员栏拖动排序（右侧成员栏从上到下 = 顺序/讨论模式的发言顺序）。
        const updateDragOrder = (updater) => {
          setDragOrder((current) => {
            const next = typeof updater === 'function' ? updater(current) : updater;
            dragOrderRef.current = next;
            return next;
          });
        };
        const onMemberDragStart = (member, event) => {
          try {
            const target = event.target;
            if (target && typeof target.closest === 'function' && target.closest('button,select,input,a,textarea')) { event.preventDefault(); return; }
            if (event.dataTransfer) { event.dataTransfer.effectAllowed = 'move'; event.dataTransfer.setData('text/plain', member.name); }
          } catch (error) { /* ignore */ }
          dragOrderRef.current = baseOrderNames.slice();
          setDragName(member.name);
          setDragOrder(baseOrderNames.slice());
        };
        const onMemberDragOver = (member, event) => {
          event.preventDefault();
          try { if (event.dataTransfer) event.dataTransfer.dropEffect = 'move'; } catch (error) { /* ignore */ }
          if (dragName === null || dragName === member.name) return;
          const rect = event.currentTarget.getBoundingClientRect();
          const below = (event.clientY - rect.top) > rect.height / 2;
          updateDragOrder((current) => {
            if (current === null) return current;
            const next = current.filter((name) => name !== dragName);
            const index = next.indexOf(member.name);
            if (index < 0) return current;
            next.splice(below ? index + 1 : index, 0, dragName);
            return next;
          });
        };
        const onMemberDrop = (member, event) => {
          event.preventDefault();
          const order = dragOrderRef.current !== null ? dragOrderRef.current.slice() : baseOrderNames.slice();
          const name = dragName;
          dragOrderRef.current = null;
          setDragName(null);
          setDragOrder(null);
          if (name !== null && order.join('\u0000') !== baseOrderNames.join('\u0000')) {
            act('reorder', { op: 'reorder', order });
          }
        };
        const onMemberDragEnd = () => {
          dragOrderRef.current = null;
          setDragName(null);
          setDragOrder(null);
        };

        const onFormSuccess = (result) => {
          setPanel(null);
          if (result && result.text) setNotice({ kind: 'ok', text: result.text });
        };

        const onAssignClick = () => {
          if (teammates.length === 0) {
            setNotice({ kind: 'ok', text: t('needMember') });
            setPanel({ type: 'spawn' });
          } else {
            openPanel({ type: 'assign' });
          }
        };

        const onOpenMember = (member) => {
          env.openSession(leadSessionId, member.id);
        };

        const toggleTask = (id) => {
          setExpandedTasks((current) => {
            const next = { ...current };
            if (next[id]) delete next[id];
            else next[id] = true;
            return next;
          });
        };

        const hasTeam = teammates.length > 0 || tasks.length > 0 || events.length > 0;

        // 拖动预览顺序（仅显示层；未拖动时直接用 Host 顺序）。
        const displayTeammates = dragOrder === null ? orderedTeammates : (() => {
          const byName = new Map(teammates.map((member) => [member.name, member]));
          const list = dragOrder.map((name) => byName.get(name)).filter(Boolean);
          for (const member of teammates) if (!dragOrder.includes(member.name)) list.push(member);
          return list;
        })();
        const displayMembers = [leadMember].concat(displayTeammates);

        // 表单面板在“还没有团队”的空态页也要渲染，否则点「新建成员」没有任何反馈。
        const panelNode = panel === null ? null
          : panel.type === 'spawn'
            ? h(SpawnForm, {
                env, t, leadSessionId, leadModel,
                existingNames: members.map((member) => member.name),
                onClose: () => setPanel(null), onSuccess: onFormSuccess,
              })
            : panel.type === 'assign'
              ? h(AssignForm, {
                  env, t, leadSessionId, teammates: assignable,
                  onClose: () => setPanel(null), onSuccess: onFormSuccess,
                })
              : panel.type === 'settings' || panel.type === 'model'
                ? h(MemberSettingsForm, {
                    env, t, leadSessionId,
                    target: panel.target,
                    currentDescription: descriptionForMember(panel.target),
                    originalDescription: originalDescriptionForMember(panel.target),
                    memberContext: contextForMember(panel.target),
                    currentModel: modelForMember(panel.target),
                    leadModel,
                    onClose: () => setPanel(null), onSuccess: onFormSuccess,
                  })
                : h(SayForm, {
                    env, t, leadSessionId, target: panel.target,
                    onClose: () => setPanel(null), onSuccess: onFormSuccess,
                  });

        let body;
        if (!loaded) {
          body = h('div', { className: 'td-empty' }, h('p', { className: 'td-empty-text' }, t('loading')));
        } else if (!groupMode) {
          // 团队讨论模式未开启：显式开关默认关；此时整页只读/不接管，AI↔AI 私信与成员通知按原版 Agent Teams 工作。
          body = h('div', { className: 'td-main td-main-empty' },
            h('div', { className: 'td-empty td-mode-off', 'data-mode': 'off' },
              h('p', { className: 'td-empty-title' }, t('mode.title')),
              h('p', { className: 'td-empty-text' }, t('mode.body')),
              teammates.length > 0 ? h('p', { className: 'td-empty-text' }, t('mode.members', { members: String(teammates.length) })) : null,
              h('button', {
                type: 'button', className: 'td-btn td-btn-primary', disabled: busy !== null,
                onClick: () => act('mode', { op: 'mode', enabled: true }),
              }, t('mode.enable'))));
        } else if (!hasTeam) {
          body = h('div', { className: 'td-main td-main-empty' },
            panelNode,
            panel === null
              ? h('div', { className: 'td-empty' },
                  h('p', { className: 'td-empty-title' }, t('empty.title')),
                  h('p', { className: 'td-empty-text' }, t('empty.body')),
                  h('button', { type: 'button', className: 'td-btn td-btn-primary', onClick: () => openPanel({ type: 'spawn' }) }, t('empty.spawn')))
              : null);
        } else {
          body = h('div', { className: 'td-content' + (asideCollapsed ? ' td-content-wide' : '') },
            h('div', { className: 'td-main' },
              panelNode,
              h('div', { className: 'td-timeline', ref: listRef, role: 'log', 'aria-label': t('header.title'), onScroll: onTimelineScroll },
                events.length === 0
                  ? h('div', { className: 'td-empty' }, h('p', { className: 'td-empty-text' }, t('empty.timeline')))
                  : events.map((entry) => h(Entry, { key: entry.id, entry, members: orderedMembers, t, onOpenMember })))),
            asideCollapsed ? null : h('div', { className: 'td-aside' },
              h('section', { className: 'td-card', 'aria-label': t('members.title') },
                h('h3', { className: 'td-section-title' }, t('members.title'), h('span', { className: 'td-section-count' }, String(orderedMembers.length))),
                h('div', { className: 'td-members' },
                  displayMembers.map((member) => h(MemberRow, {
                    key: member.id,
                    member,
                    isLead: member.role === 'lead',
                    running: runState(member.id),
                    model: modelForMember(member),
                    description: descriptionForMember(member),
                    t, busy,
                    muted: mutedSet.has(member.name),
                    draggable: member.role !== 'lead',
                    dragging: dragName === member.name,
                    onDragStart: onMemberDragStart,
                    onDragOver: onMemberDragOver,
                    onDrop: onMemberDrop,
                    onDragEnd: onMemberDragEnd,
                    onSay: (target) => openPanel({ type: 'say', target: target.name }),
                    onModel: (target) => openPanel({ type: 'settings', target }),
                    onMute: (target) => act('mute', { op: 'mute', target: target.name, muted: !mutedSet.has(target.name) }),
                    onInterrupt: (target) => act('interrupt', { op: 'interrupt', target: target.name }),
                    onOpen: onOpenMember,
                  })))),
              h('section', { className: 'td-card', 'aria-label': t('tasks.title') },
                h('h3', { className: 'td-section-title' }, t('tasks.title'), h('span', { className: 'td-section-count' }, String(tasks.length))),
                tasks.length === 0
                  ? h('div', { className: 'td-form-note' }, t('tasks.empty'))
                  : h('div', { className: 'td-tasks' },
                      tasks.map((task) => h(TaskCard, {
                        key: task.id,
                        task, teammates: assignable, t, busy,
                        onAct: act,
                        onOpenMember,
                        expanded: expandedTasks[task.id] === true,
                        onToggle: toggleTask,
                      }))))));
        }

        return h('div', {
          className: 'td-root',
          ref: rootRef,
          style: viewHeight === null ? undefined : { height: viewHeight + 'px' },
        },
          h('div', { className: 'td-inner' },
            h('div', { className: 'td-header' },
              h('h2', { className: 'td-title' }, t('header.title')),
              h('span', { className: 'td-sub' }, loaded && groupMode && hasTeam
                ? t('header.summary', { members: String(teammates.length), running: String(runningCount), tasks: String(tasks.length) })
                : ''),
              h('span', { className: 'td-spacer' }),
              h('div', { className: 'td-actions' },
                loaded
                  ? h('button', {
                      type: 'button', className: 'td-btn' + (groupMode ? ' td-btn-primary' : ''),
                      'aria-pressed': groupMode,
                      title: t(groupMode ? 'mode.disableTitle' : 'mode.enableTitle'),
                      disabled: busy !== null,
                      onClick: () => act('mode', { op: 'mode', enabled: !groupMode }),
                    }, t('mode.label') + '：' + t(groupMode ? 'state.on' : 'state.off'))
                  : null,
                loaded && groupMode && hasTeam
                  ? h('button', {
                      type: 'button', className: 'td-btn' + (sequential ? ' td-btn-primary' : ''),
                      'aria-pressed': sequential,
                      title: t('header.sequentialTitle'),
                      onClick: () => act('sequential', { op: 'sequential', active: !sequential }),
                    }, t('header.sequential') + '：' + t(sequential ? 'state.on' : 'state.off'))
                  : null,
                loaded && groupMode && hasTeam
                  ? h('button', {
                      type: 'button', className: 'td-btn' + (discussionEnabled ? ' td-btn-primary' : ''),
                      'aria-pressed': discussionEnabled,
                      title: t('header.discussionTitle'),
                      onClick: () => act('discussion', { op: 'discussion', enabled: !discussionEnabled, rounds: discussionRounds }),
                    }, t('header.discussion') + '：' + t(discussionEnabled ? 'state.on' : 'state.off'))
                  : null,
                loaded && groupMode && hasTeam && discussionEnabled
                  ? h('label', { className: 'td-rounds', title: t('header.discussionTitle') },
                      t('discussion.rounds'),
                      h('select', {
                        value: discussionRounds === null ? 'unlimited' : String(discussionRounds),
                        disabled: busy !== null,
                        'aria-label': t('discussion.rounds'),
                        onChange: (event) => {
                          const value = event.target.value;
                          const rounds = value === 'unlimited' ? null : Number(value);
                          act('discussion', { op: 'discussion', enabled: true, rounds });
                        },
                      },
                        [h('option', { key: 'unlimited', value: 'unlimited' }, t('discussion.unlimited'))].concat(
                          [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 15, 20, 30, 50].map((n) => h('option', { key: n, value: String(n) }, n + ' ' + t('discussion.roundUnit'))))))
                  : null,
                loaded && groupMode && hasTeam
                  ? h('button', {
                      type: 'button', className: 'td-btn',
                      'aria-expanded': !asideCollapsed,
                      title: t(asideCollapsed ? 'header.asideExpand' : 'header.asideCollapse'),
                      onClick: () => setAsideCollapsed((value) => !value),
                    }, t(asideCollapsed ? 'header.asideExpand' : 'header.asideCollapse'))
                  : null,
                groupMode
                  ? h('button', { type: 'button', className: 'td-btn td-btn-primary', disabled: !loaded, onClick: onAssignClick }, t('header.assign'))
                  : null,
                groupMode
                  ? h('button', { type: 'button', className: 'td-btn', disabled: !loaded, onClick: () => openPanel({ type: 'spawn' }) }, t('header.spawn'))
                  : null)),
            groupMode && viewerIsMember ? h('div', { className: 'td-banner td-banner-info', role: 'status' },
              h('span', { className: 'td-banner-text' }, t('hint.memberSession'))) : null,
            groupMode ? h('div', { className: 'td-hint' }, t('hint')) : null,
            team && team.failure ? h('div', { className: 'td-banner td-banner-error' }, h('span', { className: 'td-banner-text' }, t('team.failure', { message: team.failure }))) : null,
            notice === null ? null : h('div', { className: 'td-banner ' + (notice.kind === 'ok' ? 'td-banner-ok' : 'td-banner-error'), role: 'status' },
              h('span', { className: 'td-banner-text' }, notice.text),
              h('button', { type: 'button', className: 'td-x', 'aria-label': t('panel.close'), onClick: () => setNotice(null) }, '×')),
            body));
      };
    }

    /** 团队/成员图标（线框 users 风格，匹配 DSH 14–16px outline 图标）。 */
    function TeamUsersIcon({ size = 16, className }) {
      return h('svg', {
        width: size, height: size, viewBox: '0 0 16 16', fill: 'none', stroke: 'currentColor',
        strokeWidth: 1.25, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true, className,
      },
        h('circle', { cx: 6, cy: 5.2, r: 2.2 }),
        h('path', { d: 'M2.2 13.2c.3-2.4 1.8-3.8 3.8-3.8s3.5 1.4 3.8 3.8' }),
        h('path', { d: 'M10.1 3.5a2 2 0 0 1 0 3.7' }),
        h('path', { d: 'M11.3 9.6c1.4.3 2.3 1.5 2.5 3.6' }));
    }

    const fmtRelativeTime = (at, t) => {
      if (typeof at !== 'number' || !Number.isFinite(at)) return '';
      const diff = Math.max(0, Date.now() - at);
      const minutes = Math.floor(diff / 60000);
      if (minutes < 1) return t('panel.time.now');
      if (minutes < 60) return t('panel.time.minutes', { count: String(minutes) });
      const hours = Math.floor(minutes / 60);
      if (hours < 24) return t('panel.time.hours', { count: String(hours) });
      const days = Math.floor(hours / 24);
      if (days < 30) return t('panel.time.days', { count: String(days) });
      try { return new Date(at).toLocaleDateString(); } catch (error) { return ''; }
    };

    /** 左侧栏「团队会话」入口对应的主面板：列出所有团队讨论模式开启的会话（含侧边栏隐藏的空白团队会话）。 */
    function makeTeamSessionsPage(env) {
      return function TeamSessionsPage() {
        const t = env.tLabel;
        const [list, setList] = useState(null);
        const [error, setError] = useState(null);
        const [tick, setTick] = useState(0);
        const [opening, setOpening] = useState(null);
        const [archiving, setArchiving] = useState(false);
        const [archiveMessage, setArchiveMessage] = useState(null);
        const [selecting, setSelecting] = useState(false);
        const [selectedIds, setSelectedIds] = useState([]);
        const [pendingConfirm, setPendingConfirm] = useState(null); // { kind:'blank'|'selected', ids:string[], count:number } | null
        const [view, setView] = useState('active'); // 'active' | 'archived'（已归档空白团队会话）
        const [archivedList, setArchivedList] = useState(null);
        const [archivedLoading, setArchivedLoading] = useState(false);
        const [archivedError, setArchivedError] = useState(null);
        const [archivedTick, setArchivedTick] = useState(0);
        const [restoring, setRestoring] = useState(false);
        useEffect(() => {
          let alive = true;
          setList(null);
          setError(null);
          Promise.resolve()
            .then(() => env.scanTeamSessions())
            .then((found) => { if (alive) setList(Array.isArray(found) ? found : []); })
            .catch((err) => { if (alive) { setError(errorText(err)); setList([]); } });
          return () => { alive = false; };
        }, [tick]);
        // 已归档空白团队会话只在切到「已归档空白」视图时扫描（避免每次打开面板都扫全部归档会话）。
        useEffect(() => {
          if (view !== 'archived') return undefined;
          let alive = true;
          setArchivedLoading(true);
          setArchivedError(null);
          Promise.resolve()
            .then(() => env.scanArchivedBlankTeamSessions())
            .then((found) => { if (alive) { setArchivedList(Array.isArray(found) ? found : []); setArchivedLoading(false); } })
            .catch((err) => { if (alive) { setArchivedError(errorText(err)); setArchivedList([]); setArchivedLoading(false); } });
          return () => { alive = false; };
        }, [view, archivedTick]);
        const blankItems = Array.isArray(list) ? list.filter((item) => item && item.blank === true) : [];
        const selectedSet = new Set(selectedIds);
        const selectedVisible = Array.isArray(list) ? list.filter((item) => item && selectedSet.has(item.id)) : [];
        const selectedCount = selectedVisible.length;
        const allSelected = Array.isArray(list) && list.length > 0 && selectedCount === list.length;
        const open = async (sessionId) => {
          if (opening !== null || archiving || selecting) return;
          setOpening(sessionId);
          setError(null);
          try { await env.openTeamSession(sessionId); } catch (err) { setError(errorText(err)); } finally { setOpening(null); }
        };
        const toggleSelect = (sessionId) => {
          if (archiving) return;
          setSelectedIds((current) => (current.includes(sessionId) ? current.filter((id) => id !== sessionId) : current.concat(sessionId)));
        };
        const toggleSelectAll = () => {
          if (archiving || !Array.isArray(list)) return;
          if (allSelected) setSelectedIds([]);
          else setSelectedIds(list.map((item) => item.id));
        };
        // 真正执行归档（单条/多选/空白批量共用）：走内置 uiWorkspace.archiveSession（stopActivity: true）。
        const runArchive = async (ids) => {
          const targets = (Array.isArray(ids) ? ids : []).filter((id) => typeof id === 'string' && id.length > 0);
          if (targets.length === 0 || archiving) return;
          setArchiving(true);
          setArchiveMessage(null);
          setError(null);
          setPendingConfirm(null);
          try {
            const result = await env.archiveTeamSessions(targets);
            const archived = result && typeof result.archived === 'number' ? result.archived : 0;
            const failed = result && Array.isArray(result.failed) ? result.failed : [];
            if (failed.length > 0) {
              setArchiveMessage({ kind: 'error', text: t('panel.archiveFailed', { count: String(failed.length), message: failed[0].message || '' }) });
            } else if (archived > 0) {
              setArchiveMessage({ kind: 'ok', text: t('panel.archiveDone', { count: String(archived) }) });
            }
            const failedSet = new Set(failed.map((entry) => entry.id));
            setSelectedIds((current) => current.filter((id) => !targets.includes(id) || failedSet.has(id)));
            setTick((value) => value + 1);
          } catch (err) {
            setArchiveMessage({ kind: 'error', text: errorText(err) });
          } finally {
            setArchiving(false);
          }
        };
        // 单条归档：不弹二次确认，直接归档该会话（可恢复）。
        const archiveOne = (sessionId) => {
          if (archiving || opening !== null) return;
          runArchive([sessionId]);
        };
        // 批量入口（一键归档空白 / 多选归档所选）：先进入二次确认，确认后才调用 runArchive。
        const requestArchiveBlank = () => {
          if (archiving || blankItems.length === 0) return;
          setArchiveMessage(null);
          setPendingConfirm({ kind: 'blank', ids: blankItems.map((item) => item.id), count: blankItems.length });
        };
        const requestArchiveSelected = () => {
          if (archiving || selectedCount === 0) return;
          setArchiveMessage(null);
          setPendingConfirm({ kind: 'selected', ids: selectedVisible.map((item) => item.id), count: selectedCount });
        };
        const confirmArchive = () => {
          if (archiving || pendingConfirm === null) return;
          const ids = Array.isArray(pendingConfirm.ids) ? pendingConfirm.ids : [];
          if (ids.length === 0) { setPendingConfirm(null); return; }
          runArchive(ids);
        };
        const toggleSelecting = () => {
          if (archiving) return;
          setPendingConfirm(null);
          setArchiveMessage(null);
          setSelecting((value) => {
            if (value) setSelectedIds([]);
            return !value;
          });
        };
        const switchView = (next) => {
          if (next === view || archiving || restoring) return;
          setView(next);
          setPendingConfirm(null);
          setSelecting(false);
          setSelectedIds([]);
          setArchiveMessage(null);
          setError(null);
          setArchivedError(null);
        };
        // 恢复（取消归档）已归档空白团队会话：走内置 uiWorkspace.unarchiveSession；恢复是安全操作，不弹确认。
        const restoreMany = async (ids) => {
          const targets = (Array.isArray(ids) ? ids : []).filter((id) => typeof id === 'string' && id.length > 0);
          if (targets.length === 0 || restoring) return;
          setRestoring(true);
          setArchiveMessage(null);
          setArchivedError(null);
          try {
            const result = await env.unarchiveTeamSessions(targets);
            const restored = result && typeof result.restored === 'number' ? result.restored : 0;
            const failed = result && Array.isArray(result.failed) ? result.failed : [];
            if (failed.length > 0) {
              setArchiveMessage({ kind: 'error', text: t('panel.restoreFailed', { count: String(failed.length), message: failed[0].message || '' }) });
            } else if (restored > 0) {
              setArchiveMessage({ kind: 'ok', text: t('panel.restoreDone', { count: String(restored) }) });
            }
            setArchivedTick((value) => value + 1);
            setTick((value) => value + 1);
          } catch (err) {
            setArchiveMessage({ kind: 'error', text: errorText(err) });
          } finally {
            setRestoring(false);
          }
        };
        const restoreOne = (sessionId) => {
          if (restoring) return;
          restoreMany([sessionId]);
        };
        const restoreAllArchived = () => {
          if (restoring) return;
          const ids = (Array.isArray(archivedList) ? archivedList : []).map((item) => item.id);
          if (ids.length === 0) return;
          restoreMany(ids);
        };
        // 归档/取消归档会改变 workspaces.list 的 archivedSessionIds，列表刚加载/新增会话会改变会话 id 集合：自动重扫。
        useEffect(() => {
          if (typeof env.watchTeamSessions !== 'function') return undefined;
          let timer = null;
          let stop = null;
          try {
            stop = env.watchTeamSessions(() => {
              try { if (timer !== null) clearTimeout(timer); } catch (error) { /* ignore */ }
              timer = setTimeout(() => {
                timer = null;
                try { setTick((value) => value + 1); } catch (error) { /* ignore */ }
                try { setArchivedTick((value) => value + 1); } catch (error) { /* ignore */ }
              }, 200);
            });
          } catch (error) { stop = null; }
          return () => {
            try { if (timer !== null) clearTimeout(timer); } catch (error) { /* ignore */ }
            try { if (typeof stop === 'function') stop(); } catch (error) { /* ignore */ }
          };
        }, []);
        const archivedBody = archivedList === null
          ? h('div', { className: 'td-sessions-state' }, t('panel.loading'))
          : archivedList.length === 0
            ? h('div', { className: 'td-sessions-empty' },
                h(TeamUsersIcon, { size: 22 }),
                h('p', { className: 'td-sessions-empty-title' }, t('panel.archivedEmptyTitle')),
                h('p', { className: 'td-sessions-empty-text' }, t('panel.archivedEmptyBody')))
            : h('div', { className: 'td-sessions-list' },
                archivedList.map((item) => h('div', {
                  key: item.id, className: 'td-session-card td-session-card-static', 'data-session-id': item.id,
                  title: item.title || t('panel.untitled'),
                },
                  h('span', { className: 'td-session-icon' }, h(TeamUsersIcon, { size: 17 })),
                  h('span', { className: 'td-session-main' },
                    h('span', { className: 'td-session-name' },
                      h('span', { className: 'td-session-name-text' }, item.title || t('panel.untitled')),
                      h('span', { className: 'td-session-tag' }, t('panel.notStarted'))),
                    h('span', { className: 'td-session-meta' },
                      h('span', null, t('panel.members', { count: String(item.memberCount ?? 0) })),
                      item.updatedAt ? h('span', { className: 'td-session-sep' }, '·') : null,
                      item.updatedAt ? h('span', null, fmtRelativeTime(item.updatedAt, t)) : null,
                      h('span', { className: 'td-session-sep' }, '·'),
                      h('span', null, t('panel.modeOn')))),
                  h('button', {
                    type: 'button', className: 'td-btn td-btn-sm td-session-restore', disabled: restoring,
                    title: t('panel.restoreOneTitle'),
                    onClick: (event) => { event.stopPropagation(); restoreOne(item.id); },
                  }, t('panel.restoreOne')))));
        return h('div', { className: 'td-sessions-page' },
          h('div', { className: 'td-sessions-inner' },
            h('div', { className: 'td-sessions-head' },
              h('div', { className: 'td-sessions-head-main' },
                h('h1', { className: 'td-sessions-title' }, t('panel.title')),
                h('p', { className: 'td-sessions-sub' }, t(view === 'archived' ? 'panel.archivedSubtitle' : 'panel.subtitle'))),
              h('div', { className: 'td-sessions-actions' },
                view === 'archived'
                  ? [
                      h('button', { key: 'refresh-archived', type: 'button', className: 'td-btn td-btn-sm', disabled: archiving || restoring || archivedLoading, onClick: () => setArchivedTick((value) => value + 1) }, t('panel.refresh')),
                      h('button', { key: 'restore-all', type: 'button', className: 'td-btn td-btn-sm', disabled: archiving || restoring || archivedLoading || !Array.isArray(archivedList) || archivedList.length === 0, onClick: restoreAllArchived }, restoring ? t('panel.restoring') : (Array.isArray(archivedList) && archivedList.length > 0 ? t('panel.restoreAllCount', { count: String(archivedList.length) }) : t('panel.restoreAll'))),
                    ]
                  : selecting
                  ? [
                      h('span', { key: 'selinfo', className: 'td-sessions-selinfo' }, t('panel.selectedCount', { count: String(selectedCount) })),
                      h('button', { key: 'selectall', type: 'button', className: 'td-btn td-btn-sm', disabled: archiving || list === null || list.length === 0, onClick: toggleSelectAll }, t(allSelected ? 'panel.clearSelection' : 'panel.selectAll')),
                      h('button', { key: 'archive-selected', type: 'button', className: 'td-btn td-btn-sm', disabled: archiving || selectedCount === 0, title: t('panel.archiveSelectedConfirm', { count: String(selectedCount) }), onClick: requestArchiveSelected }, archiving ? t('panel.archiving') : (selectedCount > 0 ? t('panel.archiveSelectedCount', { count: String(selectedCount) }) : t('panel.archiveSelected'))),
                      h('button', { key: 'done', type: 'button', className: 'td-btn td-btn-sm', disabled: archiving, onClick: toggleSelecting }, t('panel.multiSelectDone')),
                    ]
                  : [
                      h('button', { key: 'refresh', type: 'button', className: 'td-btn td-btn-sm', disabled: list === null || archiving, onClick: () => { setPendingConfirm(null); setTick((value) => value + 1); } }, t('panel.refresh')),
                      h('button', { key: 'archive-blank', type: 'button', className: 'td-btn td-btn-sm', disabled: list === null || archiving || blankItems.length === 0, title: t('panel.archiveBlankTitle'), onClick: requestArchiveBlank }, archiving ? t('panel.archiving') : (blankItems.length > 0 ? t('panel.archiveBlankCount', { count: String(blankItems.length) }) : t('panel.archiveBlank'))),
                      h('button', { key: 'multi', type: 'button', className: 'td-btn td-btn-sm', disabled: list === null || archiving || list.length === 0, onClick: toggleSelecting }, t('panel.multiSelect')),
                    ])),
            h('div', { className: 'td-sessions-tabs', role: 'tablist', 'aria-label': t('panel.title') },
              h('button', { type: 'button', role: 'tab', 'aria-selected': view === 'active', className: 'td-sessions-tab' + (view === 'active' ? ' td-sessions-tab-active' : ''), disabled: archiving || restoring, onClick: () => switchView('active') }, t('panel.tab.active')),
              h('button', { type: 'button', role: 'tab', 'aria-selected': view === 'archived', className: 'td-sessions-tab' + (view === 'archived' ? ' td-sessions-tab-active' : ''), disabled: archiving || restoring, onClick: () => switchView('archived') }, t('panel.tab.archived'))),
            (view === 'archived' ? archivedError : error) === null ? null : h('div', { className: 'td-sessions-error', role: 'alert' }, view === 'archived' ? archivedError : error),
            archiveMessage === null ? null : h('div', { className: archiveMessage.kind === 'ok' ? 'td-sessions-status' : 'td-sessions-error', role: archiveMessage.kind === 'ok' ? 'status' : 'alert' }, archiveMessage.text),
            view !== 'active' || pendingConfirm === null ? null : h('div', { className: 'td-sessions-confirm', role: 'alertdialog', 'aria-label': t('panel.confirmArchive') },
              h('span', { className: 'td-sessions-confirm-text' }, t(pendingConfirm.kind === 'blank' ? 'panel.archiveBlankConfirm' : 'panel.archiveSelectedConfirm', { count: String(pendingConfirm.count) })),
              h('button', { type: 'button', className: 'td-btn td-btn-sm td-btn-primary', disabled: archiving, onClick: confirmArchive }, t('panel.confirmArchive')),
              h('button', { type: 'button', className: 'td-btn td-btn-sm', disabled: archiving, onClick: () => setPendingConfirm(null) }, t('panel.cancel'))),
            view === 'archived'
              ? archivedBody
              : list === null
              ? h('div', { className: 'td-sessions-state' }, t('panel.loading'))
              : list.length === 0
                ? h('div', { className: 'td-sessions-empty' },
                    h(TeamUsersIcon, { size: 22 }),
                    h('p', { className: 'td-sessions-empty-title' }, t('panel.emptyTitle')),
                    h('p', { className: 'td-sessions-empty-text' }, t('panel.emptyBody')))
                : h('div', { className: 'td-sessions-list' },
                    list.map((item) => {
                      const checked = selectedSet.has(item.id);
                      const cardSelected = selecting && checked;
                      return h('div', {
                        key: item.id,
                        className: 'td-session-card' + (cardSelected ? ' td-session-card-selected' : ''),
                        role: 'button',
                        tabIndex: 0,
                        'aria-pressed': selecting ? checked : undefined,
                        'aria-disabled': (opening !== null || archiving) ? 'true' : undefined,
                        title: item.title || t('panel.untitled'),
                        'data-session-id': item.id,
                        onClick: () => { if (selecting) toggleSelect(item.id); else open(item.id); },
                        onKeyDown: (event) => {
                          if (event.target !== event.currentTarget) return;
                          if (event.key === 'Enter' || event.key === ' ') {
                            event.preventDefault();
                            if (selecting) toggleSelect(item.id);
                            else open(item.id);
                          }
                        },
                      },
                        selecting ? h('input', {
                          type: 'checkbox', className: 'td-session-check', checked,
                          'aria-label': (item.title || t('panel.untitled')) + ' — ' + t('panel.multiSelect'),
                          disabled: archiving,
                          onChange: () => toggleSelect(item.id),
                          onClick: (event) => event.stopPropagation(),
                        }) : null,
                        h('span', { className: 'td-session-icon' }, h(TeamUsersIcon, { size: 17 })),
                        h('span', { className: 'td-session-main' },
                          h('span', { className: 'td-session-name' },
                            h('span', { className: 'td-session-name-text' }, item.title || t('panel.untitled')),
                            item.blank ? h('span', { className: 'td-session-tag' }, t('panel.notStarted')) : null),
                          h('span', { className: 'td-session-meta' },
                            h('span', null, t('panel.members', { count: String(item.memberCount ?? 0) })),
                            item.updatedAt ? h('span', { className: 'td-session-sep' }, '·') : null,
                            item.updatedAt ? h('span', null, fmtRelativeTime(item.updatedAt, t)) : null,
                            h('span', { className: 'td-session-sep' }, '·'),
                            h('span', null, t('panel.modeOn')))),
                        selecting ? null : h('button', {
                          type: 'button', className: 'td-btn td-btn-sm td-session-archive', disabled: archiving || opening !== null,
                          title: t('panel.archiveOneTitle'),
                          onClick: (event) => { event.stopPropagation(); archiveOne(item.id); },
                        }, t('panel.archiveOne')),
                        selecting ? null : h('svg', {
                          className: 'td-session-arrow', width: 14, height: 14, viewBox: '0 0 16 16', 'aria-hidden': true,
                        }, h('path', { d: 'M6 3.5 L10.5 8 L6 12.5', fill: 'none', stroke: 'currentColor', strokeWidth: 1.4, strokeLinecap: 'round', strokeLinejoin: 'round' })));
                    }))
            ));
      };
    }

    /** 空白新会话页（hero）上的「团队」快捷入口：复用当前空白会话、开启团队模式并直接进入团队视图。 */
    function makeHeroEntry(env) {
      return function TeamHeroEntry(props) {
        const { sessionId, useWorkspaces } = props;
        const t = props.t || env.tLabel;
        const workspaces = useWorkspaces((snapshot) => snapshot);
        const [busy, setBusy] = useState(false);
        const [error, setError] = useState(null);
        const workspaceId = useMemo(() => {
          const items = workspaces && Array.isArray(workspaces.items) ? workspaces.items : [];
          if (typeof sessionId === 'string' && sessionId.length > 0) {
            const found = items.find((item) => Array.isArray(item.sessionIds) && item.sessionIds.includes(sessionId));
            if (found !== undefined) return found.workspaceId;
          }
          return items.length > 0 ? items[0].workspaceId : undefined;
        }, [workspaces, sessionId]);
        const start = async () => {
          if (busy) return;
          setBusy(true);
          setError(null);
          try {
            await env.startTeamFromHero(sessionId, workspaceId);
          } catch (err) {
            setError(errorText(err));
          } finally {
            setBusy(false);
          }
        };
        return h('span', { className: 'td-hero-wrap' },
          h('button', {
            type: 'button',
            className: 'td-hero-btn',
            title: t('hero.title'),
            'aria-label': t('hero.title'),
            disabled: busy,
            onClick: start,
          },
            h(TeamUsersIcon, { size: 14, className: 'td-hero-icon' }),
            h('span', { className: 'td-hero-label' }, busy ? t('hero.starting') : t('hero.label'))),
          error === null ? null : h('span', { className: 'td-hero-error', title: error, role: 'alert' }, t('hero.error', { message: error })));
      };
    }

    function apply(ctx) {
      ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'team-discussion: dictionaries');
      const tLabel = ctx.locale.bind(NS);
      // 我们的样式全部以 .td- 命名空间隔离；需要全局生效（hero chip、左侧栏入口图标、团队会话面板在 TeamView 未挂载时也要有样式）。
      try {
        const styleEl = document.createElement('style');
        styleEl.setAttribute('data-dsh-team-discussion', '');
        styleEl.textContent = CSS;
        (document.head || document.documentElement).appendChild(styleEl);
        ctx.effect(() => () => { try { styleEl.remove(); } catch (error) { /* ignore */ } }, 'team-discussion: stylesheet');
      } catch (error) { /* ignore */ }

      // 注意：不再向页面注入全局 CSS（以前隐藏空“已完成”行的规则已移除）。
      // 空“已完成”行只在兜底路径/旧记录里出现；新会话正常路径不产生 blocked 回合。
      const callTeam = async (sessionId, payload) => {
        const line = '/team ' + JSON.stringify(payload);
        const response = await ctx.remote.commands.execute(sessionId, line, []);
        if (!response || response.ok !== true) {
          const error = response && response.error;
          throw new Error(error ? String(error.code) + ': ' + String(error.message) : 'command execution failed');
        }
        if (response.value === undefined) throw new Error('command not available');
        const result = response.value.result;
        if (!result || result.kind === 'error') throw new Error((result && result.text) || 'operation failed');
        return result;
      };

      const openSession = (leadSessionId, memberId) => {
        try {
          if (memberId === leadSessionId) {
            ctx.uiWorkspace.openSession(leadSessionId);
            return;
          }
          // 点成员的「会话」应进入该成员的「对话」（单聊）；否则 DSH 可能沿用当前「团队」页签。
          try { preferConversationView(memberId, 'chat'); } catch (error) { /* ignore */ }
          ctx.uiWorkspace.openSession({ parentSessionId: leadSessionId, childSessionId: memberId, mode: 'continuable' });
          try { selectChatTabWhenReady(); } catch (error) { /* ignore */ }
        } catch (error) {
          /* navigation failure must not break the view */
        }
      };

      const loadCatalog = async () => {
        const response = await ctx.remote.session.modelCatalog();
        if (!response || response.ok !== true) {
          const error = response && response.error;
          throw new Error(error ? String(error.code) + ': ' + String(error.message) : 'model catalog failed');
        }
        return response.value;
      };

      const startTeamFromHero = async (sessionId, workspaceId) => {
        if (typeof sessionId !== 'string' || sessionId.length === 0) throw new Error(tLabel('hero.noWorkspace'));
        if (typeof workspaceId !== 'string' || workspaceId.length === 0) throw new Error(tLabel('hero.noWorkspace'));
        // 复用当前空白会话并加入所选工作区（不新建另一个会话；不发送任何开场消息、不触发 lead 模型）。
        const bound = await ctx.remote.session.create({ workspaceId, sessionId });
        if (!bound || bound.ok !== true) {
          const error = bound && bound.error;
          throw new Error(error ? String(error.code) + ': ' + String(error.message) : 'session bind failed');
        }
        const boundId = bound.value && bound.value.sessionId;
        if (typeof boundId !== 'string' || boundId.length === 0) throw new Error('session bind failed');
        if (boundId !== sessionId) throw new Error('current blank session was not reused: ' + boundId);
        // 从 hero「团队」入口进入是明确的团队意图：直接开启团队讨论模式（普通新会话仍默认关）。
        await callTeam(sessionId, { op: 'mode', enabled: true });
        // 模式刚开启后清掉可能存在的“非团队”@ 缓存，确保后续按 group 处理。
        try { invalidateTeamMention(sessionId); } catch { /* ignore */ }
        // 让「团队」成为该空白会话的一等活动视图：注册 conversation view target 并激活 team 视图
        // （不依赖 lead turn；DSH 只会因 turn/start 解除空白，团队页改为以视图活动计入会话活动）。
        try { prepareTeamViewSelection(sessionId); } catch { /* best effort */ }
        ctx.uiWorkspace.openSession(sessionId);
        try { ensureTeamViewActive(sessionId); } catch { /* best effort */ }
        // DSH 没有暴露 setView；视图偏好只在 store 首次创建时读取，而当前空白会话的 store 已存在（view=null）。
        // 因此在视图目标激活、页签出现后，用一次内置页签点击（等价用户点「团队」）完成选中并写入偏好。
        try { selectTeamTabWhenReady(); } catch { /* best effort */ }
        return sessionId;
      };

      // 客户端团队状态桥：TeamView 挂载时记录当前团队 lead / 模式 / 成员名单，供输入提交拦截使用。
      // activeLead：团队页所属的 lead 会话（从成员会话查看父团队时是父 lead）；
      // activeSessionId：当前挂载团队页的会话（可能是 lead，也可能是正在查看父团队页的成员会话）。
      // activeMode：当前团队页会话是否已开启团队讨论模式；false 时团队页发送会被明确拒绝（不落到 lead）。
      const bridge = { activeLead: null, activeSessionId: null, activeMode: false, knownLeads: new Map() };

      // 控制消息通道：把群聊/控制指令包成 [[dsh-team-discussion]]{json} 经 session/prompt 发送。
      // Host 在 lead 的 send 处拦截（不写 inbox/turn/会话日志/命令审计；pre-step 兜底）。
      const sendGroupControl = async (sessionId, text, leadFallback) => {
        let clientTimeZone = 'UTC';
        try { clientTimeZone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'; } catch { /* keep UTC */ }
        const requestId = typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
          ? crypto.randomUUID()
          : 'team-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10);
        const payload = { op: 'group', text, ...(leadFallback === true ? { leadFallback: true } : {}) };
        const response = await ctx.remote.session.prompt({
          requestId,
          sessionId,
          mode: 'queue',
          content: [{ type: 'text', text: '[[dsh-team-discussion]]' + JSON.stringify(payload) }],
          clientTimeZone,
        });
        if (!response || response.ok !== true) {
          const error = response && response.error;
          throw new Error(error ? String(error.code) + ': ' + String(error.message) : '群聊发送失败');
        }
      };

      // 客户端拦截「发送」（惰性安装：不硬注入 conversation 服务；服务缺失时团队页仍可用，仅输入框退回原生发送）：
      //  - 团队页输入框（有成员时）的普通消息 → 群聊控制消息（无 lead 参与）；
      //  - 已知团队会话在「对话」里的 @... → 群聊控制消息（leadFallback：匹配不到成员时 Host 还原成普通消息给 lead）；
      //  - 团队页带附件 → 明确报错（不落到 lead）；其余情况走原生发送。
      // @ 的匹配只在 Host 做一份（parseGroupUserText），客户端不再重复解析。
      let sendBridgeInstalled = false;
      let sendBridgeService = null;
      let sendBridgeOriginal = null;
      let sendBridgeWrapper = null;
      const installSendBridge = (provided) => {
        if (sendBridgeInstalled) return true;
        try {
          let conversationService = provided;
          if (conversationService === undefined || conversationService === null) {
            try { conversationService = ctx.conversation; } catch { conversationService = undefined; }
          }
          if (conversationService === undefined || conversationService === null) {
            try { if (ctx.root && typeof ctx.root.get === 'function') conversationService = ctx.root.get('conversation'); } catch { conversationService = undefined; }
          }
          if (conversationService === undefined || conversationService === null) {
            try { if (typeof ctx.get === 'function') conversationService = ctx.get('conversation'); } catch { conversationService = undefined; }
          }
          if (conversationService === undefined || conversationService === null || typeof conversationService.sendSession !== 'function') return false;
          // 清理旧插件实例遗留的包装（热更新/禁用后重新启用）：若当前方法仍是旧包装，还原到旧 original，避免新插件复用旧闭包/旧 bridge。
          const legacy = conversationService.__dshTeamSendPatch;
          if (legacy && typeof legacy === 'object') {
            if (conversationService.sendSession === legacy.wrapper && typeof legacy.original === 'function') {
              conversationService.sendSession = legacy.original;
            }
            try { delete conversationService.__dshTeamSendPatch; } catch (error) { conversationService.__dshTeamSendPatch = undefined; }
          }
          try { delete conversationService.__teamGroupSendPatched; } catch (error) { /* ignore */ }
          const originalSendSession = conversationService.sendSession;
          const wrapper = async function (session, text, attachmentIds, mode, signal) {
            const activeSessionId = bridge.activeSessionId;
            const sessionId = session !== undefined && session !== null && typeof session.sessionId === 'string' ? session.sessionId : undefined;
            const raw = typeof text === 'string' ? text.trim() : '';
            const hasAttachments = Array.isArray(attachmentIds) && attachmentIds.length > 0;
            if (sessionId !== undefined && activeSessionId === sessionId) {
              // 团队页输入框（含从成员会话查看父团队页的情况）：只有显式开启团队讨论模式才走群聊；
              // 目标始终是 activeLead（父团队 lead），而不是当前成员会话，避免发到子模型。
              if (bridge.activeMode !== true) throw new Error(tLabel('mode.sendBlocked'));
              if (hasAttachments) throw new Error('团队群聊暂不支持图片/文件附件；请切换到「对话」发送，或只发文字。');
              const targetLead = typeof bridge.activeLead === 'string' && bridge.activeLead.length > 0 ? bridge.activeLead : sessionId;
              if (raw.length > 0) { await sendGroupControl(targetLead, raw, false); return { kind: 'success' }; }
              return originalSendSession.call(this, session, text, attachmentIds, mode, signal);
            }
            if (sessionId !== undefined && !hasAttachments && raw.length > 0 && raw.startsWith('@')) {
              // 对话里的 @：以实时 projections 为准（fresh 跳过 2.5s 缓存）；不再信任 knownLeads 快速路径，避免模式关闭后仍发控制消息。
              let state = null;
              try { state = await teamMentionState(sessionId, undefined, { fresh: true }); } catch (error) { state = null; }
              if (state !== null && state.group === true && Array.isArray(state.names) && state.names.length > 0) {
                await sendGroupControl(sessionId, raw, true);
                return { kind: 'success' };
              }
            }
            return originalSendSession.call(this, session, text, attachmentIds, mode, signal);
          };
          conversationService.sendSession = wrapper;
          try {
            conversationService.__dshTeamSendPatch = { original: originalSendSession, wrapper };
          } catch (error) {
            conversationService.__teamGroupSendPatched = true;
          }
          sendBridgeService = conversationService;
          sendBridgeOriginal = originalSendSession;
          sendBridgeWrapper = wrapper;
          sendBridgeInstalled = true;
          return true;
        } catch (error) { return false; }
      };
      installSendBridge();
      // 可选注入 conversation（不硬依赖）：服务可用时再装一次；服务缺失/改名时团队页仍可用，仅输入框退回原生发送。
      try {
        if (typeof ctx.inject === 'function') {
          ctx.inject(['conversation'], (scope) => {
            try {
              const conv = scope && scope.conversation !== undefined ? scope.conversation : (scope && typeof scope.get === 'function' ? scope.get('conversation') : undefined);
              installSendBridge(conv);
            } catch (error) { /* ignore */ }
          });
        }
      } catch (error) { /* ignore */ }
      // ── 输入框 @ 菜单：团队会话只列本会话（lead 会话）的团队成员 ──────────────────────────
      // 背景：DSH 原生 @ 引用菜单（ui-reference）会列出「文件与文件夹 + 当前会话子智能体 + 工作区所有会话」，
      // 在团队会话里既混入其他会话/子智能体，又与群聊 @ 语义冲突（选中插入的是 @[标题](dsh-session:…) 引用）。
      // 这里仅在“已开启团队讨论模式”（teamTimeline.mode === 'group'）的 lead 会话接管 @ 菜单：
      // 只列本会话成员（按成员栏顺序），选中插入纯文本 `@成员名 `，交给 Host 现有 @ 解析；
      // 未开启模式/普通会话（含成员自己的会话）保持 DSH 原生 @（文件/会话引用）不变。
      const TEAM_MENTION_SOURCE = 'team-members';
      const MENTION_CACHE_TTL_MS = 2500;
      const mentionCache = new Map(); // sessionId -> { names: string[] | null, muted: string[], at }
      const invalidateTeamMention = (sessionId) => {
        try {
          if (typeof sessionId === 'string') mentionCache.delete(sessionId);
          else mentionCache.clear();
        } catch { /* ignore */ }
      };
      // 插件卸载/重新加载：恢复被我们包装的 conversation.sendSession 原方法，并清理发送桥/缓存；
      // 否则禁用插件后包装仍生效，或重新启用时复用旧 closure（旧 bridge/旧成员缓存）。
      try {
        if (typeof ctx.effect === 'function') {
          ctx.effect(() => () => {
            try {
              if (sendBridgeService !== null && sendBridgeWrapper !== null && sendBridgeService.sendSession === sendBridgeWrapper) {
                if (typeof sendBridgeOriginal === 'function') sendBridgeService.sendSession = sendBridgeOriginal;
              }
            } catch { /* ignore */ }
            try {
              if (sendBridgeService !== null) {
                const marker = sendBridgeService.__dshTeamSendPatch;
                if (marker && marker.wrapper === sendBridgeWrapper) {
                  try { delete sendBridgeService.__dshTeamSendPatch; } catch { sendBridgeService.__dshTeamSendPatch = undefined; }
                }
                try { delete sendBridgeService.__teamGroupSendPatched; } catch { /* ignore */ }
              }
            } catch { /* ignore */ }
            sendBridgeService = null;
            sendBridgeOriginal = null;
            sendBridgeWrapper = null;
            sendBridgeInstalled = false;
            try { bridge.activeSessionId = null; bridge.activeLead = null; bridge.activeMode = false; bridge.knownLeads.clear(); } catch { /* ignore */ }
            try { invalidateTeamMention(); } catch { /* ignore */ }
          }, 'team-discussion: send bridge');
        }
      } catch { /* ignore */ }
      // @ 菜单取数：如果当前团队页是从成员会话打开的（activeSessionId 是成员会话），
      // 成员名单/禁言状态必须取父团队 lead，而不是成员会话自身（否则 @ 菜单为空或退回原生引用）。
      const mentionTargetId = (sessionId) => {
        try {
          if (typeof sessionId !== 'string' || sessionId.length === 0) return sessionId;
          if (bridge.activeSessionId === sessionId && typeof bridge.activeLead === 'string' && bridge.activeLead.length > 0) return bridge.activeLead;
        } catch (error) { /* ignore */ }
        return sessionId;
      };
      const teamMentionState = async (sessionId, signal, options) => {
        if (typeof sessionId !== 'string' || sessionId.length === 0) return null;
        const fresh = Boolean(options && options.fresh === true);
        const cached = mentionCache.get(sessionId);
        if (!fresh && cached !== undefined && Date.now() - cached.at < MENTION_CACHE_TTL_MS) return cached;
        const fetchRecord = async () => {
          try {
            const remoteSession = ctx.remote && ctx.remote.session;
            if (remoteSession && typeof remoteSession.projections === 'function') {
              const response = await remoteSession.projections({ sessionId }, signal);
              if (response && response.ok === true && response.value && typeof response.value === 'object') {
                const value = response.value;
                const values = value.values && typeof value.values === 'object' ? value.values : undefined;
                const team = values ? values.agentTeam : undefined;
                const members = team && Array.isArray(team.members) ? team.members : undefined;
                if (members !== undefined) {
                  // 只认“当前会话就是 lead 的会话，且显式开启了团队讨论模式”；未开启/成员自己的会话不接管（保持原生 @）。
                  const leadMember = members.find((member) => member && member.role === 'lead');
                  const timeline = values.teamTimeline;
                  const inGroupMode = timeline !== undefined && timeline !== null && timeline.mode === 'group';
                  if (leadMember !== undefined && leadMember.id === sessionId && inGroupMode) {
                    const teammates = members.filter((member) => member
                      && member.role === 'teammate'
                      && typeof member.name === 'string' && member.name.length > 0
                      && member.phase !== 'failed' && member.phase !== 'provisioning');
                    const order = timeline && Array.isArray(timeline.order) ? timeline.order : [];
                    const rank = new Map(order.map((name, index) => [name, index]));
                    const names = teammates.map((member, index) => ({ name: member.name, index })).sort((a, b) => {
                      const ra = rank.has(a.name) ? rank.get(a.name) : Number.MAX_SAFE_INTEGER;
                      const rb = rank.has(b.name) ? rank.get(b.name) : Number.MAX_SAFE_INTEGER;
                      return (ra - rb) || (a.index - b.index);
                    }).map((entry) => entry.name);
                    const muted = timeline && Array.isArray(timeline.muted) ? timeline.muted.filter((name) => typeof name === 'string') : [];
                    // 用实时结果刷新团队成员缓存（@ 菜单兜底；发送路径仍以本次 fresh 结果为准）。
                    try { bridge.knownLeads.set(sessionId, names.slice()); } catch (error) { /* ignore */ }
                    // 团队讨论模式下即使还没有成员也返回 names: []（@ 菜单为空，原生 @ 不混入）。
                    return { names, muted, at: Date.now(), group: true, memberCount: names.length };
                  }
                  return { names: null, muted: [], at: Date.now(), group: false, memberCount: 0 };
                }
              }
            }
          } catch (error) { /* fall through */ }
          return null;
        };
        let record = null;
        if (fresh) {
          record = await fetchRecord();
        } else {
          // @ 菜单：优先实时投影，但最多等 600ms；超时/失败/空结果时回退到 TeamView 缓存的成员名，
          // 避免一次慢/失败的 RPC 或投影竞态让 @ 菜单偶尔不出现（发送路径 fresh 直接等待实时结果）。
          let timer = null;
          const timeout = new Promise((resolve) => { timer = setTimeout(() => resolve(null), 600); });
          try { record = await Promise.race([fetchRecord(), timeout]); } finally { if (timer !== null) clearTimeout(timer); }
          const known = bridge.knownLeads.get(sessionId);
          if (Array.isArray(known) && known.length > 0 && (record === null || (Array.isArray(record.names) && record.names.length === 0))) {
            record = {
              names: known.slice(),
              muted: record && Array.isArray(record.muted) ? record.muted : [],
              at: Date.now(),
              group: true,
              memberCount: known.length,
            };
          }
        }
        if (record === null) {
          // 读取失败/非团队：短暂缓存空结果（约 300ms 后允许重试），不阻塞输入。
          record = { names: null, muted: [], at: Date.now() - (MENTION_CACHE_TTL_MS - 300), group: false, memberCount: 0 };
        }
        mentionCache.set(sessionId, record);
        // 防止一直访问新会话时缓存无限增长（简单按插入顺序淘汰最早的）。
        if (mentionCache.size > 200) {
          const oldest = mentionCache.keys().next().value;
          if (oldest !== undefined) mentionCache.delete(oldest);
        }
        return record;
      };
      const teamMentionSource = {
        trigger: '@',
        name: TEAM_MENTION_SOURCE,
        order: -100,
        showGroupTitle: false,
        async candidates(session, request) {
          try { ensureTeamMentionSetup(); } catch (error) { /* ignore */ }
          const state = await teamMentionState(mentionTargetId(session && session.sessionId), request && request.signal);
          if (state === null || state.names === null) return [];
          const query = String(request && request.query !== undefined ? request.query : '').trim().toLowerCase();
          const mutedSet = new Set(state.muted);
          const section = tLabel('mention.section');
          const mutedNote = tLabel('mention.muted');
          return state.names
            .filter((name) => query.length === 0 || name.toLowerCase().includes(query))
            .map((name) => ({
              name,
              icon: 'session',
              section,
              ...(mutedSet.has(name) ? { description: mutedNote } : {}),
              value: JSON.stringify({ kind: 'team-member', name }),
            }));
        },
        onPick({ candidate }) {
          try {
            const parsed = JSON.parse(candidate && typeof candidate.value === 'string' ? candidate.value : '');
            if (parsed && parsed.kind === 'team-member' && typeof parsed.name === 'string' && parsed.name.length > 0) {
              return { text: '@' + parsed.name + ' ' };
            }
          } catch (error) { /* ignore */ }
          return undefined;
        },
      };
      let inputTriggersService = null;
      let mentionSourceDispose = null;
      let patchedReferenceSource = null; // { source, original }：插件卸载时恢复内置 reference 源的 candidates
      const referencePatchToken = {}; // 本插件实例的补丁所有权，避免热重载后旧实例的补丁/清理互相覆盖
      const mentionRetryTimers = [];
      let mentionSetupScheduled = false;
      const resolveInputTriggers = () => {
        if (inputTriggersService !== null) return inputTriggersService;
        try { if (typeof ctx.get === 'function') { const found = ctx.get('inputTriggers'); if (found) inputTriggersService = found; } } catch (error) { /* ignore */ }
        if (inputTriggersService === null) {
          try { if (ctx.root && typeof ctx.root.get === 'function') { const found = ctx.root.get('inputTriggers'); if (found) inputTriggersService = found; } } catch (error) { /* ignore */ }
        }
        return inputTriggersService;
      };
      // 团队会话里让原生 @ 引用菜单（文件/其他会话/其他子智能体）不再出项；非团队会话原样透传。
      const patchReferenceSource = () => {
        try {
          const service = resolveInputTriggers();
          const sources = service && service.live && Array.isArray(service.live.sources) ? service.live.sources : undefined;
          if (sources === undefined) return false;
          const ref = sources.find((source) => source && source.trigger === '@' && source.name === 'reference');
          if (ref === undefined) return false;
          if (ref.__teamMembersPatched === true) {
            if (ref.__teamMembersPatchedBy === referencePatchToken) return true;
            // 旧插件实例遗留的补丁：尽量恢复原始 candidates 后由本实例重新包装（热更新/重载时避免旧闭包失效）。
            if (typeof ref.__teamMembersOriginal === 'function') ref.candidates = ref.__teamMembersOriginal;
            try {
              delete ref.__teamMembersPatched;
              delete ref.__teamMembersPatchedBy;
              delete ref.__teamMembersOriginal;
            } catch (error) { /* ignore */ }
          }
          if (typeof ref.candidates !== 'function') return false;
          const original = ref.candidates;
          ref.candidates = async function (session, request) {
            try {
              const state = await teamMentionState(mentionTargetId(session && session.sessionId), request && request.signal);
              if (state !== null && state.names !== null) return [];
            } catch (error) { /* 读取失败 → 保持原生菜单 */ }
            return original.call(ref, session, request);
          };
          ref.__teamMembersPatched = true;
          ref.__teamMembersPatchedBy = referencePatchToken;
          ref.__teamMembersOriginal = original;
          patchedReferenceSource = { source: ref, original };
          return true;
        } catch (error) { return false; }
      };
      const installTeamMentionSource = () => {
        const service = resolveInputTriggers();
        if (service === null || typeof service.registerSource !== 'function') return false;
        patchReferenceSource();
        if (mentionSourceDispose === null) {
          try {
            const exists = service.live && Array.isArray(service.live.sources)
              && service.live.sources.some((source) => source && source.trigger === '@' && source.name === TEAM_MENTION_SOURCE);
            if (!exists) mentionSourceDispose = service.registerSource(teamMentionSource);
          } catch (error) { /* 已注册或服务未就绪：稍后重试 */ }
        }
        return mentionSourceDispose !== null;
      };
      const ensureTeamMentionSetup = () => {
        let ready = false;
        try { ready = installTeamMentionSource() && patchReferenceSource(); } catch (error) { ready = false; }
        if (!ready && !mentionSetupScheduled) {
          mentionSetupScheduled = true;
          // inputTriggers / ui-reference 可能晚于本插件就绪：稍后重试几次（不阻塞输入）。
          [250, 1000, 3000].forEach((delay) => {
            try {
              mentionRetryTimers.push(setTimeout(() => {
                try { installTeamMentionSource(); patchReferenceSource(); } catch (error) { /* ignore */ }
              }, delay));
            } catch (error) { /* ignore */ }
          });
        }
        return ready;
      };
      ensureTeamMentionSetup();
      try {
        if (typeof ctx.inject === 'function') {
          ctx.inject(['inputTriggers'], (scope) => {
            try {
              const service = scope && scope.inputTriggers !== undefined ? scope.inputTriggers : (scope && typeof scope.get === 'function' ? scope.get('inputTriggers') : undefined);
              if (service) { inputTriggersService = service; installTeamMentionSource(); patchReferenceSource(); }
            } catch (error) { /* ignore */ }
          });
        }
      } catch (error) { /* ignore */ }
      try {
        if (typeof ctx.effect === 'function') {
          ctx.effect(() => () => {
            try { if (typeof mentionSourceDispose === 'function') mentionSourceDispose(); } catch (error) { /* ignore */ }
            // 恢复内置 reference 源的 candidates（避免插件卸载后团队会话 @ 菜单变空 / 原生 @ 被持续抑制）。
            try {
              if (patchedReferenceSource !== null) {
                const patched = patchedReferenceSource;
                patchedReferenceSource = null;
                if (patched.source && patched.source.__teamMembersPatched === true && patched.source.__teamMembersPatchedBy === referencePatchToken) {
                  patched.source.candidates = patched.original;
                  try {
                    delete patched.source.__teamMembersPatched;
                    delete patched.source.__teamMembersPatchedBy;
                    delete patched.source.__teamMembersOriginal;
                  } catch (error) { patched.source.__teamMembersPatched = false; }
                }
              }
            } catch (error) { /* ignore */ }
            for (const timer of mentionRetryTimers) { try { clearTimeout(timer); } catch (error) { /* ignore */ } }
          }, 'team-discussion: @ menu');
        }
      } catch (error) { /* ignore */ }
      // ── 让「团队」成为会话的一等活动视图（解决空白新会话开局，不伪造 lead 回合）──────────────
      // DSH 的会话空白判定（sessionListMetadata.blank）只在 turn/start 时翻转；团队会话在 lead 从未发言时
      // 会被当成空白，只显示 hero、不渲染对话视图。之前用“假开场白 + 新建会话 + 先写视图偏好”绕过，
      // 现在改为：注册一个 conversation view target（isActive=true），只在团队讨论模式会话里激活它，
      // 由 view id 选中团队页；这样空白团队会话也能正常显示团队页，且不产生任何 lead turn/模型调用。
      const TEAM_VIEW_TARGET = 'team'; // 与 conversation.view slot id 一致（DSH 用 view id 激活 target）
      let uiConversationService = null;
      let uiWorkspaceService = null;
      let teamTargetDispose = null;
      let teamTargetRegistered = false;
      let selectionUnsubscribe = null;
      const teamViewRetryTimers = [];
      const teamViewTimers = new Set();
      let teamViewActivationToken = 0;
      let teamViewSetupScheduled = false;
      const resolveUiConversation = () => {
        if (uiConversationService !== null) return uiConversationService;
        try { if (ctx.uiConversation) uiConversationService = ctx.uiConversation; } catch (error) { /* ignore */ }
        if (uiConversationService === null) {
          try { if (typeof ctx.get === 'function') { const found = ctx.get('uiConversation'); if (found) uiConversationService = found; } } catch (error) { /* ignore */ }
        }
        if (uiConversationService === null) {
          try { if (ctx.root && typeof ctx.root.get === 'function') { const found = ctx.root.get('uiConversation'); if (found) uiConversationService = found; } } catch (error) { /* ignore */ }
        }
        return uiConversationService;
      };
      const resolveUiWorkspace = () => {
        if (uiWorkspaceService !== null) return uiWorkspaceService;
        try { if (ctx.uiWorkspace) uiWorkspaceService = ctx.uiWorkspace; } catch (error) { /* ignore */ }
        if (uiWorkspaceService === null) {
          try { if (typeof ctx.get === 'function') { const found = ctx.get('uiWorkspace'); if (found) uiWorkspaceService = found; } } catch (error) { /* ignore */ }
        }
        if (uiWorkspaceService === null) {
          try { if (ctx.root && typeof ctx.root.get === 'function') { const found = ctx.root.get('uiWorkspace'); if (found) uiWorkspaceService = found; } } catch (error) { /* ignore */ }
        }
        return uiWorkspaceService;
      };
      const registerTeamActivityTarget = () => {
        if (teamTargetRegistered) return true;
        const conv = resolveUiConversation();
        if (conv === null || !conv.views || typeof conv.views.register !== 'function') return false;
        try {
          teamTargetDispose = conv.views.register({
            target: TEAM_VIEW_TARGET,
            // 极简 snapshot builder：团队内容由 TeamView 直接读 projections，不参与 conversation 节点装配。
            create: () => ({
              replace: () => ({ teamView: true }),
              apply: () => ({ teamView: true }),
              publish() { /* no store */ },
            }),
            // 只在团队讨论模式会话里被激活；激活即视为会话有活动（空白新会话也显示对话视图/团队页）。
            isActive: () => true,
          });
          teamTargetRegistered = true;
        } catch (error) {
          try { console.warn('[dsh-team-discussion] team activity view target registration failed:', error); } catch { /* ignore */ }
        }
        return teamTargetRegistered;
      };
      // 写入 DSH 内置的会话视图偏好（dsh.conversation.<sessionId>.view）——DSH 没有公开的 setter，
      // 这与内置点击视图标签时持久化的格式一致；保留既有草稿字段。
      const preferConversationView = (sessionId, view) => {
        try {
          const key = 'dsh.conversation.' + sessionId;
          let stored = null;
          try { const raw = localStorage.getItem(key); if (raw !== null) stored = JSON.parse(raw); } catch (error) { stored = null; }
          if (stored === null || typeof stored !== 'object') stored = { draft: { text: '', references: [] } };
          stored.view = view;
          stored.viewRequest = null;
          localStorage.setItem(key, JSON.stringify(stored));
          return true;
        } catch (error) { return false; }
      };
      // 读取当前会话模式；仅 group 会话激活 team 视图目标（不改当前视图，只让会话被计为 active）。
      const ensureTeamViewActive = async (sessionId) => {
        if (typeof sessionId !== 'string' || sessionId.length === 0) return false;
        try {
          const state = await teamMentionState(sessionId);
          if (state === null || state.group !== true) return false;
          const conv = resolveUiConversation();
          if (conv === null || typeof conv.binding !== 'function') return false;
          let binding;
          try { binding = conv.binding(sessionId); } catch (error) { return false; }
          if (binding && typeof binding.activate === 'function') {
            binding.activate(TEAM_VIEW_TARGET);
            return true;
          }
        } catch (error) { /* ignore */ }
        return false;
      };
      const scheduleTeamViewActivation = (sessionId) => {
        const token = ++teamViewActivationToken;
        let done = false;
        const attempt = async (delay) => {
          const timer = setTimeout(async () => {
            teamViewTimers.delete(timer);
            if (done || token !== teamViewActivationToken) return;
            const ok = await ensureTeamViewActive(sessionId);
            if (ok) done = true;
          }, delay);
          teamViewTimers.add(timer);
        };
        for (const delay of [0, 300, 900, 2200]) attempt(delay);
      };
      const installTeamViewActivity = () => {
        registerTeamActivityTarget();
        if (selectionUnsubscribe !== null) return true;
        const ws = resolveUiWorkspace();
        const selection = ws && ws.selection;
        if (!selection || typeof selection.subscribe !== 'function') return false;
        try {
          const onChange = () => {
            let sessionId;
            try { const snapshot = selection.getSnapshot(); sessionId = snapshot && snapshot.sessionId; } catch (error) { sessionId = undefined; }
            if (typeof sessionId === 'string' && sessionId.length > 0) scheduleTeamViewActivation(sessionId);
          };
          selectionUnsubscribe = selection.subscribe(onChange);
          onChange();
          return true;
        } catch (error) {
          selectionUnsubscribe = null;
          return false;
        }
      };
      // hero 入口：先注册/激活 team target，再写入团队视图偏好；打开后 selection 订阅会再兜底激活。
      const prepareTeamViewSelection = (sessionId) => {
        try { installTeamViewActivity(); } catch (error) { /* ignore */ }
        try { preferConversationView(sessionId, TEAM_VIEW_TARGET); } catch (error) { /* ignore */ }
      };
      // 兜底选中团队页签：DSH 仍未把 selectView 暴露给插件；页签出现后点一次内置「团队」页签，
      // 由内置 selectView 完成 activateView + store.setView + 持久化（等价用户点击；已是团队则跳过）。
      let teamTabClickToken = 0;
      const selectTeamTabWhenReady = () => {
        const token = ++teamTabClickToken;
        const label = tLabel('view.label');
        let clicked = false;
        let done = false;
        const attempt = () => {
          if (done || token !== teamTabClickToken) return;
          try {
            const tabs = [...document.querySelectorAll('[role=tab]')];
            const tab = tabs.find((el) => (el.innerText || '').trim() === label);
            if (tab === undefined) return;
            if (tab.getAttribute('aria-selected') === 'true') { done = true; return; }
            if (!clicked) { clicked = true; tab.click(); return; }
            // 已点过一次仍未选中：如果另一个视图页签已被选中，说明用户已主动切走（或切换已完成），不再把用户抢回团队页；
            // 否则视为页签尚未就绪，再点一次（有限重试兜底）。
            const otherSelected = tabs.some((el) => el !== tab && el.getAttribute('aria-selected') === 'true');
            if (otherSelected) { done = true; return; }
            tab.click();
          } catch (error) { /* ignore */ }
        };
        for (const delay of [80, 220, 500, 1000, 1800]) {
          try {
            const timer = setTimeout(() => { teamViewTimers.delete(timer); attempt(); }, delay);
            teamViewTimers.add(timer);
          } catch (error) { /* ignore */ }
        }
      };
      // 从团队成员行点「会话」时兜底选中「对话」页签：DSH 在切换成员会话时可能沿用上一个会话的「团队」视图。
      let chatTabClickToken = 0;
      const selectChatTabWhenReady = () => {
        const token = ++chatTabClickToken;
        const label = tLabel('view.chat');
        let clicked = false;
        let done = false;
        const attempt = () => {
          if (done || token !== chatTabClickToken) return;
          try {
            const tabs = [...document.querySelectorAll('[role=tab]')];
            const tab = tabs.find((el) => (el.innerText || '').trim() === label);
            if (tab === undefined) return;
            if (tab.getAttribute('aria-selected') === 'true') { done = true; return; }
            if (!clicked) { clicked = true; tab.click(); return; }
            // 已点过一次仍未选中：若别的页签已被选中（用户切走/切换完成），不再抢回；否则再点一次兜底。
            const otherSelected = tabs.some((el) => el !== tab && el.getAttribute('aria-selected') === 'true');
            if (otherSelected) { done = true; return; }
            tab.click();
          } catch (error) { /* ignore */ }
        };
        for (const delay of [80, 220, 500, 1000, 1800]) {
          try {
            const timer = setTimeout(() => { teamViewTimers.delete(timer); attempt(); }, delay);
            teamViewTimers.add(timer);
          } catch (error) { /* ignore */ }
        }
      };
      // ── 左侧栏「团队会话」入口：扫描团队讨论模式开启的会话（含侧边栏隐藏的空白团队会话），点击进入团队视图 ──
      const TEAM_SESSIONS_PANEL = 'team-sessions';
      // 归档集合来自内置工作区 store 的 archivedSessionIds（与侧边栏过滤同一来源）；归档会话不进团队会话面板。
      const resolveWorkspacesService = () => {
        try { if (ctx.uiWorkspace && ctx.uiWorkspace.workspaces) return ctx.uiWorkspace.workspaces; } catch (error) { /* ignore */ }
        try { if (typeof ctx.get === 'function') { const found = ctx.get('workspaces'); if (found) return found; } } catch (error) { /* ignore */ }
        try { if (ctx.root && typeof ctx.root.get === 'function') { const found = ctx.root.get('workspaces'); if (found) return found; } } catch (error) { /* ignore */ }
        return null;
      };
      const archivedSessionIdSet = () => {
        const set = new Set();
        try {
          const ws = resolveWorkspacesService();
          const list = ws && ws.list && typeof ws.list.getSnapshot === 'function' ? ws.list.getSnapshot() : null;
          const ids = list && Array.isArray(list.archivedSessionIds) ? list.archivedSessionIds : [];
          for (const id of ids) if (typeof id === 'string' && id.length > 0) set.add(id);
        } catch (error) { /* ignore */ }
        return set;
      };
      const archivedSessionKey = () => {
        try { return [...archivedSessionIdSet()].sort().join('\u0000'); } catch (error) { return ''; }
      };
      const sessionIdSetKey = () => {
        try {
          const snapshot = ctx.sessions && ctx.sessions.list && typeof ctx.sessions.list.getSnapshot === 'function' ? ctx.sessions.list.getSnapshot() : null;
          let ids = [];
          if (snapshot && Array.isArray(snapshot.items)) ids = snapshot.items.map((item) => (item && (item.sessionId || item.id)) || '');
          else if (snapshot && snapshot.byId && typeof snapshot.byId === 'object') ids = Object.keys(snapshot.byId);
          return ids.filter((v) => typeof v === 'string' && v.length > 0).sort().join('\u0000');
        } catch (error) { return ''; }
      };
      // 面板监听：归档集合变化（归档/取消归档）或会话 id 集合变化（列表刚加载/新增会话）时通知重扫；
      // 只看集合键，不在运行状态/时间等高频变化时反复重扫。
      const watchTeamSessions = (onChange) => {
        if (typeof onChange !== 'function') return () => {};
        let lastArchived = archivedSessionKey();
        let lastIds = sessionIdSetKey();
        const stops = [];
        const fire = () => {
          const archived = archivedSessionKey();
          const ids = sessionIdSetKey();
          if (archived === lastArchived && ids === lastIds) return;
          lastArchived = archived;
          lastIds = ids;
          try { onChange(); } catch (error) { /* ignore */ }
        };
        try {
          const ws = resolveWorkspacesService();
          const list = ws && ws.list;
          if (list && typeof list.subscribe === 'function') stops.push(list.subscribe(fire));
        } catch (error) { /* ignore */ }
        try {
          const sessionsStore = ctx.sessions && ctx.sessions.list;
          if (sessionsStore && typeof sessionsStore.subscribe === 'function') stops.push(sessionsStore.subscribe(fire));
        } catch (error) { /* ignore */ }
        return () => {
          for (const stop of stops) {
            try { if (typeof stop === 'function') stop(); } catch (error) { /* ignore */ }
          }
        };
      };
      const mapLimit = async (input, limit, worker) => {
        const list = Array.isArray(input) ? input : [];
        const output = new Array(list.length);
        let cursor = 0;
        const run = async () => {
          while (true) {
            const index = cursor;
            cursor += 1;
            if (index >= list.length) return;
            output[index] = await worker(list[index], index);
          }
        };
        await Promise.all(Array.from({ length: Math.min(Math.max(1, limit), list.length || 1) }, () => run()));
        return output;
      };
      const scanTeamSessions = async () => {
        let snapshot = null;
        try {
          snapshot = ctx.sessions && ctx.sessions.list && typeof ctx.sessions.list.getSnapshot === 'function'
            ? ctx.sessions.list.getSnapshot()
            : null;
        } catch (error) { snapshot = null; }
        // ctx.sessions.list 的 snapshot 在不同路径下可能是 {items} 或 {ids, byId}；都兼容。
        const rawItems = snapshot && Array.isArray(snapshot.items) && snapshot.items.length > 0
          ? snapshot.items
          : (snapshot && snapshot.byId && typeof snapshot.byId === 'object'
              ? Object.values(snapshot.byId)
              : (snapshot && Array.isArray(snapshot.items) ? snapshot.items : []));
        const sessionIdOf = (item) => (item && typeof item.sessionId === 'string' && item.sessionId.length > 0
          ? item.sessionId
          : (item && typeof item.id === 'string' && item.id.length > 0 ? item.id : undefined));
        const archived = archivedSessionIdSet();
        const candidates = [];
        for (const item of rawItems) {
          if (!item) continue;
          const sessionId = sessionIdOf(item);
          if (sessionId === undefined) continue;
          if (archived.has(sessionId)) continue; // 归档会话不进入团队会话
          if (item.origin === 'subagent') continue;
          if (typeof item.parentSessionId === 'string' && item.parentSessionId.length > 0) continue;
          candidates.push(item);
        }
        const found = new Map();
        const unknown = [];
        for (const item of candidates) {
          const sessionId = sessionIdOf(item);
          const values = item.projectionValues;
          const team = values && typeof values === 'object' ? values.teamTimeline : undefined;
          if (team && typeof team === 'object') {
            if (team.mode === 'group') {
              const members = values.agentTeam && Array.isArray(values.agentTeam.members) ? values.agentTeam.members : [];
              const memberCount = members.filter((member) => member && member.role === 'teammate' && member.phase !== 'failed' && member.phase !== 'provisioning').length;
              found.set(sessionId, {
                id: sessionId,
                title: typeof item.title === 'string' ? item.title : '',
                updatedAt: typeof item.updatedAt === 'number' ? item.updatedAt : 0,
                blank: item.blank === true,
                memberCount,
              });
            }
          } else {
            unknown.push({ sessionId, item });
          }
        }
        // 冷会话（未加载 projections）：用只读 projections 判断是否 team 模式；并发 6，失败忽略。
        await mapLimit(unknown, 6, async (entry) => {
          try {
            const state = await teamMentionState(entry.sessionId);
            if (state !== null && state.group === true) {
              found.set(entry.sessionId, {
                id: entry.sessionId,
                title: typeof entry.item.title === 'string' ? entry.item.title : '',
                updatedAt: typeof entry.item.updatedAt === 'number' ? entry.item.updatedAt : 0,
                blank: entry.item.blank === true,
                memberCount: typeof state.memberCount === 'number' ? state.memberCount : (Array.isArray(state.names) ? state.names.length : 0),
              });
            }
          } catch (error) { /* skip */ }
        });
        return [...found.values()].sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
      };
      const openTeamSession = async (sessionId) => {
        if (typeof sessionId !== 'string' || sessionId.length === 0) throw new Error('invalid session');
        if (archivedSessionIdSet().has(sessionId)) throw new Error(tLabel('panel.archived'));
        // 点「团队会话」入口：切到团队页；复用 hero 的视图偏好 + 激活 + 页签点击兜底。
        try { installTeamViewActivity(); } catch (error) { /* ignore */ }
        try { invalidateTeamMention(sessionId); } catch (error) { /* ignore */ }
        try { preferConversationView(sessionId, TEAM_VIEW_TARGET); } catch (error) { /* ignore */ }
        ctx.uiWorkspace.openSession(sessionId);
        try { ensureTeamViewActive(sessionId); } catch (error) { /* ignore */ }
        try { selectTeamTabWhenReady(); } catch (error) { /* ignore */ }
        return sessionId;
      };
      // 归档指定团队会话（单个/多选/空白批量共用）：走内置 uiWorkspace.archiveSession（stopActivity: true）。
      // 只处理当前未归档的 id；当前会话排在最后（归档当前会清空主视图/关闭面板）；单个失败不中断后续。
      const archiveTeamSessions = async (ids) => {
        const targets = [];
        const seen = new Set();
        const archivedNow = archivedSessionIdSet();
        for (const id of Array.isArray(ids) ? ids : []) {
          if (typeof id !== 'string' || id.length === 0 || seen.has(id)) continue;
          if (archivedNow.has(id)) continue;
          seen.add(id);
          targets.push(id);
        }
        if (targets.length === 0) return { archived: 0, failed: [] };
        let currentSessionId;
        try {
          const ws = resolveUiWorkspace();
          currentSessionId = ws && ws.selection && typeof ws.selection.getSnapshot === 'function'
            ? (ws.selection.getSnapshot() || {}).sessionId
            : undefined;
        } catch (error) { currentSessionId = undefined; }
        targets.sort((a, b) => (a === currentSessionId ? 1 : 0) - (b === currentSessionId ? 1 : 0));
        const failed = [];
        let archived = 0;
        for (const id of targets) {
          try {
            if (!ctx.uiWorkspace || typeof ctx.uiWorkspace.archiveSession !== 'function') throw new Error('archive unavailable');
            await ctx.uiWorkspace.archiveSession(id, { stopActivity: true });
            archived += 1;
          } catch (error) {
            failed.push({ id, message: errorText(error) });
          }
        }
        return { archived, failed };
      };
      // 批量归档当前扫描到的空白（尚未发言）团队会话（保留给脚本/兼容；面板确认后走 archiveTeamSessions）。
      const archiveBlankTeamSessions = async () => {
        const all = await scanTeamSessions();
        return archiveTeamSessions((Array.isArray(all) ? all : []).filter((item) => item && item.blank === true).map((item) => item.id));
      };
      // 已归档且尚未发言的空白团队会话（DSH 的“已归档”界面不显示空白会话，团队会话面板单独提供恢复视图）。
      const scanArchivedBlankTeamSessions = async () => {
        let snapshot = null;
        try {
          snapshot = ctx.sessions && ctx.sessions.list && typeof ctx.sessions.list.getSnapshot === 'function'
            ? ctx.sessions.list.getSnapshot()
            : null;
        } catch (error) { snapshot = null; }
        const rawItems = snapshot && Array.isArray(snapshot.items) && snapshot.items.length > 0
          ? snapshot.items
          : (snapshot && snapshot.byId && typeof snapshot.byId === 'object'
              ? Object.values(snapshot.byId)
              : (snapshot && Array.isArray(snapshot.items) ? snapshot.items : []));
        const sessionIdOf = (item) => (item && typeof item.sessionId === 'string' && item.sessionId.length > 0
          ? item.sessionId
          : (item && typeof item.id === 'string' && item.id.length > 0 ? item.id : undefined));
        const archived = archivedSessionIdSet();
        const candidates = [];
        for (const item of rawItems) {
          if (!item || item.blank !== true) continue;
          const sessionId = sessionIdOf(item);
          if (sessionId === undefined || !archived.has(sessionId)) continue;
          if (item.origin === 'subagent') continue;
          if (typeof item.parentSessionId === 'string' && item.parentSessionId.length > 0) continue;
          candidates.push({ sessionId, item });
        }
        const found = new Map();
        const unknown = [];
        for (const entry of candidates) {
          const values = entry.item.projectionValues;
          const team = values && typeof values === 'object' ? values.teamTimeline : undefined;
          if (team && typeof team === 'object') {
            if (team.mode === 'group') {
              const members = values.agentTeam && Array.isArray(values.agentTeam.members) ? values.agentTeam.members : [];
              const memberCount = members.filter((member) => member && member.role === 'teammate' && member.phase !== 'failed' && member.phase !== 'provisioning').length;
              found.set(entry.sessionId, {
                id: entry.sessionId,
                title: typeof entry.item.title === 'string' ? entry.item.title : '',
                updatedAt: typeof entry.item.updatedAt === 'number' ? entry.item.updatedAt : 0,
                blank: true,
                memberCount,
              });
            }
          } else {
            unknown.push(entry);
          }
        }
        await mapLimit(unknown, 6, async (entry) => {
          try {
            const state = await teamMentionState(entry.sessionId);
            if (state !== null && state.group === true) {
              found.set(entry.sessionId, {
                id: entry.sessionId,
                title: typeof entry.item.title === 'string' ? entry.item.title : '',
                updatedAt: typeof entry.item.updatedAt === 'number' ? entry.item.updatedAt : 0,
                blank: true,
                memberCount: typeof state.memberCount === 'number' ? state.memberCount : (Array.isArray(state.names) ? state.names.length : 0),
              });
            }
          } catch (error) { /* skip */ }
        });
        return [...found.values()].sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
      };
      // 取消归档（恢复）指定空白团队会话：走内置 uiWorkspace.unarchiveSession。
      const unarchiveTeamSessions = async (ids) => {
        const targets = [];
        const seen = new Set();
        const archivedNow = archivedSessionIdSet();
        for (const id of Array.isArray(ids) ? ids : []) {
          if (typeof id !== 'string' || id.length === 0 || seen.has(id)) continue;
          if (!archivedNow.has(id)) continue;
          seen.add(id);
          targets.push(id);
        }
        if (targets.length === 0) return { restored: 0, failed: [] };
        const failed = [];
        let restored = 0;
        for (const id of targets) {
          try {
            if (!ctx.uiWorkspace || typeof ctx.uiWorkspace.unarchiveSession !== 'function') throw new Error('unarchive unavailable');
            await ctx.uiWorkspace.unarchiveSession(id);
            restored += 1;
          } catch (error) {
            failed.push({ id, message: errorText(error) });
          }
        }
        return { restored, failed };
      };
      // 团队视图的视图目标与 selection 订阅：apply 时若服务尚未就绪，稍后重试几次（不阻塞输入）。
      installTeamViewActivity();
      if (selectionUnsubscribe === null || !teamTargetRegistered) {
        teamViewSetupScheduled = true;
        [250, 1000, 3000].forEach((delay) => {
          try {
            teamViewRetryTimers.push(setTimeout(() => {
              try { registerTeamActivityTarget(); installTeamViewActivity(); } catch (error) { /* ignore */ }
            }, delay));
          } catch (error) { /* ignore */ }
        });
      }
      try {
        if (typeof ctx.inject === 'function') {
          ctx.inject(['uiConversation'], (scope) => {
            try {
              const service = scope && scope.uiConversation !== undefined ? scope.uiConversation : (scope && typeof scope.get === 'function' ? scope.get('uiConversation') : undefined);
              if (service) { uiConversationService = service; registerTeamActivityTarget(); }
            } catch (error) { /* ignore */ }
          });
          ctx.inject(['uiWorkspace'], (scope) => {
            try {
              const service = scope && scope.uiWorkspace !== undefined ? scope.uiWorkspace : (scope && typeof scope.get === 'function' ? scope.get('uiWorkspace') : undefined);
              if (service) { uiWorkspaceService = service; installTeamViewActivity(); }
            } catch (error) { /* ignore */ }
          });
        }
      } catch (error) { /* ignore */ }
      try {
        if (typeof ctx.effect === 'function') {
          ctx.effect(() => () => {
            teamViewActivationToken += 1;
            chatTabClickToken += 1;
            try { if (typeof selectionUnsubscribe === 'function') selectionUnsubscribe(); } catch (error) { /* ignore */ }
            selectionUnsubscribe = null;
            for (const timer of teamViewRetryTimers) { try { clearTimeout(timer); } catch (error) { /* ignore */ } }
            for (const timer of teamViewTimers) { try { clearTimeout(timer); } catch (error) { /* ignore */ } }
            teamViewTimers.clear();
            try { if (typeof teamTargetDispose === 'function') teamTargetDispose(); } catch (error) { /* ignore */ }
            teamTargetDispose = null;
            teamTargetRegistered = false;
          }, 'team-discussion: activity view target');
        }
      } catch (error) { /* ignore */ }
      const env = { tLabel, callTeam, openSession, loadCatalog, startTeamFromHero, bridge, ensureSendBridge: installSendBridge, invalidateTeamMention, scanTeamSessions, scanArchivedBlankTeamSessions, openTeamSession, watchTeamSessions, archiveTeamSessions, archiveBlankTeamSessions, unarchiveTeamSessions };
      ctx.slots.inject('conversation.view', () => ctx.slots.register({
        name: 'conversation.view',
        id: 'team',
        order: 1,
        locale: NS,
        label: () => tLabel('view.label'),
      }, makeTeamView(env)));
      ctx.slots.inject('conversation.hero.options', () => ctx.slots.register({
        name: 'conversation.hero.options',
        id: 'team-discussion-hero',
        order: 10,
        locale: NS,
        label: () => tLabel('hero.label'),
      }, makeHeroEntry(env)));
      // 左侧栏「团队会话」入口（与「插件 / 自动化任务」同一 nav 样式）+ 对应主面板。
      ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
        name: 'sidebar.panellist',
        id: TEAM_SESSIONS_PANEL,
        order: 20,
        locale: NS,
        label: () => tLabel('panel.label'),
      }, function TeamSessionsPanelIcon({ size }) {
        return h(TeamUsersIcon, { size: typeof size === 'number' && size > 0 ? size : 16 });
      }));
      ctx.slots.inject('main', () => ctx.slots.register({
        name: 'main',
        key: TEAM_SESSIONS_PANEL,
        locale: NS,
      }, makeTeamSessionsPage(env)));
      // 主会话（「对话」标签）里隐藏 /team 命令成功行（界面操作有自己的反馈/时间线），
      // 但保留失败行：手动输入 /team 或界面操作出错时仍能在对话里看到错误原因。
      ctx.slots.inject('conversation.chat.commandview', () => ctx.slots.register(
        { name: 'conversation.chat.commandview', key: 'team' },
        function TeamCommandView(props) {
          const outcome = props && props.node && props.node.outcome;
          if (!outcome || outcome.kind !== 'error' || typeof outcome.text !== 'string' || outcome.text.length === 0) return null;
          return h('div', { className: 'td-cmd-error' }, 'team：' + outcome.text);
        },
      ));
    }

    module.exports = {
      apply,
      inject: ['slots', 'locale', 'sessions', 'uiWorkspace', 'remote', 'remote.commands', 'remote.session'],
    };
    return module.exports;
  },
});
