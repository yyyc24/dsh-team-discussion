/**
 * dsh-team-discussion — Host half.
 *
 * 在内置 Agent Teams 之上补齐「团队讨论」能力：
 *  - 一个名为 teamTimeline 的 Session 投影：在 lead 会话日志中汇总
 *    用户发言、lead/成员之间的团队消息、任务流转动态，并按发言者和时间排序后交给界面。
 *    （当前内核里团队消息记录在“接收方”会话日志中，因此非发给 lead 的消息由下面的监听器镜像进 lead 日志。）
 *  - 一个人类命令 `/team`：界面按钮与文字命令共用同一套操作（发言、派任务、创建成员、任务状态、中断）。
 *  - 主持 `@成员` 直达：lead 空闲首步的单条 `@成员 内容` 消息直接转发给该成员，不消耗 lead 的一次推理。
 *  - 每成员模型：在 agent/created 时为首回合设置成员会话的模型（不改全局默认模型）。
 *
 * 不修改内置团队包，不新增团队事件类型；镜像使用 dsh-session 的 appendPluginRecord（可忽略的 plugin: 记录）。
 */
import { appendPluginRecord } from '@deepseek-ai/dsh-session';
import { defineTool } from '@deepseek-ai/dsh-tools';

export const name = 'dsh-team-discussion';
// sessionController 只在 Web/Desktop profile 中提供（负责每成员模型的运行时入口），
// 这里不把它列为硬依赖：缺少它时成员退回继承 lead 模型，其余能力照常工作（例如 headless profile）。
export const inject = ['commands', 'agentTeams', 'agents', 'sessionProjections', 'llm'];

const TIMELINE_KEY = 'teamTimeline';
const MIRROR_TYPE = 'plugin:dsh-team-discussion/timeline';
const MAX_STATE_ENTRIES = 500;
const MAX_WIRE_ENTRIES = 250;
// 单条消息内容不做长度裁剪：显示/存储（mirror、共享上下文、时间线）与模型上下文（成员触发、team_read_chat）
// 都使用全文，保证长讨论/长回复能完整进入模型上下文、也能完整查看；仅保留时间线条目数上限（500 / 250 条）。
const SPAWN_MODEL_KEY = 'dsh-team-discussion:spawn-model';

/** 从消息 content 中提取可读文本（跳过推理、工具调用等非对话块）。 */
function contentText(content) {
  if (!Array.isArray(content)) return '';
  const parts = [];
  for (const block of content) {
    if (block === null || typeof block !== 'object') continue;
    if (block.type === 'text' && typeof block.text === 'string') parts.push(block.text);
    else if (block.type === 'image') parts.push('[图片]');
    else if (block.type === 'file') parts.push('[文件]');
  }
  return parts.join('\n').trim();
}

/** 团队消息在接收方日志里的 content：首块固定是 "Team message from <name>:"。 */
function relayText(content) {
  if (!Array.isArray(content)) return '';
  let start = 0;
  const first = content[0];
  if (first && first.type === 'text' && typeof first.text === 'string' && /^Team message from .+:$/u.test(first.text.trim())) {
    start = 1;
  }
  return contentText(content.slice(start));
}

/** 从 subagent-settled 通知里提取成员的收尾回复（closing message）。 */
function settledClosingText(content) {
  if (!Array.isArray(content)) return '';
  const parts = [];
  let collecting = false;
  for (const block of content) {
    if (!block || block.type !== 'text' || typeof block.text !== 'string') continue;
    if (!collecting) {
      if (block.text === 'Its closing message:') collecting = true;
      continue;
    }
    if (block.text === 'It left no closing message.' || block.text.startsWith('Structured result:')) break;
    parts.push(block.text);
  }
  return parts.join('\n').trim();
}

function relaySenderName(content) {
  const first = Array.isArray(content) ? content[0] : undefined;
  if (first && first.type === 'text' && typeof first.text === 'string') {
    const match = /^Team message from (.+):$/u.exec(first.text.trim());
    if (match) return match[1];
  }
  return undefined;
}

// ── 成员名规则：任意字符（含中文、空格、符号），但排除控制字符与保留名 ──────────
const MEMBER_NAME_MAX = 64;
const RESERVED_MEMBER_NAMES = new Set(['lead', 'all', 'everyone']);
const DEFAULT_ROLE = '团队成员';
// 团队群聊默认提示词：让每个成员知道自己在团队群聊里、上下文共享、直接回复群聊、不要私下互发消息。
// 新建成员的“静默待命”初始消息标记：成员创建时不触发模型调用（不产生“已就绪”回复）；
// 首次收到群聊/任务等真实消息时，该哨兵会被丢弃，只把真实消息交给模型。
const STANDBY_MARKER = '[[dsh-team-discussion:standby]]';
function isStandbyMessage(message) {
  try {
    const content = Array.isArray(message?.content) ? message.content : [];
    return content.some((block) => block && block.type === 'text' && typeof block.text === 'string' && block.text.trim() === STANDBY_MARKER);
  } catch { return false; }
}
const GROUP_ROUND_TIMEOUT_MS = 180000;
const TEAM_GROUP_PROMPT = (name, description = '') =>
  `【团队群聊】你是多 Agent 团队群聊成员「${name}」。${description ? `你的职责描述：${description}。` : ''}群聊中所有成员共享同一份对话上下文；你的回复会直接显示在群聊中，其他成员也能看到。请直接输出你在群聊里的发言（普通文本回复）。触发消息开头可能显示 “Team message from lead:”，那只是群聊投递通道的固定前缀，不代表用户在单独找你——请把它当作群聊记录处理。团队群聊模式下 send_message 已被禁用（调用会被拒绝）；不要尝试与其他成员或 lead 私下互发消息，也不要把回复只发给 lead。注意：如果用户在你自己这个成员会话里直接给你发消息（不是以“【团队群聊】”开头的群聊触发），那只是发给你个人的，不会广播或触发其他成员；收到这类消息时请先提醒用户“这是成员会话单聊，团队讨论请在团队页输入框发送，或在「对话」里 @all”，然后再回答。你的回复仍会同步到团队时间线。`;

/** @returns {{ name: string } | { error: string }} */
function validateMemberName(raw) {
  const name = typeof raw === 'string' ? raw.trim() : '';
  if (name.length === 0) return { error: '成员名不能为空' };
  if (name.length > MEMBER_NAME_MAX) return { error: `成员名最多 ${MEMBER_NAME_MAX} 个字符` };
  if (/[\u0000-\u001f\u007f]/u.test(name)) return { error: '成员名不能包含换行或控制字符' };
  if (RESERVED_MEMBER_NAMES.has(name.toLowerCase())) return { error: '成员名不能是 lead、all、everyone（不区分大小写）' };
  return { name };
}

/** 极简 schema：投影注册只需要 .parse(value)。 */
function validator(label, check) {
  return {
    parse(value) {
      if (!check(value)) throw new Error(`teamTimeline: invalid ${label}`);
      return value;
    },
  };
}

const stateSchema = validator('state', (value) =>
  value !== null && typeof value === 'object'
  && typeof value.leadId === 'string'
  && typeof value.baseSeq === 'number'
  && value.names !== null && typeof value.names === 'object'
  && value.tasks !== null && typeof value.tasks === 'object'
  && value.muted !== null && typeof value.muted === 'object'
  && value.chat !== null && typeof value.chat === 'object'
  && Array.isArray(value.timeline));

const viewSchema = validator('view', (value) =>
  value !== null && typeof value === 'object' && Array.isArray(value.events)
  && (value.muted === undefined || Array.isArray(value.muted))
  && (value.mode === undefined || value.mode === null || value.mode === 'group')
  && (value.sequential === undefined || typeof value.sequential === 'boolean')
  && (value.order === undefined || Array.isArray(value.order))
  && (value.discussion === undefined || (value.discussion !== null && typeof value.discussion === 'object')));

const STATUS_LABEL = { pending: '待处理', in_progress: '进行中', completed: '已完成', deleted: '已删除' };

function initTimeline(header, inheritedEventCount) {
  return {
    leadId: header.id,
    baseSeq: typeof inheritedEventCount === 'number' ? inheritedEventCount : 0,
    names: {},
    // DSH team/member 事件里的原始职责描述（创建时不可变；仅作默认显示/回退，可编辑覆盖在 chat.memberDescriptions）。
    memberDescriptionDefaults: {},
    // 开局设定里的成员来源/上下文（team/member 事件带 provider/context；创建后不可变，成员设置面板只读展示）。
    memberContextDefaults: {},
    tasks: {},
    muted: {},
    // 群聊持久状态：已读游标（成员名 → items 下标）、顺序回复开关、自定义成员顺序、
    // 讨论模式配置（enabled/rounds；rounds=null 表示不限轮次）、排队消息、当前顺序/讨论回合。
    // mode: null = 未开启团队讨论模式（原版 Agent Teams 行为）；'group' = 团队讨论模式（由团队页显式开关开启）。
    chat: { mode: null, seen: {}, sequential: false, order: [], discussion: { enabled: false, rounds: 2 }, queue: [], round: null, memberModels: {}, memberDescriptions: {} },
    timeline: [],
  };
}

function pushEntry(state, entry) {
  if (state.timeline.some((existing) => existing.id === entry.id)) return state;
  const timeline = [...state.timeline, entry];
  if (timeline.length > MAX_STATE_ENTRIES) timeline.splice(0, timeline.length - MAX_STATE_ENTRIES);
  return { ...state, timeline };
}

function nameOf(state, id) {
  if (id === undefined || id === null) return undefined;
  if (id === state.leadId) return 'lead';
  return state.names[id] ?? id;
}

function applyTimelineEvent(state, event) {
  if (typeof state.baseSeq === 'number' && event.seq < state.baseSeq) return state;

  switch (event.type) {
    case 'team/member': {
      const data = event.data;
      const member = data?.member;
      if (!member || typeof member.id !== 'string' || typeof member.name !== 'string') return state;
      if (data.teamId !== undefined && data.teamId !== state.leadId) return state;
      const description = typeof member.description === 'string' && member.description.trim().length > 0 ? member.description.trim().slice(0, 200) : undefined;
      const defaults = state.memberDescriptionDefaults !== null && typeof state.memberDescriptionDefaults === 'object' ? state.memberDescriptionDefaults : {};
      const contexts = state.memberContextDefaults !== null && typeof state.memberContextDefaults === 'object' ? state.memberContextDefaults : {};
      const provider = typeof member.provider === 'string' && member.provider.length > 0 ? member.provider : undefined;
      const context = typeof member.context === 'string' && member.context.length > 0 ? member.context : undefined;
      const previousContext = contexts[member.name] && typeof contexts[member.name] === 'object' ? contexts[member.name] : {};
      const nextProvider = provider ?? previousContext.provider;
      const nextContext = context ?? previousContext.context;
      const nameChanged = state.names[member.id] !== member.name;
      const descriptionChanged = description !== undefined && defaults[member.name] !== description;
      const contextChanged = (nextProvider !== undefined || nextContext !== undefined)
        && (previousContext.provider !== nextProvider || previousContext.context !== nextContext);
      if (!nameChanged && !descriptionChanged && !contextChanged) return state;
      return {
        ...state,
        ...(nameChanged ? { names: { ...state.names, [member.id]: member.name } } : {}),
        ...(descriptionChanged ? { memberDescriptionDefaults: { ...defaults, [member.name]: description } } : {}),
        ...(contextChanged ? { memberContextDefaults: { ...contexts, [member.name]: { ...(nextProvider === undefined ? {} : { provider: nextProvider }), ...(nextContext === undefined ? {} : { context: nextContext }) } } } : {}),
      };
    }

    case 'team/task': {
      const data = event.data;
      const task = data?.task;
      if (!task || typeof task.id !== 'string') return state;
      if (data.teamId !== undefined && data.teamId !== state.leadId) return state;
      const previous = state.tasks[task.id];
      const ownerName = task.ownerId === undefined ? undefined : nameOf(state, task.ownerId);
      const nextTasks = {
        ...state.tasks,
        [task.id]: { subject: task.subject, status: task.status, ownerId: task.ownerId, ownerName },
      };
      const base = { ...state, tasks: nextTasks };
      if (previous !== undefined
        && previous.status === task.status
        && previous.ownerId === task.ownerId
        && previous.subject === task.subject) return base;
      let text;
      if (previous === undefined) {
        text = `任务 ${task.id} 已创建：${task.subject}${ownerName ? ` → ${ownerName}` : ''}`;
      } else {
        const status = STATUS_LABEL[task.status] ?? task.status;
        text = `任务 ${task.id}「${task.subject}」：${status}${ownerName ? ` · ${ownerName}` : ''}`;
      }
      return pushEntry(base, {
        id: `task:${task.id}:${task.revision ?? event.seq}`,
        kind: 'task',
        at: event.time,
        seq: event.seq,
        text,
        taskId: task.id,
        status: task.status,
        ...(ownerName === undefined ? {} : { ownerName }),
      });
    }

    case 'user/message': {
      const message = event.data;
      if (!message || typeof message.id !== 'string') return state;
      const source = message.source;
      const sourceKind = source?.kind;
      if (sourceKind === 'agent-message') {
        // 新的群聊模式下不再展示 AI 之间的私发消息（lead↔成员、成员↔成员）；只保留共享群聊内容。
        return state;
      }
      if (sourceKind === 'subagent-settled' && source.form === 'notice') {
        // 团队成员的收尾回复：子代理结束回合时以收尾消息形式交给 lead。
        // 只折叠属于本团队（team/member 已知）的成员；普通 subagent 的完成通知不进入团队时间线。
        const senderId = typeof source.senderSessionId === 'string' ? source.senderSessionId : '';
        const senderName = state.names[senderId];
        if (senderName === undefined) return state;
        const text = settledClosingText(message.content);
        if (text.length === 0) return state;
        return pushEntry(state, {
          id: `settled:${message.id}`,
          kind: 'message',
          at: event.time,
          seq: event.seq,
          senderId,
          senderName,
          targetId: state.leadId,
          targetName: '团队',
          text,
          closing: true,
        });
      }
      if (sourceKind === 'user') {
        // 只有已经出现过团队成员（team/member）的会话才把用户发言纳入团队时间线；
        // 普通单 agent 会话不保留用户消息，避免给每个会话增加无用的投影状态。
        if (Object.keys(state.names).length === 0) return state;
        const text = contentText(message.content);
        if (text.length === 0) return state;
        return pushEntry(state, {
          id: `user:${message.id}`,
          kind: 'user',
          at: event.time,
          seq: event.seq,
          senderName: '用户',
          targetId: state.leadId,
          targetName: 'lead',
          text,
        });
      }
      return state;
    }

    default: {
      if (event.type !== MIRROR_TYPE || event.ignorable !== true) return state;
      const payload = event.data;
      if (!payload || typeof payload !== 'object') return state;
      if (payload.teamId !== state.leadId) return state;
      if (payload.kind === 'group-user') {
        // 兼容旧版（v1 群聊）写入的 group-user 记录：把已折叠的用户消息标成“用户 → 团队”。
        if (typeof payload.id !== 'string') return state;
        const entryId = `user:${payload.id}`;
        const index = state.timeline.findIndex((entry) => entry.id === entryId);
        if (index < 0) return state;
        const entry = state.timeline[index];
        if (entry.targetName === '团队') return state;
        const timeline = [...state.timeline];
        timeline[index] = { ...entry, targetId: state.leadId, targetName: '团队', group: true };
        return { ...state, timeline };
      }
      if (payload.kind === 'message') {
        // 只保留“用户 → 成员”的旧记录；旧版镜像里 AI 之间的私信（sender 不是用户）不再进入时间线。
        if (typeof payload.id !== 'string' || typeof payload.text !== 'string') return state;
        if (payload.senderName !== '用户') return state;
        if (state.timeline.some((existing) => existing.id === payload.id)) return state;
        return pushEntry(state, {
          id: payload.id,
          kind: 'message',
          at: typeof payload.at === 'number' ? payload.at : event.time,
          seq: event.seq,
          senderId: typeof payload.senderId === 'string' ? payload.senderId : '',
          senderName: typeof payload.senderName === 'string' ? payload.senderName : '未知成员',
          targetId: typeof payload.targetId === 'string' ? payload.targetId : '',
          targetName: typeof payload.targetName === 'string' ? payload.targetName : '',
          text: payload.text,
        });
      }
      if (payload.kind === 'user') {
        if (typeof payload.id !== 'string' || typeof payload.text !== 'string') return state;
        return pushEntry(state, {
          id: payload.id,
          kind: 'user',
          at: typeof payload.at === 'number' ? payload.at : event.time,
          seq: event.seq,
          senderName: '用户',
          targetId: typeof payload.targetId === 'string' ? payload.targetId : state.leadId,
          targetName: typeof payload.targetName === 'string' ? payload.targetName : 'lead',
          text: payload.text,
        });
      }
      if (payload.kind === 'join') {
        if (typeof payload.id !== 'string' || typeof payload.name !== 'string') return state;
        return pushEntry(state, {
          id: payload.id,
          kind: 'join',
          at: typeof payload.at === 'number' ? payload.at : event.time,
          seq: event.seq,
          name: payload.name,
        });
      }
      if (payload.kind === 'notice') {
        // 只显示在时间线上的系统提示（例如未匹配到成员的 @）；不进入成员共享上下文。
        if (typeof payload.id !== 'string' || typeof payload.text !== 'string') return state;
        return pushEntry(state, {
          id: payload.id,
          kind: 'notice',
          at: typeof payload.at === 'number' ? payload.at : event.time,
          seq: event.seq,
          text: payload.text,
        });
      }
      if (payload.kind === 'reply') {
        // 成员收尾回复由 Host 在拦截到内置结算通知时写记录（结算通知本身不落进 lead 日志）。
        if (typeof payload.id !== 'string' || typeof payload.name !== 'string' || typeof payload.text !== 'string') return state;
        return pushEntry(state, {
          id: payload.id,
          kind: 'message',
          at: typeof payload.at === 'number' ? payload.at : event.time,
          seq: event.seq,
          senderId: '',
          senderName: payload.name,
          targetId: state.leadId,
          targetName: '团队',
          text: payload.text,
          closing: true,
          ...(payload.task === true ? { task: true, ...(typeof payload.taskId === 'string' ? { taskId: payload.taskId } : {}) } : {}),
        });
      }
      if (payload.kind === 'mute') {
        if (typeof payload.name !== 'string') return state;
        const muted = { ...state.muted };
        if (payload.muted === true) muted[payload.name] = true;
        else delete muted[payload.name];
        return { ...state, muted };
      }
      if (payload.kind === 'state') {
        // 群聊持久状态快照（已读游标/顺序开关/排队/回合）：镜像记录，重启后 Chat 状态从这里恢复。
        const chat = payload.chat;
        if (!chat || typeof chat !== 'object') return state;
        const seen = {};
        if (chat.seen && typeof chat.seen === 'object') {
          for (const name of Object.keys(chat.seen)) {
            const index = chat.seen[name];
            if (typeof index === 'number' && Number.isInteger(index) && index >= 0) seen[name] = index;
          }
        }
        const queue = Array.isArray(chat.queue)
          ? chat.queue.filter((item) => item && typeof item === 'object' && typeof item.id === 'string' && typeof item.text === 'string')
            .map((item) => ({ id: item.id, text: item.text, targetNames: Array.isArray(item.targetNames) ? item.targetNames.filter((name) => typeof name === 'string') : null }))
          : [];
        const roundRaw = chat.round && typeof chat.round === 'object' ? chat.round : null;
        const round = roundRaw && Array.isArray(roundRaw.order)
          ? {
              order: roundRaw.order.filter((name) => typeof name === 'string'),
              index: Number.isInteger(roundRaw.index) && roundRaw.index >= 0 ? roundRaw.index : 0,
              current: typeof roundRaw.current === 'string' ? roundRaw.current : null,
              pass: Number.isInteger(roundRaw.pass) && roundRaw.pass >= 1 ? roundRaw.pass : 1,
              discussion: roundRaw.discussion === true,
              halt: roundRaw.halt === true,
            }
          : null;
        const order = Array.isArray(chat.order) ? chat.order.filter((name) => typeof name === 'string') : [];
        const discRaw = chat.discussion && typeof chat.discussion === 'object' ? chat.discussion : {};
        const discussion = {
          enabled: discRaw.enabled === true,
          rounds: discRaw.rounds === null ? null : (Number.isInteger(discRaw.rounds) && discRaw.rounds >= 1 && discRaw.rounds <= 50 ? discRaw.rounds : 2),
        };
        // 兼容旧 state 记录（无 mode 字段）：旧版本只在团队讨论流程里写 state，缺省视为 'group'；
        // 新版本的显式关闭会写入 mode:null，不能再当成旧记录。
        const mode = chat.mode === 'group' ? 'group' : (chat.mode === undefined ? 'group' : null);
        // 尚未应用到冷成员的新模型选择（成员下次被创建/唤醒时应用后清除）；活成员则立即应用到其会话并持久化。
        const memberModels = {};
        if (chat.memberModels && typeof chat.memberModels === 'object') {
          for (const name of Object.keys(chat.memberModels)) {
            const sel = chat.memberModels[name];
            if (sel && typeof sel === 'object' && typeof sel.provider === 'string' && typeof sel.model === 'string') {
              memberModels[name] = { provider: sel.provider, model: sel.model, ...(typeof sel.reasoningEffort === 'string' && sel.reasoningEffort.length > 0 ? { reasoningEffort: sel.reasoningEffort } : {}) };
            }
          }
        }
        // 成员职责描述覆盖（DSH roster 的 description 是创建时不可变的；插件在 lead 状态里维护可编辑版本，
        // 用于团队页显示与成员团队提示词；没有覆盖时回退到 DSH 成员 description）。
        const memberDescriptions = {};
        if (chat.memberDescriptions && typeof chat.memberDescriptions === 'object') {
          for (const name of Object.keys(chat.memberDescriptions)) {
            const text = chat.memberDescriptions[name];
            if (typeof text === 'string' && text.trim().length > 0) memberDescriptions[name] = text.trim().slice(0, 200);
          }
        }
        return { ...state, chat: { mode, seen, sequential: chat.sequential === true, order, discussion, queue, round, memberModels, memberDescriptions } };
      }
      return state;
    }
  }
}

function buildTimelineView(state) {
  const ordered = [...state.timeline].sort((a, b) => (a.at - b.at) || (a.seq - b.seq));
  const events = ordered.slice(-MAX_WIRE_ENTRIES);
  const muted = state.muted !== null && typeof state.muted === 'object' ? Object.keys(state.muted) : [];
  const sequential = state.chat !== null && typeof state.chat === 'object' && state.chat.sequential === true;
  const order = state.chat !== null && typeof state.chat === 'object' && Array.isArray(state.chat.order) ? state.chat.order : [];
  const disc = state.chat !== null && typeof state.chat === 'object' && state.chat.discussion && typeof state.chat.discussion === 'object' ? state.chat.discussion : {};
  const discussion = { enabled: disc.enabled === true, rounds: disc.rounds === null ? null : (typeof disc.rounds === 'number' ? disc.rounds : 2) };
  const mode = state.chat !== null && typeof state.chat === 'object' && state.chat.mode === 'group' ? 'group' : null;
  const memberModels = state.chat !== null && typeof state.chat === 'object' && state.chat.memberModels && typeof state.chat.memberModels === 'object' ? state.chat.memberModels : {};
  // 成员职责描述：先取 team/member 事件里的 DSH 原始描述，再用 lead 状态里可编辑的覆盖覆盖（覆盖优先）。
  const descriptionDefaults = state.memberDescriptionDefaults !== null && typeof state.memberDescriptionDefaults === 'object' ? state.memberDescriptionDefaults : {};
  const descriptionOverrides = state.chat !== null && typeof state.chat === 'object' && state.chat.memberDescriptions && typeof state.chat.memberDescriptions === 'object' ? state.chat.memberDescriptions : {};
  const memberDescriptions = { ...descriptionDefaults, ...descriptionOverrides };
  // 原始职责（不随编辑变化）：供设置面板“恢复为原职责”及“以原职责为底稿”展示；上下文/来源只读展示。
  const memberOriginalDescriptions = { ...descriptionDefaults };
  const memberContextDefaults = state.memberContextDefaults !== null && typeof state.memberContextDefaults === 'object' ? state.memberContextDefaults : {};
  const memberContexts = {};
  for (const name of Object.keys(memberContextDefaults)) {
    const entry = memberContextDefaults[name];
    if (entry && typeof entry === 'object') {
      memberContexts[name] = {
        ...(typeof entry.provider === 'string' ? { provider: entry.provider } : {}),
        ...(typeof entry.context === 'string' ? { context: entry.context } : {}),
      };
    }
  }
  return { events, muted, mode, sequential, order, discussion, memberModels, memberDescriptions, memberOriginalDescriptions, memberContexts };
}

export function apply(ctx) {
  const log = (level, ...args) => {
    try { ctx.logger?.[level]?.('[dsh-team-discussion]', ...args); } catch { /* logging must never break the feature */ }
  };

  // ── 0. 放宽内置 Agent Teams 的成员名校验 ────────────────────────────────────
  // 内置 roster.memberName 只接受 lower-kebab-case；这里只替换当前进程里该 roster 实例的
  // 校验方法（不改内置包文件、不影响其他实例），从而让中文、空格、符号等任意名称可用。
  // 注意：仅接受 1–64 字符、去掉首尾空白、禁止控制字符/换行、保留字 lead（不区分大小写）；
  // 其余名称完全保留原样。
  let relaxedRoster = null; // { roster, relaxed, original }：插件卸载时恢复原版校验
  const relaxMemberNames = () => {
    try {
      const roster = ctx.agentTeams && ctx.agentTeams.roster;
      if (!roster || typeof roster.memberName !== 'function') {
        log('warn', 'agentTeams.roster.memberName is unavailable; member names stay lower-kebab-case');
        return;
      }
      // 旧插件实例遗留的包装：若当前方法仍是旧包装，先还原其 original，避免叠加/旧闭包。
      if (roster.__dshTeamDiscussionRelaxed === true) {
        if (roster.__dshTeamDiscussionRelaxedName === roster.memberName && typeof roster.__dshTeamDiscussionOriginalName === 'function') {
          roster.memberName = roster.__dshTeamDiscussionOriginalName;
        }
        try {
          delete roster.__dshTeamDiscussionRelaxed;
          delete roster.__dshTeamDiscussionRelaxedName;
          delete roster.__dshTeamDiscussionOriginalName;
        } catch { /* ignore */ }
      }
      const original = roster.memberName;
      const relaxed = function memberName(value) {
        const name = typeof value === 'string' ? value.trim() : '';
        // 保留名与插件自己的 validateMemberName / @all 语义保持一致（lead/all/everyone 不区分大小写）。
        if (name.length === 0 || name.length > MEMBER_NAME_MAX || /[\u0000-\u001f\u007f]/u.test(name) || RESERVED_MEMBER_NAMES.has(name.toLowerCase())) {
          const error = new Error(`teammate name must be 1-${MEMBER_NAME_MAX} characters, contain no control characters, and not be "lead", "all", or "everyone"`);
          error.code = 'TEAM_INVALID_MEMBER_NAME';
          throw error;
        }
        return name;
      };
      roster.memberName = relaxed;
      try {
        roster.__dshTeamDiscussionRelaxed = true;
        roster.__dshTeamDiscussionRelaxedName = relaxed;
        roster.__dshTeamDiscussionOriginalName = original;
      } catch { /* marker optional; cleanup still uses relaxedRoster */ }
      relaxedRoster = { roster, relaxed, original };
      log('info', 'member name validation relaxed: any characters up to 64 (no control characters, not lead/all/everyone)');
    } catch (error) {
      log('warn', 'could not relax member name validation:', error?.message ?? String(error));
    }
  };
  relaxMemberNames();

  // ── 1. teamTimeline 投影 ──────────────────────────────────────────────────
  ctx.effect(() => ctx.sessionProjections.register({
    key: TIMELINE_KEY,
    // 折叠语义变化时必须递增：旧 checkpoint 会按旧语义恢复，只重放其后的增量。
    // v7：持久化群聊状态（state.chat：已读游标/顺序开关/排队/回合）与顺序开关 wire；成员回复取内置结算通知文本。
    // v8：成员自定义顺序 order、讨论模式 discussion（enabled/rounds）、回合的 pass/discussion/halt。
    // v9：显式团队讨论模式开关 mode（null=未开启/原版 Agent Teams；'group'=团队讨论模式）；旧 state 缺 mode 视为 'group'。
    // v10：时间线/共享上下文/mirror 单条消息不再截断（全文显示与存储）；只有成员触发上下文与 team_read_chat 继续按条目/批次裁剪。
    // v11：任务完成回执带 task/taskId 标记并进入共享上下文；成员会话里用户直接发的消息以“用户 → 该成员”进入时间线/共享上下文。
    // v12：成员模型可事后修改；chat.memberModels 保存成员模型选择（公开到 wire）。
    // v13：chat.memberDescriptions 保存可编辑的成员职责描述覆盖（公开到 wire）；任务板支持删除（tombstone，DSH 原生 action='delete'）。
    // v14：memberContextDefaults（成员来源/上下文只读展示）与 memberOriginalDescriptions/memberContexts wire；成员设置面板合并职责+模型（不改变 v13 的职责语义：以原职责为底稿整段改写，原职责另存）。
    stateVersion: 14,
    stateSchema,
    init: initTimeline,
    apply: applyTimelineEvent,
    wire: { viewSchema, view: buildTimelineView },
  }), 'team-discussion: timeline projection');

  // ── 2. 镜像非 lead 接收的团队消息到 lead 日志 ──────────────────────────────
  // 当前内核的团队消息是写入接收方会话的 user/message（source: agent-message/relay）。
  // 发给 lead 的消息由投影直接折叠；发给成员的（lead→成员、成员↔成员、用户@成员）在这里镜像。
  const mirror = (rootSession, payload) => {
    try {
      appendPluginRecord(rootSession, MIRROR_TYPE, payload);
    } catch (first) {
      // append 可能撞上同会话的发布窗口；下一微任务重试一次。
      queueMicrotask(() => {
        try { appendPluginRecord(rootSession, MIRROR_TYPE, payload); }
        catch (second) { log('warn', 'mirror failed:', second?.message ?? String(second)); }
      });
    }
  };

  // 内置团队服务的原始方法：在下面安装“禁 AI 私信 / 禁言”守卫之前先抓住，供插件内部触发成员使用。
  const rawTeam = {
    sendMessage: typeof ctx.agentTeams?.sendMessage === 'function' ? ctx.agentTeams.sendMessage.bind(ctx.agentTeams) : undefined,
    createTask: typeof ctx.agentTeams?.createTask === 'function' ? ctx.agentTeams.createTask.bind(ctx.agentTeams) : undefined,
    updateTask: typeof ctx.agentTeams?.updateTask === 'function' ? ctx.agentTeams.updateTask.bind(ctx.agentTeams) : undefined,
  };
  const teamSend = (...args) => (rawTeam.sendMessage !== undefined ? rawTeam.sendMessage(...args) : ctx.agentTeams.sendMessage(...args));

  // ── 2.5 群聊（共享上下文）：持久状态、触发、顺序回复、结算通知处理 ──────────────
  // 群聊消息由客户端通过“控制消息”直接送到这里（lead.send 拦截 / pre-step 兜底），不进入 lead 的 inbox/turn；
  // 每次触发成员时附带「自该成员上次发言后的群聊新消息」，成员共享同一份群聊上下文。
  // 成员回复取自内置的 subagent-settled 结算通知（权威收尾文本），不落进 lead 日志/对话。
  const handledNotices = new Set();
  // 任务回执标记：成员被派任务后，其下一次收尾回复应带“任务”标记（仍进入时间线/共享上下文）。
  // 记录 memberId -> 待收尾的 taskId 队列；任务指派通知/任务板 in_progress 时入队，结算通知到达时消费。
  const pendingTaskReplies = new Map();
  const markPendingTaskReply = (memberId, taskId) => {
    if (typeof memberId !== 'string' || memberId.length === 0 || typeof taskId !== 'string' || taskId.length === 0) return;
    const list = pendingTaskReplies.get(memberId) ?? [];
    if (!list.includes(taskId)) list.push(taskId);
    if (list.length > 20) list.splice(0, list.length - 20);
    pendingTaskReplies.set(memberId, list);
  };
  const consumePendingTaskReply = (memberId) => {
    if (typeof memberId !== 'string' || memberId.length === 0) return undefined;
    const list = pendingTaskReplies.get(memberId);
    if (list === undefined || list.length === 0) return undefined;
    const taskId = list.shift();
    if (list.length === 0) pendingTaskReplies.delete(memberId);
    return taskId;
  };
  const muteCache = new Map(); // leadId -> Set<name>
  const groupChats = new Map(); // leadId -> { items, seen, queue, round, sequential }
  const patchedLeadAgents = new Map(); // agent -> { original, wrapper }，卸载/重载时可恢复
  const patchedTeammateAgents = new Map();
  const LEAD_SEND_PATCH = '__dshTeamLeadSendPatch';
  const TEAMMATE_SEND_PATCH = '__dshTeamTeammateSendPatch';
  const standbyIds = new WeakMap(); // teammate agent -> Set<messageId>（静默待命的初始消息）
  const CONTROL_PREFIX = '[[dsh-team-discussion]]';
  // 团队讨论模式（显式开关）：只有 mode === 'group' 的 lead 会话才接管群聊/AI↔AI 私信/成员通知/工具/@ 菜单。
  // 未开启（含只用内置 Agent Teams 的会话）完全走原版；旧版本 state 记录缺 mode 时由投影/chatOf 视为 'group'。
  const groupModeIds = new Set();
  const isGroupMode = (agent) => {
    try {
      if (!agent || typeof agent.id !== 'string') return false;
      if (!groupModeIds.has(agent.id)) {
        const state = ctx.sessionProjections.stateOf(agent.session, TIMELINE_KEY);
        if (state && state.chat && state.chat.mode === 'group') groupModeIds.add(agent.id);
      }
      return groupModeIds.has(agent.id);
    } catch { return groupModeIds.has(agent?.id); }
  };

  const mutedOf = (agent) => {
    let set = muteCache.get(agent.id);
    if (set === undefined) {
      set = new Set();
      try {
        const state = ctx.sessionProjections.stateOf(agent.session, TIMELINE_KEY);
        if (state && state.muted && typeof state.muted === 'object') {
          for (const name of Object.keys(state.muted)) if (state.muted[name] === true) set.add(name);
        }
      } catch { /* start empty */ }
      muteCache.set(agent.id, set);
    }
    return set;
  };

  // 持久化群聊状态（已读游标/顺序开关/排队/回合）到 lead 会话的镜像记录；投影折叠成 state.chat。
  const persistChat = (agent, chat) => {
    try {
      mirror(agent.session, {
        teamId: agent.id,
        kind: 'state',
        chat: {
          mode: chat.mode === 'group' ? 'group' : null,
          seen: Object.fromEntries(chat.seen),
          sequential: chat.sequential === true,
          order: Array.isArray(chat.order) ? chat.order : [],
          discussion: chat.discussion && typeof chat.discussion === 'object' ? { enabled: chat.discussion.enabled === true, rounds: chat.discussion.rounds === null ? null : chat.discussion.rounds } : { enabled: false, rounds: 2 },
          queue: chat.queue,
          memberModels: chat.memberModels && typeof chat.memberModels === 'object' ? chat.memberModels : {},
          memberDescriptions: chat.memberDescriptions && typeof chat.memberDescriptions === 'object' ? chat.memberDescriptions : {},
          round: chat.round === null ? null : {
            order: chat.round.order,
            index: chat.round.index,
            current: chat.round.current,
            pass: chat.round.pass ?? 1,
            discussion: chat.round.discussion === true,
            halt: chat.round.halt === true,
          },
        },
      });
    } catch (error) { log('warn', 'chat state persist failed:', error?.message ?? String(error)); }
  };

  // 把时间线里的任务动态同步进共享上下文（系统项），让成员也能看到任务板变化。
  const syncChatTasks = (agent, chat) => {
    try {
      const state = ctx.sessionProjections.stateOf(agent.session, TIMELINE_KEY);
      if (!state || !Array.isArray(state.timeline)) return;
      const entries = [...state.timeline].sort((a, b) => (a.at - b.at) || (a.seq - b.seq));
      for (const entry of entries) {
        if (!entry || entry.kind !== 'task' || typeof entry.text !== 'string' || entry.text.length === 0) continue;
        appendChatItem(chat, { id: entry.id, author: '系统', text: entry.text });
      }
    } catch { /* best effort */ }
  };

  const resumeRound = (agent, chat) => {
    const round = chat.round;
    if (round === null || round.resumed === true) return;
    round.resumed = true;
    // 重启后：当前成员可能已被中断/结束；直接推进到下一位（它的结算通知若稍后到达仍会作为回复追加）。
    if (round.current !== null) round.current = null;
    if (round.halt === true) finishRound(agent, chat);
    else triggerNextInRound(agent, chat);
  };

  const chatOf = (agent) => {
    let chat = groupChats.get(agent.id);
    if (chat !== undefined) return chat;
    chat = { mode: null, items: [], seen: new Map(), queue: [], round: null, sequential: false, order: [], discussion: { enabled: false, rounds: 2 }, memberModels: {}, memberDescriptions: {} };
    let restoredRound = null;
    try {
      const state = ctx.sessionProjections.stateOf(agent.session, TIMELINE_KEY);
      const entries = state && Array.isArray(state.timeline) ? [...state.timeline] : [];
      entries.sort((a, b) => (a.at - b.at) || (a.seq - b.seq));
      for (const entry of entries) {
        if (!entry || typeof entry.text !== 'string' || entry.text.length === 0) continue;
        if (entry.kind === 'user') chat.items.push({ id: entry.id, author: '用户', text: entry.text });
        else if (entry.kind === 'message' && entry.senderName === '用户') chat.items.push({ id: entry.id, author: '用户', text: entry.text });
        else if (entry.kind === 'message' && entry.closing === true && typeof entry.senderName === 'string' && entry.senderName !== 'lead' && entry.senderName !== '用户') {
          chat.items.push({
            id: entry.id,
            author: entry.senderName,
            text: entry.text,
            ...(entry.task === true ? { task: true, ...(typeof entry.taskId === 'string' ? { taskId: entry.taskId } : {}) } : {}),
          });
        } else if (entry.kind === 'task') {
          chat.items.push({ id: entry.id, author: '系统', text: entry.text });
        }
      }
      const persisted = state && state.chat && typeof state.chat === 'object' ? state.chat : undefined;
      if (persisted !== undefined) {
        // 旧 state（无 mode 字段）只在团队讨论流程写入 → 视为 'group'；新记录显式写入 null 才是关闭。
        chat.mode = persisted.mode === 'group' ? 'group' : (persisted.mode === undefined ? 'group' : null);
        if (persisted.seen && typeof persisted.seen === 'object') {
          for (const name of Object.keys(persisted.seen)) {
            const index = persisted.seen[name];
            if (typeof index === 'number' && Number.isInteger(index) && index >= 0) chat.seen.set(name, Math.min(index, chat.items.length));
          }
        }
        chat.sequential = persisted.sequential === true;
        if (persisted.memberModels && typeof persisted.memberModels === 'object') {
          for (const name of Object.keys(persisted.memberModels)) {
            const sel = persisted.memberModels[name];
            if (sel && typeof sel === 'object' && typeof sel.provider === 'string' && typeof sel.model === 'string') {
              chat.memberModels[name] = { provider: sel.provider, model: sel.model, ...(typeof sel.reasoningEffort === 'string' && sel.reasoningEffort.length > 0 ? { reasoningEffort: sel.reasoningEffort } : {}) };
            }
          }
        }
        if (persisted.memberDescriptions && typeof persisted.memberDescriptions === 'object') {
          for (const name of Object.keys(persisted.memberDescriptions)) {
            const text = persisted.memberDescriptions[name];
            if (typeof text === 'string' && text.trim().length > 0) chat.memberDescriptions[name] = text.trim().slice(0, 200);
          }
        }
        if (Array.isArray(persisted.order)) chat.order = persisted.order.filter((name) => typeof name === 'string');
        if (persisted.discussion && typeof persisted.discussion === 'object') {
          const disc = persisted.discussion;
          chat.discussion = {
            enabled: disc.enabled === true,
            rounds: disc.rounds === null ? null : (Number.isInteger(disc.rounds) && disc.rounds >= 1 && disc.rounds <= 50 ? disc.rounds : 2),
          };
        }
        if (Array.isArray(persisted.queue)) {
          chat.queue = persisted.queue
            .filter((item) => item && typeof item.id === 'string' && typeof item.text === 'string')
            .map((item) => ({ id: item.id, text: item.text, targetNames: Array.isArray(item.targetNames) ? item.targetNames.filter((name) => typeof name === 'string') : null }));
        }
        if (persisted.round && typeof persisted.round === 'object' && Array.isArray(persisted.round.order)) {
          restoredRound = {
            order: persisted.round.order.filter((name) => typeof name === 'string'),
            index: Number.isInteger(persisted.round.index) && persisted.round.index >= 0 ? persisted.round.index : 0,
            current: typeof persisted.round.current === 'string' ? persisted.round.current : null,
            pass: Number.isInteger(persisted.round.pass) && persisted.round.pass >= 1 ? persisted.round.pass : 1,
            discussion: persisted.round.discussion === true,
            halt: persisted.round.halt === true,
            timer: null,
            resumed: false,
          };
          chat.round = restoredRound;
        }
      }
    } catch { /* start empty */ }
    if (chat.mode === 'group') groupModeIds.add(agent.id);
    else { chat.round = null; chat.queue = []; restoredRound = null; }
    groupChats.set(agent.id, chat);
    if (restoredRound !== null) {
      queueMicrotask(() => {
        try { resumeRound(agent, chat); } catch (error) { log('warn', 'resume sequential round failed:', error?.message ?? String(error)); }
      });
    }
    return chat;
  };

  // 成员职责描述：DSH roster 的 description 创建后不可改，插件在 lead 的 chat.memberDescriptions 里维护可编辑覆盖；
  // 没有覆盖时回退到 DSH 成员自己的 description（已有成员/未编辑过时保持原样）。
  const rememberMemberDescription = (root, name, description) => {
    try {
      if (typeof name !== 'string' || name.length === 0) return;
      const text = typeof description === 'string' ? description.trim() : '';
      if (text.length === 0) return;
      const chat = chatOf(root);
      if (!chat.memberDescriptions || typeof chat.memberDescriptions !== 'object') chat.memberDescriptions = {};
      if (chat.memberDescriptions[name] === text) return;
      chat.memberDescriptions[name] = text.slice(0, 200);
      persistChat(root, chat);
    } catch (error) { log('warn', 'remember member description failed:', error?.message ?? String(error)); }
  };
  const memberDescriptionFor = (root, name) => {
    try {
      const chat = chatOf(root);
      const override = chat.memberDescriptions && typeof chat.memberDescriptions === 'object' ? chat.memberDescriptions[name] : undefined;
      if (typeof override === 'string' && override.trim().length > 0) return override.trim();
    } catch { /* fall through */ }
    try {
      const member = ctx.agentTeams.listMembers(root).find((candidate) => candidate && candidate.role === 'teammate' && candidate.name === name);
      if (member && typeof member.description === 'string' && member.description.trim().length > 0) return member.description.trim();
    } catch { /* best effort */ }
    return '';
  };

  const appendChatItem = (chat, item) => {
    if (typeof item.id !== 'string' || typeof item.text !== 'string' || item.text.length === 0) return;
    if (chat.items.some((existing) => existing.id === item.id)) return;
    chat.items.push({
      id: item.id,
      author: item.author,
      text: item.text,
      ...(item.task === true ? { task: true, ...(typeof item.taskId === 'string' ? { taskId: item.taskId } : {}) } : {}),
    });
  };

  // 取“自该成员上次发言之后的新消息”，排除它自己的发言（自己的回复本来就在它的会话上下文里）。
  const deltaFor = (chat, name) => {
    const seen = chat.seen.get(name) ?? 0;
    const items = chat.items.slice(seen).filter((item) => item.author !== name);
    chat.seen.set(name, chat.items.length);
    return items;
  };

  const groupTargetsFor = (agent, targetNames) => {
    let members = [];
    try { members = ctx.agentTeams.listMembers(agent); } catch { return []; }
    const muted = mutedOf(agent);
    const usable = (member) => member.role === 'teammate' && member.status !== 'failed' && member.status !== 'provisioning' && !muted.has(member.name);
    if (Array.isArray(targetNames)) {
      return targetNames.filter((name) => members.some((member) => member.name === name && usable(member)));
    }
    return members.filter(usable).map((member) => member.name);
  };

  // 按自定义顺序（chat.order）重排成员名；不在 order 里的保持原相对顺序排在最后。
  const orderTargets = (chat, names) => {
    const order = Array.isArray(chat.order) ? chat.order : [];
    const rank = new Map(order.map((name, index) => [name, index]));
    return names.map((name, index) => ({ name, index })).sort((a, b) => {
      const ra = rank.has(a.name) ? rank.get(a.name) : Number.MAX_SAFE_INTEGER;
      const rb = rank.has(b.name) ? rank.get(b.name) : Number.MAX_SAFE_INTEGER;
      return (ra - rb) || (a.index - b.index);
    }).map((entry) => entry.name);
  };

  // 触发消息：团队提示词已在成员 system prompt 中，这里只带简短提醒 + 共享群聊记录（减小重复 token）。
  // roundInfo（讨论模式）：{ discussion: true, pass, rounds }；rounds=null 表示不限轮次。
  const buildGroupTrigger = (name, delta, roundInfo) => {
    let header = '【团队群聊】你在团队群聊中（见系统提示）。';
    let ask = '请直接在群聊中回复（你的回复所有成员可见；不要使用 send_message）。';
    if (roundInfo !== undefined && roundInfo !== null && roundInfo.discussion === true) {
      const total = roundInfo.rounds === null || roundInfo.rounds === undefined ? '不限轮次' : `共 ${roundInfo.rounds} 轮`;
      header += `（讨论模式 · 第 ${roundInfo.pass} 轮 · ${total}）`;
      ask = '这是团队讨论：请基于以上群聊记录继续讨论——回应其他成员的观点、补充或修正意见；直接在群聊中回复（你的回复所有成员可见；不要使用 send_message）。';
    }
    if (delta.length === 0) return `${header}\n\n${ask}`;
    const speaker = (item) => `${item.author}${item.task === true ? '（任务）' : ''}`;
    const lines = delta.map((item) => `${speaker(item)}：${item.text}`).join('\n');
    return `${header}\n\n── 群聊记录（所有成员共享，自你上次发言后的新消息）──\n${lines}\n\n${ask}`;
  };

  const sendGroupTrigger = async (agent, name, delta, roundInfo) => {
    try {
      await teamSend(agent, {
        target: name,
        content: [{ type: 'text', text: buildGroupTrigger(name, delta, roundInfo) }],
        signal: new AbortController().signal,
      });
      return true;
    } catch (error) {
      log('warn', `group trigger to "${name}" failed:`, error?.message ?? String(error));
      return false;
    }
  };

  const finishRound = (agent, chat) => {
    if (chat.round !== null) {
      if (chat.round.timer) { clearTimeout(chat.round.timer); chat.round.timer = null; }
      chat.round = null;
    }
    persistChat(agent, chat);
    if (chat.queue.length > 0) {
      const next = chat.queue.shift();
      persistChat(agent, chat);
      dispatchGroupItem(agent, chat, next);
      // 队列里还有更新的用户消息：当前这一轮/讨论链只让第一位成员说完就让位给下一条消息。
      if (chat.queue.length > 0 && chat.round !== null) {
        chat.round.halt = true;
        persistChat(agent, chat);
      }
    }
  };

  const triggerNextInRound = (agent, chat) => {
    const round = chat.round;
    if (round === null) return;
    if (!isGroupMode(agent)) return;
    if (round.timer) { clearTimeout(round.timer); round.timer = null; }
    syncChatTasks(agent, chat);
    const muted = mutedOf(agent);
    let target;
    while (round.index < round.order.length) {
      const name = round.order[round.index++];
      if (muted.has(name)) continue;
      target = name;
      break;
    }
    if (target === undefined) {
      // 一轮结束：讨论模式下（未停止、未达轮次上限）从第一位成员开始下一轮，上下文继续共享。
      if (round.halt !== true && round.discussion === true && chat.discussion && chat.discussion.enabled === true) {
        const maxRounds = chat.discussion.rounds === null || chat.discussion.rounds === undefined ? null : chat.discussion.rounds;
        if (maxRounds === null || (round.pass ?? 1) < maxRounds) {
          const nextTargets = orderTargets(chat, groupTargetsFor(agent, null));
          if (nextTargets.length > 0) {
            chat.round = {
              order: nextTargets,
              index: 0,
              current: null,
              timer: null,
              pass: (round.pass ?? 1) + 1,
              discussion: true,
              halt: false,
            };
            persistChat(agent, chat);
            triggerNextInRound(agent, chat);
            return;
          }
        }
      }
      finishRound(agent, chat);
      return;
    }
    round.current = target;
    round.timer = setTimeout(() => {
      if (chat.round !== round || round.current !== target) return;
      round.current = null;
      round.timer = null;
      persistChat(agent, chat);
      log('warn', `group round: "${target}" did not finish within ${GROUP_ROUND_TIMEOUT_MS}ms; moving on`);
      if (round.halt === true) finishRound(agent, chat);
      else triggerNextInRound(agent, chat);
    }, GROUP_ROUND_TIMEOUT_MS);
    const roundInfo = round.discussion === true
      ? { discussion: true, pass: round.pass ?? 1, rounds: chat.discussion && chat.discussion.rounds !== undefined ? chat.discussion.rounds : null }
      : undefined;
    const delta = deltaFor(chat, target);
    persistChat(agent, chat);
    void sendGroupTrigger(agent, target, delta, roundInfo).then((ok) => {
      if (ok) return;
      if (chat.round !== round || round.current !== target) return;
      round.current = null;
      if (round.timer) { clearTimeout(round.timer); round.timer = null; }
      persistChat(agent, chat);
      if (round.halt === true) finishRound(agent, chat);
      else triggerNextInRound(agent, chat);
    });
  };

  const runSequentialRound = (agent, chat, item) => {
    // 即使当前没有可触发的成员（全部禁言/失败），用户消息也要进入共享上下文。
    appendChatItem(chat, { id: item.id, author: '用户', text: item.text });
    const targets = orderTargets(chat, groupTargetsFor(agent, item.targetNames));
    if (targets.length === 0) { finishRound(agent, chat); return; }
    // @成员 / 指定目标：只让被指定的成员回复一次，不进入讨论模式的循环，也不会激活其他成员。
    // 讨论模式只对广播消息（targetNames=null：普通群聊消息 / @all）生效。
    const discussion = !Array.isArray(item.targetNames) && chat.discussion !== null && typeof chat.discussion === 'object' && chat.discussion.enabled === true;
    chat.round = { order: targets, index: 0, current: null, timer: null, pass: 1, discussion, halt: false };
    triggerNextInRound(agent, chat);
  };

  const runParallel = (agent, chat, item) => {
    appendChatItem(chat, { id: item.id, author: '用户', text: item.text });
    const targets = groupTargetsFor(agent, item.targetNames);
    if (targets.length === 0) { persistChat(agent, chat); return; }
    // 并行：先为所有目标一次性算好 delta，再同时触发（同一批成员看到的是同一份上下文）。
    const plans = targets.map((name) => ({ name, delta: deltaFor(chat, name) }));
    persistChat(agent, chat);
    for (const plan of plans) void sendGroupTrigger(agent, plan.name, plan.delta);
  };

  // item: { id, targetNames: string[] | null, text }；id 与时间线用户条目 id 一致，用于去重。
  const dispatchGroupItem = (agent, chat, item) => {
    syncChatTasks(agent, chat);
    if (chat.round !== null) {
      appendChatItem(chat, { id: item.id, author: '用户', text: item.text });
      chat.queue.push(item);
      // 当前回合/讨论进行中收到新的用户消息：让当前发言的成员说完就停下，优先处理这条新消息（新一轮/新讨论链）。
      chat.round.halt = true;
      persistChat(agent, chat);
      return;
    }
    if (chat.sequential || (chat.discussion !== null && typeof chat.discussion === 'object' && chat.discussion.enabled === true)) runSequentialRound(agent, chat, item);
    else runParallel(agent, chat, item);
  };

  // 用户消息直达某个/某些成员（@、/team say）：写入时间线 + 共享上下文，再触发目标（带共享上下文）。
  const sendUserDirect = async (agent, targetNames, displayTarget, text, id) => {
    if (!isGroupMode(agent)) return 0;
    const targets = groupTargetsFor(agent, targetNames);
    if (targets.length === 0) return 0;
    mirror(agent.session, {
      teamId: agent.id,
      kind: 'user',
      id,
      at: Date.now(),
      targetId: agent.id,
      targetName: displayTarget,
      text,
    });
    const chat = chatOf(agent);
    syncChatTasks(agent, chat);
    appendChatItem(chat, { id, author: '用户', text });
    const plans = targets.map((name) => ({ name, delta: deltaFor(chat, name) }));
    persistChat(agent, chat);
    let sent = 0;
    for (const plan of plans) { if (await sendGroupTrigger(agent, plan.name, plan.delta)) sent += 1; }
    return sent;
  };

  const onMemberClosing = (agent, memberName, text, entryId, taskId) => {
    const chat = chatOf(agent);
    syncChatTasks(agent, chat);
    if (text.length > 0) appendChatItem(chat, { id: entryId, author: memberName, text, ...(typeof taskId === 'string' && taskId.length > 0 ? { task: true, taskId } : {}) });
    const round = chat.round;
    if (round !== null && round.current === memberName) {
      round.current = null;
      if (round.timer) { clearTimeout(round.timer); round.timer = null; }
      if (round.halt === true) finishRound(agent, chat);
      else triggerNextInRound(agent, chat);
    }
  };

  // 解析团队页里的一条用户消息：普通消息/@all → 全体成员；@成员 → 只触发该成员。
  const parseGroupUserText = (members, raw) => {
    if (raw.startsWith('@')) {
      const rest = raw.slice(1);
      const names = members
        .filter((member) => member.role === 'teammate' && typeof member.name === 'string' && member.name.length > 0)
        .map((member) => member.name)
        .sort((a, b) => b.length - a.length);
      for (const name of names) {
        if (rest === name) continue;
        if (rest.startsWith(name) && /^\s/u.test(rest.slice(name.length))) {
          const body = rest.slice(name.length).trim();
          if (body.length > 0) return { matched: true, targetNames: [name], displayTarget: name, text: body, idPrefix: 'at' };
          break;
        }
      }
      const broadcast = /^(all|everyone)(?:\s+([\s\S]*))?$/u.exec(rest);
      if (broadcast !== null) {
        const body = (broadcast[2] ?? '').trim();
        if (body.length > 0) return { matched: true, targetNames: null, displayTarget: '团队', text: body, idPrefix: 'group' };
      }
      return { matched: false, targetNames: null, displayTarget: '团队', text: raw, idPrefix: 'group' };
    }
    return { matched: true, targetNames: null, displayTarget: '团队', text: raw, idPrefix: 'group' };
  };

  // 把解析好的群聊用户消息落库 + 分发（mirror 用户条目 → 共享上下文 → 触发成员）。
  const handleGroupParsed = (agent, parsed, sourceId) => {
    // 仅在团队讨论模式生效；未开启时不写时间线/不触发成员（调用方也已按模式门控）。
    if (!isGroupMode(agent)) return parsed;
    ensureLeadChatTool(agent);
    if (parsed.matched === false) {
      // 团队页/命令里 @ 了一个不存在的成员：不广播（避免误激活全体），也不发送；只留一条系统提示。
      // （对话里的未匹配 @ 在 applyControl 里已还原成给 lead 的普通消息，不会走到这里。）
      const token = (parsed.text.match(/^@(\S+)/u) ?? [])[1] ?? '';
      const hint = `没有找到成员${token ? ` ${token}` : ''}：这条 @ 消息没有发送，也没有触发任何成员。`;
      try {
        mirror(agent.session, { teamId: agent.id, kind: 'notice', id: `notice:${sourceId}`, at: Date.now(), text: hint });
      } catch (error) { log('warn', 'unmatched @ notice failed:', error?.message ?? String(error)); }
      return { ...parsed, hint };
    }
    const entryId = `${parsed.idPrefix}:${sourceId}`;
    try {
      mirror(agent.session, {
        teamId: agent.id,
        kind: 'user',
        id: entryId,
        at: Date.now(),
        targetId: agent.id,
        targetName: parsed.displayTarget,
        text: parsed.text,
      });
    } catch (error) { log('warn', 'group user timeline record failed:', error?.message ?? String(error)); }
    const chat = chatOf(agent);
    dispatchGroupItem(agent, chat, { id: entryId, targetNames: parsed.targetNames, text: parsed.text });
    return parsed;
  };

  // 团队页/命令群聊消息的统一入口（/team {op:'group'} 命令与客户端控制消息共用）。
  const handleGroupRaw = (agent, members, raw, sourceId) => {
    const parsed = parseGroupUserText(members, raw);
    return handleGroupParsed(agent, parsed, sourceId);
  };

  const setChatSequential = (agent, active) => {
    const chat = chatOf(agent);
    chat.sequential = active === true;
    if (!chat.sequential && chat.discussion !== null && typeof chat.discussion === 'object' && chat.discussion.enabled === true) {
      // 讨论模式依赖顺序回复：关闭顺序回复时同时关闭讨论模式，并让当前讨论链在我说完当前成员后停止。
      chat.discussion = { ...chat.discussion, enabled: false };
      if (chat.round !== null && chat.round.discussion === true) chat.round.halt = true;
    }
    persistChat(agent, chat);
  };

  // ── 成员结算通知处理：来自内置 subagent-settled 的权威收尾文本 ────────────────
  const handleSettlementNotice = (agent, message) => {
    try {
      const source = message?.source;
      if (source?.kind !== 'subagent-settled' || source?.form !== 'notice') return false;
      const id = typeof message.id === 'string' ? message.id : `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      if (handledNotices.has(id)) return true;
      handledNotices.add(id);
      if (handledNotices.size > 5000) handledNotices.clear();
      const senderId = typeof source.senderSessionId === 'string' ? source.senderSessionId : '';
      let members = [];
      try { members = ctx.agentTeams.listMembers(agent); } catch { members = []; }
      const member = members.find((candidate) => candidate.id === senderId && candidate.role === 'teammate');
      if (member === undefined) return false;
      // 该成员的这次收尾是否对应一次任务指派（任务回执）；无论内容是否完整都消费，避免错标后续群聊回复。
      const taskId = consumePendingTaskReply(member.id);
      const blocks = Array.isArray(message.content) ? message.content : [];
      const firstText = blocks.length > 0 && blocks[0]?.type === 'text' ? blocks[0].text : '';
      const incomplete = /was stopped before it finished|failed before it finished|ran out of room|declined the task|ended abnormally/.test(firstText);
      const text = incomplete ? '' : settledClosingText(message.content);
      const entryId = `closing:${id}`;
      if (text.length > 0) {
        try {
          mirror(agent.session, {
            teamId: agent.id,
            kind: 'reply',
            id: entryId,
            at: Date.now(),
            name: member.name,
            text,
            ...(typeof taskId === 'string' && taskId.length > 0 ? { task: true, taskId } : {}),
          });
        } catch (error) { log('warn', 'member reply timeline record failed:', error?.message ?? String(error)); }
      }
      onMemberClosing(agent, member.name, text, entryId, taskId);
      return true;
    } catch (error) {
      log('warn', 'settlement notice handling failed:', error?.message ?? String(error));
      return true;
    }
  };

  // ── 客户端控制消息：[[dsh-team-discussion]]{json}（经 session/prompt 送达，由 lead.send 拦截）──
  // 不写 inbox、不产生 turn、不写会话日志、不产生命令审计；若 lead.send 拦截失败则由 pre-step 兜底。
  const parseControl = (message) => {
    try {
      if (message?.role !== 'user' || message?.source?.kind !== 'user') return undefined;
      const content = Array.isArray(message.content) ? message.content : [];
      if (content.length !== 1 || content[0]?.type !== 'text' || typeof content[0].text !== 'string') return undefined;
      const raw = content[0].text;
      if (!raw.startsWith(CONTROL_PREFIX)) return undefined;
      const parsed = JSON.parse(raw.slice(CONTROL_PREFIX.length));
      if (!parsed || typeof parsed !== 'object' || typeof parsed.op !== 'string') return undefined;
      return parsed;
    } catch { return undefined; }
  };

  const makeCleanUserMessage = (message, text) => ({ ...message, content: [{ type: 'text', text }] });

  // 返回 'handled'（已消费）或 { clean }（unbox 成一条给 lead 的普通用户消息，用于对话里未匹配的 @）。
  const applyControl = (agent, control, message) => {
    try {
      if (control.op === 'group') {
        const raw = typeof control.text === 'string' ? control.text.trim() : '';
        if (raw.length === 0) return 'handled';
        let members = [];
        try { members = ctx.agentTeams.listMembers(agent); } catch { members = []; }
        if (!members.some((member) => member.role === 'teammate')) {
          return control.leadFallback === true ? { clean: makeCleanUserMessage(message, raw) } : 'handled';
        }
        const parsed = parseGroupUserText(members, raw);
        // 对话里的 @：匹配不到成员则还原成普通消息交给 lead；团队页里匹配不到按普通群消息广播。
        if (control.leadFallback === true && parsed.matched === false) return { clean: makeCleanUserMessage(message, raw) };
        handleGroupParsed(agent, parsed, `ctl-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`);
        return 'handled';
      }
      if (control.op === 'sequential') { setChatSequential(agent, control.active === true); return 'handled'; }
      return 'handled';
    } catch (error) {
      log('warn', 'control message failed:', error?.message ?? String(error));
      return 'handled';
    }
  };

  // ── 只读工具 team_read_chat：给 lead（主会话）按需读取最近群聊记录（不占常驻 token）─────────
  // 仅对“有 teammate 的 lead”安装；非团队会话没有这个工具。只读，不发送/不触发成员。
  const readGroupChat = (agent, limit) => {
    let entries = [];
    try {
      const state = ctx.sessionProjections.stateOf(agent.session, TIMELINE_KEY);
      entries = state && Array.isArray(state.timeline) ? [...state.timeline] : [];
    } catch { entries = []; }
    entries.sort((a, b) => (a.at - b.at) || (a.seq - b.seq));
    const items = [];
    for (const entry of entries) {
      if (!entry || typeof entry.text !== 'string' || entry.text.length === 0) continue;
      if (entry.kind === 'user') items.push({ author: '用户', text: entry.text });
      else if (entry.kind === 'message' && entry.senderName === '用户') items.push({ author: '用户', text: entry.text });
      else if (entry.kind === 'message' && entry.closing === true && typeof entry.senderName === 'string' && entry.senderName !== 'lead' && entry.senderName !== '用户') {
        items.push({ author: entry.senderName, text: entry.text, ...(entry.task === true ? { task: true } : {}) });
      } else if (entry.kind === 'task') items.push({ author: '系统', text: entry.text });
    }
    const n = Math.min(50, Math.max(1, Number.isInteger(limit) ? limit : 20));
    return { total: items.length, items: items.slice(-n) };
  };
  const formatChatForTool = (agent, limit) => {
    const { total, items } = readGroupChat(agent, limit);
    if (items.length === 0) return { count: 0, text: '团队群聊记录为空：当前还没有任何群聊消息。' };
    const lines = items.map((item) => `${item.author}${item.task === true ? '（任务）' : ''}：${item.text}`);
    return { count: items.length, text: `团队群聊记录（最近 ${items.length} 条，共 ${total} 条；只读，来自共享群聊上下文）：\n${lines.join('\n')}` };
  };
  const leadChatAgents = new WeakSet();
  const leadChatToolDisposers = new Map();
  const ensureLeadChatTool = (agent) => {
    if (agent === undefined || agent === null || leadChatAgents.has(agent)) return;
    try {
      // 只有团队讨论模式才安装只读群聊工具；未开启（原版 Agent Teams）的 lead 不增加工具。
      if (!isGroupMode(agent)) return;
      const membership = ctx.agentTeams.tryMembership(agent);
      if (membership === undefined || membership.role !== 'lead') return;
      let members = [];
      try { members = ctx.agentTeams.listMembers(agent); } catch { members = []; }
      if (!members.some((member) => member.role === 'teammate')) return;
      const tools = agent.ctx?.tools;
      if (!tools || typeof tools.register !== 'function') return;
      const dispose = tools.register(defineTool({
        name: 'team_read_chat',
        description: 'Read the recent team group-chat transcript (shared context: user messages, member replies, task updates). Use when you need to know what was discussed in the group chat; the lead is not a group participant. Read-only: sends nothing and triggers no member.',
        parameters: {
          limit: {
            type: 'integer',
            description: 'How many of the most recent chat items to read (1-50; default 20).',
          },
        },
        output: {
          schema: {
            type: 'object',
            additionalProperties: false,
            properties: {
              count: { type: 'integer', required: true, description: 'Number of chat items returned.' },
              text: { type: 'string', required: true, description: 'Formatted recent group chat transcript.' },
            },
          },
          render: (_args, value) => [{ type: 'text', text: value && typeof value.text === 'string' ? value.text : '' }],
        },
        async execute(args, exec) {
          const liveAgent = exec && exec.agent !== undefined ? exec.agent : agent;
          return formatChatForTool(liveAgent, args ? args.limit : undefined);
        },
      }));
      leadChatAgents.add(agent);
      if (typeof dispose === 'function') leadChatToolDisposers.set(agent, dispose);
      log('info', 'team_read_chat tool installed for lead');
    } catch (error) {
      log('warn', 'team_read_chat tool install failed:', error?.message ?? String(error));
    }
  };

  // 只读群聊工具的移除（关闭团队讨论模式 / agent 释放时）；再次开启可重新安装。
  const removeLeadChatTool = (agent) => {
    try {
      const dispose = leadChatToolDisposers.get(agent);
      if (dispose !== undefined) {
        leadChatToolDisposers.delete(agent);
        try { dispose(); } catch { /* ignore */ }
      }
      leadChatAgents.delete(agent);
    } catch { /* ignore */ }
  };

  // 只在团队讨论模式下给成员注入/移除“团队群聊”system prompt（未开启=原版成员）；并补齐/接管提示。
  const syncGroupPrompts = (rootAgent, enabled) => {
    try {
      const members = ctx.agentTeams.listMembers(rootAgent);
      for (const member of members) {
        if (!member || member.role !== 'teammate') continue;
        const live = ctx.agents.get(member.id);
        if (live === undefined) continue;
        if (enabled) {
          installGroupPrompt(live);
        } else {
          const dispose = groupSections.get(live);
          if (dispose !== undefined) {
            groupSections.delete(live);
            try { dispose(); } catch { /* ignore */ }
          }
        }
      }
    } catch (error) { log('warn', 'sync group prompts failed:', error?.message ?? String(error)); }
  };

  // 显式开启团队讨论模式（团队页开关 / /team {op:'mode',enabled:true}）：
  //  - mode='group' 持久化；补齐已有成员的“加入群聊”记录/任务同步；装群聊工具；给成员注入团队提示。
  const activateTeamMode = (agent) => {
    const chat = chatOf(agent);
    if (chat.mode !== 'group') {
      chat.mode = 'group';
      chat.round = null;
      chat.queue = [];
    }
    groupModeIds.add(agent.id);
    let members = [];
    try { members = ctx.agentTeams.listMembers(agent); } catch { members = []; }
    for (const member of members) {
      if (!member || member.role !== 'teammate' || typeof member.id !== 'string' || typeof member.name !== 'string') continue;
      try { mirror(agent.session, { teamId: agent.id, kind: 'join', id: `join:${member.id}`, at: Date.now(), name: member.name }); } catch { /* best effort */ }
    }
    syncChatTasks(agent, chat);
    persistChat(agent, chat);
    if (members.some((member) => member.role === 'teammate')) ensureLeadChatTool(agent);
    syncGroupPrompts(agent, true);
  };

  // 显式关闭团队讨论模式：停止当前群聊回合/清空队列、恢复原版 AI 私信/通知、移除工具与团队提示。
  // 返回 true 表示确实从开启切到关闭（写了 state 记录）；已经是关闭状态时不写任何插件记录。
  const deactivateTeamMode = (agent) => {
    if (!isGroupMode(agent)) {
      groupModeIds.delete(agent.id);
      removeLeadChatTool(agent);
      syncGroupPrompts(agent, false);
      return false;
    }
    const chat = chatOf(agent);
    if (chat.round !== null) {
      if (chat.round.timer) { clearTimeout(chat.round.timer); chat.round.timer = null; }
      chat.round = null;
    }
    chat.queue = [];
    chat.mode = null;
    groupModeIds.delete(agent.id);
    persistChat(agent, chat);
    removeLeadChatTool(agent);
    syncGroupPrompts(agent, false);
    return true;
  };

  // ── 团队服务守卫：仅“团队讨论模式”内禁止 AI→AI 私发消息；禁言成员不可被指派任务（对内置工具同样生效）──
  // 未开启团队讨论模式的团队（含只用内置 spawn_teammate 的会话）完全走原版 send_message/createTask/updateTask。
  const teamGuardPatches = [];
  const installTeamServiceGuards = () => {
    try {
      const team = ctx.agentTeams;
      if (team === undefined || team === null) return;
      const install = (methodName, markerKey, flagKey, wrap) => {
        if (rawTeam[methodName] === undefined || typeof team[methodName] !== 'function') return;
        // 旧插件实例遗留的包装：若当前方法仍是旧 wrapper，先还原 original；避免重载时叠加旧闭包。
        const previous = team[markerKey];
        if (previous && typeof previous === 'object' && previous.wrapper === team[methodName] && typeof previous.original === 'function') {
          team[methodName] = previous.original;
          try { delete team[markerKey]; } catch { /* ignore */ }
          try { delete team[flagKey]; } catch { /* ignore */ }
        } else if (team[flagKey] === true && previous === undefined) {
          // 旧版本（无 marker）遗留的守卫：无法还原原始方法，移除旧标志后按当前方法重新包装。
          try { delete team[flagKey]; } catch { /* ignore */ }
        }
        const original = team[methodName];
        const wrapper = wrap();
        team[methodName] = wrapper;
        try { team[markerKey] = { original, wrapper }; } catch { /* marker optional */ }
        team[flagKey] = true;
        teamGuardPatches.push({ team, methodName, markerKey, flagKey, wrapper, original });
      };
      install('sendMessage', '__dshTeamSendPatch', '__dshTeamSendGuard', () => async function guardedSendMessage(caller, request, ...rest) {
        const membership = team.tryMembership(caller);
        if (membership !== undefined && membership.role === 'teammate') {
          // 成员只存在于团队会话中；仅当 lead 开启了团队讨论模式时才禁止私发（内部触发成员使用 rawTeam.sendMessage）。
          const root = membership.root;
          if (root !== undefined && isGroupMode(root)) {
            throw new Error('团队群聊模式下成员不能私发消息；请直接在群聊中回复。');
          }
        }
        if (membership !== undefined && membership.role === 'lead') {
          // 仅“团队讨论模式 + 有 teammate”才禁止 lead 私发；未开启模式/非团队会话保持原版行为。
          if (isGroupMode(caller)) {
            const members = team.listMembers(caller);
            if (members.some((member) => member.role === 'teammate')) {
              throw new Error('团队群聊模式下不能私下给成员发消息；请直接在群聊中发言（所有成员共享上下文），或用派任务/任务板。');
            }
          }
        }
        return rawTeam.sendMessage(caller, request, ...rest);
      });
      install('createTask', '__dshTeamCreatePatch', '__dshTeamCreateGuard', () => async function guardedCreateTask(caller, request, ...rest) {
        const owner = request?.owner;
        if (typeof owner === 'string' && owner !== 'lead') {
          const membership = team.tryMembership(caller);
          if (membership !== undefined && membership.role === 'lead' && isGroupMode(caller)) {
            const members = team.listMembers(caller);
            if (members.some((member) => member.role === 'teammate') && mutedOf(caller).has(owner)) {
              throw new Error(`成员 "${owner}" 已被禁言，无法指派任务`);
            }
          }
        }
        return rawTeam.createTask(caller, request, ...rest);
      });
      install('updateTask', '__dshTeamUpdatePatch', '__dshTeamUpdateGuard', () => async function guardedUpdateTask(caller, request, ...rest) {
        const owner = request?.owner;
        if (typeof owner === 'string' && owner !== 'lead') {
          const membership = team.tryMembership(caller);
          if (membership !== undefined && membership.role === 'lead' && isGroupMode(caller)) {
            const members = team.listMembers(caller);
            if (members.some((member) => member.role === 'teammate') && mutedOf(caller).has(owner)) {
              throw new Error(`成员 "${owner}" 已被禁言，无法指派任务`);
            }
          }
        }
        return rawTeam.updateTask(caller, request, ...rest);
      });
    } catch (error) { log('warn', 'team service guards install failed:', error?.message ?? String(error)); }
  };

  // 事件监听：
  //  - lead 的用户消息（对话）→ 进共享上下文；
  //  - team/member → 补“加入群聊”提示（内置 spawn_teammate 建的成员也能显示）；
  //  - team/task → 把任务动态同步进共享上下文（系统项）。
  ctx.on('session/event', (session, event) => {
    try {
      const agent = ctx.agents.get(session.id);
      if (agent === undefined) return;
      const membership = ctx.agentTeams.tryMembership(agent);
      if (membership === undefined) return;
      // 成员会话里用户直接发的消息：不广播、不触发其他成员，但记入 lead 时间线与共享上下文（用户 → 该成员），
      // 并推进该成员自己的 seen（避免下一次群聊触发时重复附带）；只有团队讨论模式才采集。
      if (membership.role === 'teammate') {
        const root = membership.root;
        if (root === undefined || !isGroupMode(root)) return;
        // 成员会话里出现显式模型选择（我们的 selectForNextRequest 或成员原生模型选择器）→ 同步到 lead 的持久映射，
        // 保证该成员之后被重建时仍使用这个模型；同值不重复写。
        if (event?.type === 'model/selection') {
          const chosen = cloneModelSelection(event.data);
          if (chosen !== undefined) rememberMemberModel(root, membership.name, chosen);
          return;
        }
        if (event?.type !== 'user/message') return;
        const data = event.data;
        if (data?.source?.kind !== 'user') return;
        const text = contentText(data.content);
        if (text.length === 0) return;
        const messageId = typeof data.id === 'string' ? data.id : event.seq;
        const entryId = `member-user:${messageId}`;
        try {
          mirror(root.session, {
            teamId: root.id,
            kind: 'user',
            id: entryId,
            at: Date.now(),
            targetId: agent.id,
            targetName: membership.name,
            text,
          });
        } catch (error) { log('warn', 'member direct user timeline record failed:', error?.message ?? String(error)); }
        const chat = chatOf(root);
        appendChatItem(chat, { id: entryId, author: '用户', text });
        // 该成员已经在自己的会话里看到这条消息；只推进它自己的已读游标，其他成员下次触发时会看到。
        chat.seen.set(membership.name, chat.items.length);
        persistChat(root, chat);
        ensureLeadChatTool(root);
        return;
      }
      if (membership.role !== 'lead') return;
      // 未开启团队讨论模式：不采集/不镜像/不装工具，保持原版（会话日志里不写任何插件记录）。
      if (!isGroupMode(agent)) return;
      if (event?.type === 'user/message') {
        const data = event.data;
        if (data?.source?.kind !== 'user') return;
        // 仅团队会话（有 teammate）才采集共享上下文；非团队会话不建 chat、不写任何记录。
        let hasTeam = false;
        try { hasTeam = ctx.agentTeams.listMembers(agent).some((member) => member.role === 'teammate'); } catch { hasTeam = false; }
        if (!hasTeam) return;
        ensureLeadChatTool(agent);
        const text = contentText(data.content);
        if (text.length > 0) appendChatItem(chatOf(agent), { id: `user:${typeof data.id === 'string' ? data.id : event.seq}`, author: '用户', text });
        return;
      }
      if (event?.type === 'team/member') {
        const data = event.data;
        const member = data?.member;
        if (!member || typeof member.id !== 'string' || typeof member.name !== 'string') return;
        if (member.id === agent.id) return;
        if (member.role !== undefined && member.role !== 'teammate') return;
        try {
          mirror(agent.session, { teamId: agent.id, kind: 'join', id: `join:${member.id}`, at: Date.now(), name: member.name });
        } catch (error) { log('warn', 'join timeline record failed:', error?.message ?? String(error)); }
        ensureLeadChatTool(agent);
        queueMicrotask(() => { try { ensureLeadChatTool(agent); } catch { /* best effort */ } });
        return;
      }
      if (event?.type === 'team/task') {
        let membersNow = [];
        try { membersNow = ctx.agentTeams.listMembers(agent); } catch { membersNow = []; }
        if (!membersNow.some((member) => member.role === 'teammate')) return;
        // 任务进入 in_progress 且由某成员负责 → 该成员的下一次收尾回复是任务回执（打“任务”标记）。
        const task = event.data?.task;
        if (task && typeof task.id === 'string' && task.status === 'in_progress' && typeof task.ownerId === 'string') {
          const owner = membersNow.find((member) => member.role === 'teammate' && member.id === task.ownerId);
          if (owner !== undefined) markPendingTaskReply(owner.id, task.id);
        }
        queueMicrotask(() => {
          try { syncChatTasks(agent, chatOf(agent)); } catch { /* best effort */ }
        });
      }
    } catch (error) {
      log('warn', 'team event listener failed:', error?.message ?? String(error));
    }
  });

  // ── 3. 默认团队提示词 + 每成员模型 ─────────────────────────────────────────
  // 给每个团队成员（teammate）的 system prompt 增加一段“团队群聊”提示，让它知道自己在团队中、
  // 上下文共享、直接回复群聊、不要私下互发消息；因任务/唤醒等其它原因进入回合时也能看到这段提示。
  const groupSections = new Map();
  const installGroupPrompt = (agent) => {
    if (groupSections.has(agent)) return;
    try {
      const membership = ctx.agentTeams.tryMembership(agent);
      if (membership === undefined || membership.role !== 'teammate') return;
      // 只有在团队讨论模式（lead 的 mode === 'group'）里才给成员注入团队群聊提示；未开启=原版成员。
      const root = membership.root;
      if (root === undefined || !isGroupMode(root)) return;
      const systemPrompt = agent.ctx?.systemPrompt;
      if (!systemPrompt || typeof systemPrompt.section !== 'function') return;
      const baseOrder = typeof systemPrompt.getSectionOrder === 'function' ? systemPrompt.getSectionOrder('TEAM_POLICY') : 600;
      const dispose = systemPrompt.section({
        name: 'team-discussion:group',
        order: (typeof baseOrder === 'number' ? baseOrder : 600) + 1,
        text: TEAM_GROUP_PROMPT(membership.name, memberDescriptionFor(root, membership.name)),
      });
      groupSections.set(agent, dispose);
    } catch (error) {
      log('warn', 'group prompt install failed:', error?.message ?? String(error));
    }
  };
  // 修改职责描述/成员重建后刷新提示词段：先 dispose 旧段再按最新描述重新注册（下一回合生效）。
  const refreshGroupPrompt = (agent) => {
    try {
      const dispose = groupSections.get(agent);
      if (dispose !== undefined) {
        groupSections.delete(agent);
        try { dispose(); } catch { /* ignore */ }
      }
    } catch { /* ignore */ }
    installGroupPrompt(agent);
  };

  // 给 lead 的 Agent 装一层发送拦截（在消息进入 inbox / 唤醒 lead 之前）：
  //  - 团队成员的 subagent-settled 结算通知：消费其权威收尾文本（写 reply/共享上下文/推进顺序），不投递给 lead；
  //  - 来自团队成员的 agent-message 私信：丢弃（服务守卫已从源头禁止）；
  //  - 客户端控制消息（[[dsh-team-discussion]]{...}）：直接执行群聊/顺序等控制，不进入 inbox、不产生 turn/日志；
  //    「对话」里未匹配成员的 @ 会 unbox 成普通用户消息交给 lead。
  // 普通（非团队）subagent 的通知与普通用户消息照常投递。若本拦截安装失败，pre-step 有等价兜底。
  // 恢复某个 agent 的 send 包装（agent/disposed、插件卸载、或新插件实例重新应用前）。
  // 仅当当前 send 仍是我们装的 wrapper 时才恢复 original，避免覆盖后续其他插件/DSH 的包装。
  const restoreSendPatch = (agent, markerKey, map) => {
    try {
      if (!agent) { if (map) map.delete(agent); return; }
      const marker = agent[markerKey];
      const entry = map ? map.get(agent) : undefined;
      const wrapper = marker && typeof marker === 'object' ? marker.wrapper : (entry ? entry.wrapper : undefined);
      const original = marker && typeof marker === 'object' && typeof marker.original === 'function'
        ? marker.original
        : (entry ? entry.original : undefined);
      if (typeof original === 'function' && wrapper !== undefined && agent.send === wrapper) agent.send = original;
      try { if (marker !== undefined) delete agent[markerKey]; } catch { /* ignore */ }
      if (map) map.delete(agent);
    } catch { if (map) { try { map.delete(agent); } catch { /* ignore */ } } }
  };
  const patchLeadNotices = (agent) => {
    if (patchedLeadAgents.has(agent)) return;
    try {
      const membership = ctx.agentTeams.tryMembership(agent);
      if (membership === undefined || membership.role !== 'lead') return;
      if (typeof agent.send !== 'function') return;
      // 旧插件实例（热更新）留下的包装：先还原，避免双层包装与旧闭包。
      restoreSendPatch(agent, LEAD_SEND_PATCH, patchedLeadAgents);
      const originalSend = agent.send;
      agent.send = function (message, target, wakeup) {
        try {
          const source = message?.source;
          const kind = source?.kind;
          // 只有“团队讨论模式”开启的 lead 会话才拦截成员通知/私信/控制消息；未开启（原版 Agent Teams）完全透传。
          const group = isGroupMode(agent);
          if (group && kind === 'subagent-settled' && source?.form === 'notice') {
            const senderId = typeof source?.senderSessionId === 'string' ? source.senderSessionId : '';
            if (senderId.length > 0) {
              const members = ctx.agentTeams.listMembers(agent);
              if (members.some((member) => member.id === senderId && member.role === 'teammate')) {
                handleSettlementNotice(agent, message);
                return undefined;
              }
            }
          } else if (group && kind === 'agent-message') {
            const senderId = typeof source?.senderSessionId === 'string' ? source.senderSessionId : '';
            if (senderId.length > 0) {
              const members = ctx.agentTeams.listMembers(agent);
              if (members.some((member) => member.id === senderId && member.role === 'teammate')) return undefined;
            }
          } else if (kind === 'user') {
            // 团队讨论模式下的 [[dsh-team-discussion]] 控制消息（团队页发送/对话 @ 拦截）。
            // 非团队/模式关闭：字面前缀按普通用户消息交给 lead（原版）；若收到本插件的 group 控制消息
            // （例如客户端缓存竞态刚关闭模式），还原成纯文本交给 lead，避免把控制 JSON 暴露给模型/用户。
            const control = parseControl(message);
            if (control !== undefined) {
              if (!group) {
                // 只对“曾经/现在是团队 lead 的会话”（有 teammate）做防御性还原；普通/非团队会话手打的字面控制前缀
                // 必须原样交给 lead，保持原版行为不变。
                let teamLead = false;
                try {
                  const membership = ctx.agentTeams.tryMembership(agent);
                  if (membership !== undefined && membership.role === 'lead') {
                    teamLead = ctx.agentTeams.listMembers(agent).some((member) => member.role === 'teammate');
                  }
                } catch { teamLead = false; }
                if (teamLead && control.op === 'group' && typeof control.text === 'string') {
                  return originalSend.call(this, makeCleanUserMessage(message, control.text), target, wakeup);
                }
                return originalSend.call(this, message, target, wakeup);
              }
              const outcome = applyControl(agent, control, message);
              if (outcome !== 'handled' && outcome && outcome.clean !== undefined) {
                return originalSend.call(this, outcome.clean, target, wakeup);
              }
              return undefined;
            }
          }
        } catch (error) { log('warn', 'lead send interception failed:', error?.message ?? String(error)); }
        return originalSend.call(this, message, target, wakeup);
      };
      try { agent[LEAD_SEND_PATCH] = { original: originalSend, wrapper: agent.send }; } catch { /* marker optional */ }
      patchedLeadAgents.set(agent, { original: originalSend, wrapper: agent.send });
    } catch (error) {
      log('warn', 'lead send interception install failed:', error?.message ?? String(error));
    }
  };

  // 给成员的 Agent 装一层发送拦截：新建成员时的“静默待命”哨兵初始消息只入 inbox、不唤醒
  // （spawn 的初始 prompt 检查可正常通过，但不产生 turn / 模型调用）；真实消息到来时先清掉待命哨兵。
  // 只匹配 STANDBY_MARKER；其它消息（群聊触发、任务通知、自定义初始任务）完全透传。
  const clearPendingStandby = (agent) => {
    const ids = standbyIds.get(agent);
    if (ids === undefined) return;
    standbyIds.delete(agent);
    for (const id of ids) {
      try { if (agent.inbox && typeof agent.inbox.remove === 'function') agent.inbox.remove(id); } catch { /* ignore */ }
    }
  };
  const patchTeammateSend = (agent) => {
    if (patchedTeammateAgents.has(agent)) return;
    try {
      const membership = ctx.agentTeams.tryMembership(agent);
      if (membership === undefined || membership.role !== 'teammate') return;
      if (typeof agent.send !== 'function') return;
      // 旧插件实例（热更新）留下的包装：先还原，避免双层包装与旧闭包。
      restoreSendPatch(agent, TEAMMATE_SEND_PATCH, patchedTeammateAgents);
      const originalSend = agent.send;
      agent.send = function (message, target, wakeup) {
        try {
          if (isStandbyMessage(message)) {
            let ids = standbyIds.get(agent);
            if (ids === undefined) { ids = new Set(); standbyIds.set(agent, ids); }
            if (typeof message?.id === 'string') ids.add(message.id);
            // 强制不唤醒：消息留在 inbox 里（初始 prompt 检查认为已接收），但没有 turn、没有模型调用。
            return originalSend.call(this, message, target, false);
          }
          clearPendingStandby(agent);
        } catch (error) { log('warn', 'teammate send interception failed:', error?.message ?? String(error)); }
        return originalSend.call(this, message, target, wakeup);
      };
      try { agent[TEAMMATE_SEND_PATCH] = { original: originalSend, wrapper: agent.send }; } catch { /* marker optional */ }
      patchedTeammateAgents.set(agent, { original: originalSend, wrapper: agent.send });
    } catch (error) {
      log('warn', 'teammate send interception install failed:', error?.message ?? String(error));
    }
  };

  const pendingModels = new Map();
  const pendingKey = (rootId, memberName) => `${rootId}\u0000${memberName}`;
  const cloneModelSelection = (sel) => (sel && typeof sel === 'object' && typeof sel.provider === 'string' && typeof sel.model === 'string'
    ? { provider: sel.provider, model: sel.model, ...(typeof sel.reasoningEffort === 'string' && sel.reasoningEffort.length > 0 ? { reasoningEffort: sel.reasoningEffort } : {}) }
    : undefined);
  const sameModelSelection = (left, right) => left !== undefined && right !== undefined
    && left.provider === right.provider && left.model === right.model && left.reasoningEffort === right.reasoningEffort;
  const currentModelSelection = (agent) => {
    try {
      const state = ctx.sessionProjections.stateOf(agent.session, 'modelSelection');
      return cloneModelSelection(state?.pending ?? state?.lastUsed);
    } catch { return undefined; }
  };
  // 成员会话自己历史上最后一次显式 model/selection（插件 spawn/setModel 写入的，或成员原生模型选择器写入的）。
  // 用于恢复旧数据：此前映射在应用一次后被清除，成员 agent 重建后会退回父/默认模型；有显式选择时应恢复它。
  const latestExplicitModelSelection = (agent) => {
    try {
      const session = agent?.session;
      if (!session || typeof session.snapshotEvents !== 'function') return undefined;
      const inherited = Number.isInteger(session.inheritedEventCount) && session.inheritedEventCount > 0 ? session.inheritedEventCount : 0;
      const events = session.snapshotEvents(inherited);
      if (!Array.isArray(events)) return undefined;
      for (let i = events.length - 1; i >= 0; i -= 1) {
        const event = events[i];
        if (event && event.type === 'model/selection') {
          const selection = cloneModelSelection(event.data);
          if (selection !== undefined) return selection;
        }
      }
    } catch { /* best effort */ }
    return undefined;
  };
  // 把成员模型选择持久记录到 lead 的 chat.memberModels（落盘 state、公开到 wire）；与当前映射相同则不写。
  const rememberMemberModel = (root, name, selection) => {
    try {
      if (typeof name !== 'string' || name.length === 0) return;
      const chat = chatOf(root);
      if (!chat.memberModels || typeof chat.memberModels !== 'object') chat.memberModels = {};
      if (sameModelSelection(chat.memberModels[name], selection)) return;
      chat.memberModels[name] = { ...selection };
      persistChat(root, chat);
    } catch (error) { log('warn', 'remember member model failed:', error?.message ?? String(error)); }
  };
  // 把模型选择应用到成员（selectForNextRequest 写 member session 的 model/selection 事件并设置下一次请求的模型）。
  const applyModelSelection = (agent, selection) => {
    try {
      const controller = ctx.get('sessionController');
      const setter = controller?.agents?.selectForNextRequest;
      if (typeof setter !== 'function') {
        log('warn', 'cannot apply member model: sessionController.agents.selectForNextRequest is unavailable; member keeps its previous model');
        return false;
      }
      setter.call(controller.agents, agent, selection);
      return true;
    } catch (error) {
      log('warn', 'member model selection failed:', error?.message ?? String(error));
      return false;
    }
  };

  ctx.on('agent/created', ({ agent }) => {
    patchLeadNotices(agent);
    patchTeammateSend(agent);
    installGroupPrompt(agent);
    try { ensureLeadChatTool(agent); } catch { /* best effort */ }
    try {
      const membership = ctx.agentTeams.tryMembership(agent);
      if (membership === undefined || membership.role !== 'teammate') return;
      const root = membership.root;
      // 只有团队讨论模式才管理成员模型映射（模式关闭=原版 Agent Teams：不写 mirror/不接管模型）。
      if (!isGroupMode(root)) return;
      const key = pendingKey(root.id, membership.name);
      let selection;
      // 1) lead 的持久成员模型映射（setModel/spawn/成员原生选择器同步）——每次成员 agent 重建都要重新安装；
      //    DSH subagent 子会话重建时默认按父/默认模型创建，不会自动沿用成员会话里的历史选择，所以这里绝不能清除。
      try {
        const chat = chatOf(root);
        const wanted = chat.memberModels && typeof chat.memberModels === 'object' ? chat.memberModels[membership.name] : undefined;
        selection = cloneModelSelection(wanted);
      } catch { /* fall back below */ }
      // 2) 刚 spawn 时暂存的模型（首回合；随后由 runSpawn 写入持久映射，或在 session/event 中同步）。
      const pending = pendingModels.get(key);
      if (pending !== undefined) {
        pendingModels.delete(key);
        if (selection === undefined) selection = cloneModelSelection(pending);
      }
      // 3) 旧数据恢复：没有映射但成员会话里有显式 model/selection（之前被清掉映射的 spawn/setModel 选择）。
      if (selection === undefined) {
        const lastExplicit = latestExplicitModelSelection(agent);
        if (lastExplicit !== undefined) { selection = lastExplicit; rememberMemberModel(root, membership.name, selection); }
      }
      if (selection === undefined) return;
      // 总是安装选择（不因成员会话投影里 lastUsed 相同就跳过：新 agent 的 ctx 还没有安装模型选择）。
      applyModelSelection(agent, selection);
      // 确保映射持久化（spawn pending/旧数据恢复路径；已有相同映射时 rememberMemberModel 不重复写）。
      rememberMemberModel(root, membership.name, selection);
    } catch (error) {
      log('warn', 'member model selection failed:', error?.message ?? String(error));
    }
  });
  ctx.on('agent/disposed', ({ agent }) => {
    const dispose = groupSections.get(agent);
    if (dispose !== undefined) {
      groupSections.delete(agent);
      try { dispose(); } catch { /* ignore */ }
    }
    const chatToolDispose = leadChatToolDisposers.get(agent);
    if (chatToolDispose !== undefined) {
      leadChatToolDisposers.delete(agent);
      try { chatToolDispose(); } catch { /* ignore */ }
    }
    // 恢复该 agent 的 send 包装，并清掉按 agent 累积的内存状态/定时器（长运行宿主避免泄漏）。
    restoreSendPatch(agent, LEAD_SEND_PATCH, patchedLeadAgents);
    restoreSendPatch(agent, TEAMMATE_SEND_PATCH, patchedTeammateAgents);
    try {
      const chat = groupChats.get(agent.id);
      if (chat && chat.round && chat.round.timer) {
        clearTimeout(chat.round.timer);
        chat.round.timer = null;
      }
      groupChats.delete(agent.id);
      muteCache.delete(agent.id);
      groupModeIds.delete(agent.id);
      leadChatAgents.delete(agent);
      for (const key of [...pendingModels.keys()]) {
        if (typeof key === 'string' && key.startsWith(agent.id + '\u0000')) pendingModels.delete(key);
      }
    } catch { /* ignore */ }
  });
  for (const agent of ctx.agents.list()) {
    patchLeadNotices(agent);
    patchTeammateSend(agent);
    installGroupPrompt(agent);
    try { ensureLeadChatTool(agent); } catch { /* best effort */ }
  }
  // 团队服务守卫最后安装（保证 rawTeam 捕获的是未包装的原方法）。
  installTeamServiceGuards();

  // ── 4. pre-step 兜底：仅当 lead.send 拦截未安装时，消费团队控制消息与成员结算通知 ──────
  // 正常路径下这些消息在 lead.send 处已被处理，不会进入 inbox/pre-step；这里只保证降级时功能仍可用。
  ctx.on('agent/pre-step', async (payload, next) => {
    try {
      const agent = payload.agent;
      if (agent === undefined) return next();
      const membership = ctx.agentTeams.tryMembership(agent);
      if (membership === undefined) return next();
      const claimed = Array.isArray(payload.messages) ? payload.messages : [];
      if (claimed.length === 0) return next();
      if (membership.role === 'teammate') {
        // 冷启动/补装：只有团队讨论模式才注入团队群聊提示（installGroupPrompt 内部按 root 的 mode 门控）。
        try { installGroupPrompt(agent); } catch { /* best effort */ }
        // 成员的“静默待命”哨兵：只有在建成员/冷启动时才可能进入 turn（正常路径在 send 处就不唤醒）。
        // 只含哨兵 → 以空消息结束这一轮（不调用模型、不产生回复）；哨兵+真实消息 → 丢弃哨兵后正常处理真实消息。
        if (!claimed.some(isStandbyMessage)) return next();
        const decision = await next();
        if (!decision || decision.kind !== 'enter') return decision ?? { kind: 'reject' };
        const realClaimed = claimed.filter((message) => !isStandbyMessage(message));
        if (realClaimed.length === 0) return { ...decision, messages: [] };
        return { ...decision, messages: (Array.isArray(decision.messages) ? decision.messages : []).filter((message) => !isStandbyMessage(message)) };
      }
      if (membership.role !== 'lead') return next();
      let members = [];
      try { members = ctx.agentTeams.listMembers(agent); } catch { members = []; }
      // 仅“团队讨论模式 + 有 teammate”才启用兜底；未开启模式/非团队会话直接走原版 pre-step。
      if (!isGroupMode(agent)) return next();
      if (!members.some((member) => member.role === 'teammate')) return next();
      ensureLeadChatTool(agent);
      const memberIds = new Set(members.filter((member) => member.role === 'teammate').map((member) => member.id));
      const consumed = new Set();
      const unboxed = new Map(); // message.id -> clean user message
      let hasWork = false;
      for (const message of claimed) {
        if (message?.role !== 'user' || typeof message.id !== 'string') continue;
        const source = message.source;
        if ((source?.kind === 'subagent-settled' && source?.form === 'notice') || source?.kind === 'agent-message') {
          const senderId = typeof source?.senderSessionId === 'string' ? source.senderSessionId : '';
          if (memberIds.has(senderId)) {
            if (source.kind === 'subagent-settled') handleSettlementNotice(agent, message);
            consumed.add(message.id);
            hasWork = true;
          }
          continue;
        }
        if (source?.kind === 'user') {
          const control = parseControl(message);
          if (control !== undefined) {
            const outcome = applyControl(agent, control, message);
            if (outcome !== 'handled' && outcome && outcome.clean !== undefined) unboxed.set(message.id, outcome.clean);
            else consumed.add(message.id);
            hasWork = true;
          }
        }
      }
      if (!hasWork) return next();
      const decision = await next();
      if (!decision || decision.kind !== 'enter') return decision ?? { kind: 'reject' };
      const remaining = [];
      for (const message of Array.isArray(decision.messages) ? decision.messages : []) {
        if (message?.role === 'user' && typeof message.id === 'string') {
          if (consumed.has(message.id)) continue;
          if (unboxed.has(message.id)) { remaining.push(unboxed.get(message.id)); continue; }
        }
        remaining.push(message);
      }
      if (payload.step === 1 && claimed.length === consumed.size && unboxed.size === 0) return { kind: 'reject' };
      return { ...decision, messages: remaining };
    } catch (error) {
      log('warn', 'pre-step fallback failed:', error?.message ?? String(error));
      return next();
    }
  });

  // ── 5. /team 命令：界面按钮与文字命令共用 ──────────────────────────────────
  const memberError = (members, name, { allowLead = false } = {}) => {
    const member = members.find((candidate) => candidate.name === name);
    if (member === undefined) return `成员 "${name}" 不存在`;
    if (member.role === 'lead' && !allowLead) return '不能把该操作的目标设为 lead';
    if (member.status === 'failed') return `成员 "${name}" 创建失败，无法使用`;
    return undefined;
  };

  const notifyOwner = async (agent, ownerName, task, note, signal) => {
    try {
      // 用未包装的 teamSend：团队服务守卫禁止 lead 经公开 sendMessage 私发消息（内部触发除外）。
      await teamSend(agent, {
        target: ownerName,
        content: [{
          type: 'text',
          text: `【任务指派】你被指派了任务 ${task.id}「${task.subject}」。\n${task.description}${note ? `\n${note}` : ''}\n\n请先用 team_task_get 查看完整任务，再按任务板流程执行；完成后用 team_task_update 把任务标记为 completed。`,
        }],
        // sendMessage 内部会 AbortSignal.any([request.signal, ...])，signal 必传。
        signal: signal ?? new AbortController().signal,
      });
      // 任务指派通知已送达：该成员下一次收尾回复应带“任务”标记（任务进入 in_progress 时也会兜底入队）。
      try {
        const ownerMember = ctx.agentTeams.listMembers(agent).find((member) => member.role === 'teammate' && member.name === ownerName);
        if (ownerMember !== undefined) markPendingTaskReply(ownerMember.id, task.id);
      } catch { /* best effort */ }
      return undefined;
    } catch (error) {
      return error?.message ?? String(error);
    }
  };

  const runSpawn = async (agent, request, signal) => {
    const checked = validateMemberName(request.name);
    if (checked.error !== undefined) return { kind: 'error', text: checked.error };
    const memberName = checked.name;
    // 除成员名外全部选填：职责默认“团队成员：<名>”，初始任务默认“已就绪，等待群聊消息”，模型默认继承 lead。
    const description = typeof request.description === 'string' && request.description.trim().length > 0
      ? request.description.trim()
      : `${DEFAULT_ROLE}：${memberName}`;
    const customPrompt = typeof request.prompt === 'string' && request.prompt.trim().length > 0
      ? request.prompt.trim()
      : '';
    // 初始消息：
    //  - 没有填初始任务 → 只发“静默待命”哨兵（只入 inbox 不唤醒；不调用模型、不产生“已就绪”回复，
    //    团队提示词仍在成员的 system prompt 里）；
    //  - 填了初始任务 → 团队提示词 + 初始任务，成员创建后立即按任务开始（会调用模型）。
    const prompt = customPrompt.length > 0
      ? `${TEAM_GROUP_PROMPT(memberName, description)}\n\n初始任务：${customPrompt}`
      : STANDBY_MARKER;
    const context = request.context === 'fork' ? 'fork' : 'fresh';
    if (description.length > 200) return { kind: 'error', text: '职责描述最多 200 个字符' };
    const existing = ctx.agentTeams.listMembers(agent);
    if (existing.some((member) => member.name === memberName)) return { kind: 'error', text: `成员名 "${memberName}" 已存在` };

    let selection;
    if (request.model !== undefined && request.model !== null) {
      const provider = typeof request.model.provider === 'string' ? request.model.provider.trim() : '';
      const model = typeof request.model.model === 'string' ? request.model.model.trim() : '';
      if (provider.length === 0 || model.length === 0) return { kind: 'error', text: '模型需要 provider 与 model' };
      try {
        const resolved = await ctx.llm.resolveCallConfig({
          provider,
          model,
          ...(typeof request.model.reasoningEffort === 'string' && request.model.reasoningEffort.length > 0
            ? { reasoningEffort: request.model.reasoningEffort }
            : {}),
        });
        selection = {
          provider: resolved.provider,
          model: resolved.model,
          ...(resolved.reasoningEffort === undefined ? {} : { reasoningEffort: resolved.reasoningEffort }),
        };
      } catch (error) {
        return { kind: 'error', text: `模型不可用：${error?.message ?? String(error)}` };
      }
    }

    const key = pendingKey(agent.id, memberName);
    if (selection !== undefined) pendingModels.set(key, selection);
    try {
      const result = await ctx.agentTeams.spawnTeammate(agent, {
        name: memberName,
        description,
        prompt: [{ type: 'text', text: prompt }],
        context,
        provider: context === 'fork' ? 'fork' : 'spawn',
        signal,
      });
      const member = result.member;
      // 群聊时间线只记一条“加入群聊”；初始任务/提示词属于内部触发，不再显示成 lead→成员 的私信。
      try {
        mirror(agent.session, { teamId: agent.id, kind: 'join', id: `join:${member.id}`, at: Date.now(), name: memberName });
      } catch { /* join notice is optional */ }
      // 选择了模型则持久记录到 lead 的 memberModels：成员 agent 之后被重建时仍按该模型安装（DSH 子会话重建默认继承父/默认模型）。
      if (selection !== undefined) rememberMemberModel(agent, memberName, selection);
      // 职责描述：持久记录到 lead 的 memberDescriptions（可随时再编辑），并刷新在线成员的系统提示词（让新职责立即进入其上下文）。
      rememberMemberDescription(agent, memberName, description);
      try {
        const liveMember = ctx.agents.get(member.id);
        if (liveMember !== undefined) refreshGroupPrompt(liveMember);
      } catch { /* best effort */ }
      // 首个成员出现后给 lead 安装只读群聊工具 team_read_chat（按需读取，不占常驻 token）。
      try { ensureLeadChatTool(agent); } catch { /* best effort */ }
      const modelNote = selection === undefined
        ? '（继承 lead 模型）'
        : `（${selection.provider}/${selection.model}${selection.reasoningEffort ? ` · ${selection.reasoningEffort}` : ''}）`;
      return { kind: 'success', text: `已创建成员 ${memberName}${modelNote}` };
    } catch (error) {
      return { kind: 'error', text: `创建成员失败：${error?.message ?? String(error)}` };
    } finally {
      pendingModels.delete(key);
    }
  };

  const runAssign = async (agent, request, signal) => {
    const subject = typeof request.subject === 'string' ? request.subject.trim() : '';
    const description = typeof request.description === 'string' ? request.description.trim() : '';
    const owner = typeof request.owner === 'string' && request.owner.trim().length > 0 ? request.owner.trim() : undefined;
    if (subject.length === 0 || subject.length > 200) return { kind: 'error', text: '任务标题需为 1–200 个字符' };
    if (description.length === 0 || description.length > 16384) return { kind: 'error', text: '任务描述需为 1–16384 个字符' };
    const members = ctx.agentTeams.listMembers(agent);
    if (owner !== undefined) {
      const problem = memberError(members, owner, { allowLead: true });
      if (problem !== undefined) return { kind: 'error', text: problem };
      if (owner !== 'lead' && mutedOf(agent).has(owner)) return { kind: 'error', text: `成员 "${owner}" 已被禁言，无法指派任务` };
    }
    const created = await ctx.agentTeams.createTask(agent, { subject, description });
    if (owner === undefined) return { kind: 'success', text: `已创建任务 ${created.id}（未指派）`, taskId: created.id };
    let assigned;
    try {
      assigned = await ctx.agentTeams.updateTask(agent, {
        taskId: created.id,
        expectedRevision: created.revision,
        action: 'reassign',
        owner,
      });
    } catch (error) {
      return { kind: 'error', text: `任务 ${created.id} 已创建，但指派失败：${error?.message ?? String(error)}` };
    }
    let notifyProblem;
    if (owner !== 'lead') notifyProblem = await notifyOwner(agent, owner, assigned, undefined, signal);
    return {
      kind: 'success',
      text: `已创建任务 ${created.id} 并指派给 ${owner}${notifyProblem === undefined ? '' : `（通知发送失败：${notifyProblem}）`}`,
      taskId: created.id,
    };
  };

  const runTaskAction = async (agent, op, request, signal) => {
    const taskId = typeof request.taskId === 'string' ? request.taskId.trim() : '';
    if (taskId.length === 0) return { kind: 'error', text: '缺少 taskId' };
    const current = ctx.agentTeams.getTask(agent, taskId);
    if (op === 'reassignTask') {
      const owner = typeof request.owner === 'string' && request.owner.trim().length > 0 ? request.owner.trim() : undefined;
      if (owner !== undefined) {
        const problem = memberError(ctx.agentTeams.listMembers(agent), owner, { allowLead: true });
        if (problem !== undefined) return { kind: 'error', text: problem };
        if (owner !== 'lead' && mutedOf(agent).has(owner)) return { kind: 'error', text: `成员 "${owner}" 已被禁言，无法指派任务` };
      }
      const updated = await ctx.agentTeams.updateTask(agent, {
        taskId,
        expectedRevision: current.revision,
        action: 'reassign',
        ...(owner === undefined ? {} : { owner }),
      });
      let notifyProblem;
      if (owner !== undefined && owner !== 'lead') notifyProblem = await notifyOwner(agent, owner, updated, undefined, signal);
      return {
        kind: 'success',
        text: owner === undefined ? `任务 ${taskId} 已取消指派` : `任务 ${taskId} 已指派给 ${owner}${notifyProblem === undefined ? '' : `（通知发送失败：${notifyProblem}）`}`,
      };
    }
    if (op === 'completeTask') {
      await ctx.agentTeams.updateTask(agent, { taskId, expectedRevision: current.revision, action: 'complete' });
      return { kind: 'success', text: `任务 ${taskId} 已标记完成` };
    }
    if (op === 'reopenTask') {
      await ctx.agentTeams.updateTask(agent, { taskId, expectedRevision: current.revision, action: 'reopen' });
      return { kind: 'success', text: `任务 ${taskId} 已重新打开` };
    }
    if (op === 'deleteTask') {
      // DSH 任务板用 deleted tombstone 表示删除；任务仍有依赖任务时 updateTask 会报错（TEAM_TASK_HAS_DEPENDENTS）。
      await ctx.agentTeams.updateTask(agent, { taskId, expectedRevision: current.revision, action: 'delete' });
      return { kind: 'success', text: `任务 ${taskId} 已删除` };
    }
    return { kind: 'error', text: `未知任务操作 ${String(op)}` };
  };

  // 修改已存在成员的模型来源（provider/model/reasoningEffort；或 inherit=使用 lead 当前模型）。
  // 活成员立即应用（写 member session 的 model/selection，下一次请求生效）；冷成员暂存到 lead 的
  // chat.memberModels（持久化/公开到 wire），成员下次被创建/唤醒时由 agent/created 应用后清除。
  const runSetModel = async (agent, request) => {
    const target = typeof request.target === 'string' ? request.target.trim() : '';
    if (target.length === 0) return { kind: 'error', text: '缺少目标成员' };
    const members = ctx.agentTeams.listMembers(agent);
    const member = members.find((candidate) => candidate.name === target && candidate.role === 'teammate');
    if (member === undefined) return { kind: 'error', text: `成员 "${target}" 不存在或不是团队成员` };
    if (member.status === 'failed') return { kind: 'error', text: `成员 "${target}" 创建失败，无法修改模型` };
    const label = (sel) => `${sel.provider}/${sel.model}${sel.reasoningEffort ? ` · ${sel.reasoningEffort}` : ''}`;
    let selection;
    if (request.inherit === true || request.model === undefined || request.model === null) {
      const leadState = ctx.sessionProjections.stateOf(agent.session, 'modelSelection');
      selection = cloneModelSelection(leadState?.pending ?? leadState?.lastUsed);
      if (selection === undefined) {
        // lead 还没跑过请求时 modelSelection 为空：退回当前默认模型配置（与 lead 新建会话的默认一致）。
        try {
          const defaultModel = ctx.get('agentDefaultModel');
          const current = typeof defaultModel?.currentSelection === 'function' ? defaultModel.currentSelection() : undefined;
          selection = cloneModelSelection(current);
        } catch { /* fall through */ }
      }
      if (selection === undefined) return { kind: 'error', text: 'lead 还没有可用的模型选择，无法使用 lead 当前模型' };
    } else {
      const requested = request.model;
      const provider = typeof requested.provider === 'string' ? requested.provider.trim() : '';
      const modelId = typeof requested.model === 'string' ? requested.model.trim() : '';
      if (provider.length === 0 || modelId.length === 0) return { kind: 'error', text: '模型需要 provider 与 model' };
      // resolveCallConfig 只解析调用配置、不校验模型是否存在；先按实时目录校验 provider/model。
      try {
        const providers = typeof ctx.llm.listProviders === 'function' ? ctx.llm.listProviders() : [];
        if (!Array.isArray(providers) || !providers.some((entry) => entry && entry.id === provider)) {
          return { kind: 'error', text: `模型不可用：提供方 ${provider} 不存在` };
        }
        const models = typeof ctx.llm.listModels === 'function' ? await ctx.llm.listModels(provider) : [];
        if (!Array.isArray(models) || !models.some((entry) => entry && entry.id === modelId)) {
          return { kind: 'error', text: `模型不可用：${provider}/${modelId} 不在模型目录中` };
        }
      } catch (error) {
        return { kind: 'error', text: `模型不可用：${error?.message ?? String(error)}` };
      }
      try {
        const resolved = await ctx.llm.resolveCallConfig({
          provider,
          model: modelId,
          ...(typeof requested.reasoningEffort === 'string' && requested.reasoningEffort.length > 0 ? { reasoningEffort: requested.reasoningEffort } : {}),
        });
        selection = cloneModelSelection(resolved);
      } catch (error) {
        return { kind: 'error', text: `模型不可用：${error?.message ?? String(error)}` };
      }
      if (selection === undefined) return { kind: 'error', text: '模型不可用：解析结果不完整' };
    }
    // 持久记录到 lead 的 chat.memberModels（成员每次 agent 重建都会重新安装；不再在应用后清除）。
    rememberMemberModel(agent, target, selection);
    const live = ctx.agents.get(member.id);
    if (live === undefined) {
      return { kind: 'success', text: `已设置成员 ${target} 的模型为 ${label(selection)}（成员当前不在线，将在下次调用时自动应用并保持）` };
    }
    const current = currentModelSelection(live);
    if (current !== undefined && sameModelSelection(current, selection)) {
      return { kind: 'success', text: `成员 ${target} 的模型已是 ${label(selection)}` };
    }
    if (!applyModelSelection(live, selection)) return { kind: 'error', text: `修改模型失败：当前实例不支持切换成员模型（${label(selection)}）；已记录，将在成员下次重建时应用` };
    return { kind: 'success', text: `已修改成员 ${target} 的模型为 ${label(selection)}（从下一次请求生效并保持）` };
  };

  // 修改已存在成员的职责描述：DSH roster.description 不可变，插件把它写入 lead 的可编辑覆盖映射，
  // 用于团队页显示与成员团队提示词；在线成员立即刷新 system prompt（下一回合生效）。
  const runSetDescription = async (agent, request) => {
    const target = typeof request.target === 'string' ? request.target.trim() : '';
    if (target.length === 0) return { kind: 'error', text: '缺少目标成员' };
    const description = typeof request.description === 'string' ? request.description.trim() : '';
    if (description.length === 0) return { kind: 'error', text: '职责描述不能为空' };
    if (description.length > 200) return { kind: 'error', text: '职责描述最多 200 个字符' };
    if (/[\u0000-\u001f\u007f]/u.test(description)) return { kind: 'error', text: '职责描述不能包含换行或控制字符' };
    const members = ctx.agentTeams.listMembers(agent);
    const member = members.find((candidate) => candidate.name === target && candidate.role === 'teammate');
    if (member === undefined) return { kind: 'error', text: `成员 "${target}" 不存在或不是团队成员` };
    if (member.status === 'failed') return { kind: 'error', text: `成员 "${target}" 创建失败，无法修改职责描述` };
    rememberMemberDescription(agent, target, description);
    const live = ctx.agents.get(member.id);
    if (live !== undefined) refreshGroupPrompt(live);
    return { kind: 'success', text: `已更新成员 ${target} 的职责描述` };
  };

  const runSay = async (agent, request, signal) => {
    const target = typeof request.target === 'string' ? request.target.trim() : '';
    const text = typeof request.text === 'string' ? request.text.trim() : '';
    if (target.length === 0 || text.length === 0) return { kind: 'error', text: '目标成员和消息内容都不能为空' };
    const problem = memberError(ctx.agentTeams.listMembers(agent), target);
    if (problem !== undefined) return { kind: 'error', text: problem };
    if (mutedOf(agent).has(target)) return { kind: 'error', text: `成员 "${target}" 已被禁言，无法发送消息` };
    const id = `say-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const sent = await sendUserDirect(agent, [target], target, text, id);
    if (sent === 0) return { kind: 'error', text: `成员 "${target}" 当前无法接收消息` };
    return { kind: 'success', text: `已发送给 ${target}` };
  };

  const runInterrupt = (agent, request) => {
    const target = typeof request.target === 'string' ? request.target.trim() : '';
    if (target.length === 0) return { kind: 'error', text: '缺少目标成员' };
    const problem = memberError(ctx.agentTeams.listMembers(agent), target);
    if (problem !== undefined) return { kind: 'error', text: problem };
    const result = ctx.agentTeams.interrupt(agent, target);
    return {
      kind: 'success',
      text: `已中断 ${target} 的当前回合${result?.previousStatus === 'running' ? '' : '（当时未在运行）'}`,
    };
  };

  ctx.effect(() => ctx.commands.register({
    name: 'team',
    description: '多 Agent 协作：/team <成员名> <内容> 直接对成员发言；「团队」标签页的按钮也通过此命令执行。',
    input: { hint: '<成员名> <内容>' },
    recordInput: false,
    handler: async (invocation) => {
      const raw = typeof invocation.rawInput === 'string' ? invocation.rawInput.trim() : '';
      const agent = invocation.agent;
      let request;
      if (raw.startsWith('{')) {
        try { request = JSON.parse(raw); }
        catch { return { kind: 'error', text: '参数不是合法 JSON' }; }
      } else {
        // 文字形式 /team <成员名> <内容>：优先按当前成员名做最长前缀匹配（支持带空格的成员名），
        // 匹配不到时退回按第一个空白分隔。
        let matched = false;
        try {
          const names = ctx.agentTeams.listMembers(agent)
            .filter((member) => member.role === 'teammate' && typeof member.name === 'string' && member.name.length > 0)
            .map((member) => member.name)
            .sort((a, b) => b.length - a.length);
          for (const name of names) {
            if (raw === name) continue;
            if (raw.startsWith(name) && /^\s/u.test(raw.slice(name.length))) {
              request = { op: 'say', target: name, text: raw.slice(name.length).trim() };
              matched = true;
              break;
            }
          }
        } catch { /* fall through to the plain parser */ }
        if (!matched) {
          const match = /^(\S+)\s+([\s\S]+)$/u.exec(raw);
          if (match === null) return { kind: 'error', text: '用法：/team <成员名> <内容>；或使用「团队」标签页' };
          request = { op: 'say', target: match[1], text: match[2] };
        }
      }
      if (request === null || typeof request !== 'object') return { kind: 'error', text: '参数格式不正确' };
      // 未开启团队讨论模式：除显式开关 mode 外，所有团队讨论操作都拒绝（原版 Agent Teams 行为不受影响）。
      if (request.op !== 'mode' && !isGroupMode(agent)) {
        return { kind: 'error', text: '团队讨论模式未开启：请先在「团队」页开启团队讨论模式（未开启时按原版 Agent Teams 工作）' };
      }
      try {
        switch (request.op) {
          case 'mode': {
            const membership = ctx.agentTeams.tryMembership(agent);
            if (membership === undefined || membership.role !== 'lead') return { kind: 'error', text: '只有 lead 可以切换团队讨论模式' };
            const enabled = request.enabled === true;
            if (enabled) {
              if (!isGroupMode(agent)) activateTeamMode(agent);
              return { kind: 'success', text: '团队讨论模式已开启' };
            }
            deactivateTeamMode(agent);
            return { kind: 'success', text: '团队讨论模式已关闭（AI 私信/成员通知已恢复原版）' };
          }
          case 'say':
            return await runSay(agent, request, invocation.signal);
          case 'assignTask':
            return await runAssign(agent, request, invocation.signal);
          case 'setModel':
            return await runSetModel(agent, request);
          case 'setDescription':
            return await runSetDescription(agent, request);
          case 'reassignTask':
          case 'completeTask':
          case 'reopenTask':
          case 'deleteTask':
            return await runTaskAction(agent, request.op, request, invocation.signal);
          case 'spawn':
            return await runSpawn(agent, request, invocation.signal);
          case 'interrupt':
            return runInterrupt(agent, request);
          case 'group': {
            // 兼容入口（RPC/测试/旧客户端）：直接发一条群聊消息（不经过 lead 的 inbox/turn）。
            // 当前客户端走的是控制消息通道（lead.send 拦截），不产生命令审计。
            const membership = ctx.agentTeams.tryMembership(agent);
            if (membership === undefined || membership.role !== 'lead') return { kind: 'error', text: '只有 lead 可以处理群聊消息' };
            const raw = typeof request.text === 'string' ? request.text.trim() : '';
            if (raw.length === 0) return { kind: 'error', text: '消息内容不能为空' };
            const members = ctx.agentTeams.listMembers(agent);
            if (!members.some((member) => member.role === 'teammate')) return { kind: 'error', text: '还没有团队成员' };
            const parsed = handleGroupRaw(agent, members, raw, `cmd-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`);
            if (parsed && parsed.matched === false) {
              return { kind: 'error', text: `没有找到匹配的成员；这条 @ 消息没有发送，也没有触发任何成员。` };
            }
            return { kind: 'success', text: '已发送到群聊' };
          }
          case 'sequential': {
            const membership = ctx.agentTeams.tryMembership(agent);
            if (membership === undefined || membership.role !== 'lead') return { kind: 'error', text: '只有 lead 可以切换顺序回复' };
            const chat = chatOf(agent);
            const wasDiscussion = chat.discussion !== null && typeof chat.discussion === 'object' && chat.discussion.enabled === true;
            setChatSequential(agent, request.active === true);
            return { kind: 'success', text: request.active === true ? '顺序回复已开启' : (wasDiscussion ? '顺序回复已关闭（同时关闭讨论模式）' : '顺序回复已关闭') };
          }
          case 'discussion': {
            const membership = ctx.agentTeams.tryMembership(agent);
            if (membership === undefined || membership.role !== 'lead') return { kind: 'error', text: '只有 lead 可以切换讨论模式' };
            const chat = chatOf(agent);
            const enabled = request.enabled === true;
            let rounds = chat.discussion !== null && typeof chat.discussion === 'object' && chat.discussion.rounds !== undefined ? chat.discussion.rounds : 2;
            if (Object.prototype.hasOwnProperty.call(request, 'rounds')) {
              if (request.rounds === null) rounds = null;
              else if (Number.isInteger(request.rounds) && request.rounds >= 1 && request.rounds <= 50) rounds = request.rounds;
              else return { kind: 'error', text: '讨论轮次需为 1–50 的整数，或 null（不限轮次）' };
            }
            chat.discussion = { enabled, rounds };
            if (enabled) chat.sequential = true;
            if (!enabled && chat.round !== null && chat.round.discussion === true) chat.round.halt = true;
            persistChat(agent, chat);
            const roundsText = rounds === null ? '不限轮次' : `${rounds} 轮`;
            return { kind: 'success', text: enabled ? `讨论模式已开启（${roundsText}）` : '讨论模式已关闭' };
          }
          case 'reorder': {
            const membership = ctx.agentTeams.tryMembership(agent);
            if (membership === undefined || membership.role !== 'lead') return { kind: 'error', text: '只有 lead 可以调整成员顺序' };
            const members = ctx.agentTeams.listMembers(agent);
            const teammateNames = members.filter((member) => member.role === 'teammate').map((member) => member.name);
            const valid = new Set(teammateNames);
            const requested = Array.isArray(request.order) ? request.order.filter((name) => typeof name === 'string' && valid.has(name)) : [];
            const chat = chatOf(agent);
            const current = Array.isArray(chat.order) ? chat.order.filter((name) => valid.has(name)) : [];
            const next = [];
            for (const name of [...requested, ...current, ...teammateNames]) {
              if (valid.has(name) && !next.includes(name)) next.push(name);
            }
            chat.order = next;
            persistChat(agent, chat);
            return { kind: 'success', text: '已更新成员顺序' };
          }
          case 'mute': {
            const target = typeof request.target === 'string' ? request.target.trim() : '';
            if (target.length === 0) return { kind: 'error', text: '缺少目标成员' };
            const members = ctx.agentTeams.listMembers(agent);
            const member = members.find((candidate) => candidate.name === target);
            if (member === undefined) return { kind: 'error', text: `成员 "${target}" 不存在` };
            if (member.role === 'lead') return { kind: 'error', text: '不能禁言 lead' };
            const muted = request.muted !== false;
            mirror(agent.session, {
              teamId: agent.id,
              kind: 'mute',
              id: `mute:${target}:${Date.now()}:${Math.random().toString(36).slice(2, 6)}`,
              at: Date.now(),
              name: target,
              muted,
            });
            const set = mutedOf(agent);
            if (muted) set.add(target); else set.delete(target);
            if (muted) {
              // 禁言时：清空该成员待处理的 inbox 消息，若正在运行则中断当前回合，避免它继续“说话”。
              try {
                const memberAgent = ctx.agents.get(member.id);
                if (memberAgent && memberAgent.inbox && typeof memberAgent.inbox.clear === 'function') memberAgent.inbox.clear();
              } catch { /* best effort */ }
              if (member.status === 'running') {
                try { ctx.agentTeams.interrupt(agent, target); } catch { /* ignore */ }
              }
            }
            return { kind: 'success', text: muted ? `已禁言 ${target}` : `已解除禁言 ${target}` };
          }
          default:
            return { kind: 'error', text: `未知操作 ${String(request.op)}` };
        }
      } catch (error) {
        const text = error?.message ?? String(error);
        log('warn', `/team ${String(request.op)} failed:`, text);
        return { kind: 'error', text };
      }
    },
  }), 'team-discussion: /team command');

  // 插件卸载/重新加载：恢复被本插件修改/包装的原版对象与资源（成员名校验、团队服务守卫、agent.send、
  // 工具、群聊提示词、定时器与内存状态）。重新 apply 时各项安装逻辑也会先还原旧实例遗留的标记，避免双重包装。
  try {
    if (typeof ctx.effect === 'function') {
      ctx.effect(() => () => {
        for (const [agent] of [...patchedLeadAgents]) restoreSendPatch(agent, LEAD_SEND_PATCH, patchedLeadAgents);
        for (const [agent] of [...patchedTeammateAgents]) restoreSendPatch(agent, TEAMMATE_SEND_PATCH, patchedTeammateAgents);
        for (const patch of teamGuardPatches) {
          try {
            if (patch.team[patch.methodName] === patch.wrapper) patch.team[patch.methodName] = patch.original;
            if (patch.team[patch.markerKey] && patch.team[patch.markerKey].wrapper === patch.wrapper) delete patch.team[patch.markerKey];
            delete patch.team[patch.flagKey];
          } catch { /* ignore */ }
        }
        teamGuardPatches.length = 0;
        if (relaxedRoster !== null) {
          try {
            if (relaxedRoster.roster.memberName === relaxedRoster.relaxed) relaxedRoster.roster.memberName = relaxedRoster.original;
            delete relaxedRoster.roster.__dshTeamDiscussionRelaxed;
            delete relaxedRoster.roster.__dshTeamDiscussionRelaxedName;
            delete relaxedRoster.roster.__dshTeamDiscussionOriginalName;
          } catch { /* ignore */ }
          relaxedRoster = null;
        }
        for (const dispose of [...leadChatToolDisposers.values()]) { try { dispose(); } catch { /* ignore */ } }
        leadChatToolDisposers.clear();
        for (const dispose of [...groupSections.values()]) { try { dispose(); } catch { /* ignore */ } }
        groupSections.clear();
        for (const chat of groupChats.values()) {
          try { if (chat.round && chat.round.timer) { clearTimeout(chat.round.timer); chat.round.timer = null; } } catch { /* ignore */ }
        }
        groupChats.clear();
        muteCache.clear();
        groupModeIds.clear();
        pendingModels.clear();
        handledNotices.clear();
      }, 'team-discussion: lifecycle cleanup');
    }
  } catch { /* ignore */ }
  log('info', 'loaded (teamTimeline projection, durable group chat, control channel, guarded team service, per-member model, /team command)');
}
