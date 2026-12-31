// 定时任务详情里的「发送至」行（显示、隐藏、选项、保存和清回跟随对话）及列表里的平台小图标。
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ChannelsView, Routine } from "../../../shared/types.ts";

const captured = vi.hoisted(() => ({
  selects: new Map<string, { value: string; options: { value: string; label: string; disabled?: boolean; icon?: unknown }[]; onChange: (v: string) => void }>(),
}));

const state = vi.hoisted(() => ({
  sel: "hob" as string | null,
  gsel: null as string | null,
  tsel: null as string | null,
  panelStack: [] as any[],
  nowWide: false,
  assistants: [{ id: "hob", name: "Hob", duty: "主助手", sprite: "hob", primary: true, pinned: true, hidden: false, notify: true, createdAt: "2026-12-01T00:00:00Z", unread: 0, busy: false }] as any[],
  assistantTopics: [] as any[],
  groups: [] as any[],
  groupProfiles: {} as Record<string, any>,
  assistantTopicConfigs: {} as Record<string, any>,
  profiles: {} as Record<string, any>,
  jobs: {} as Record<string, any>,
  routines: [] as Routine[],
  channels: null as ChannelsView | null,
  approvals: {} as Record<string, any>,
  delegations: {} as Record<string, any>,
  drafts: {} as Record<string, any>,
  assistantSkills: {} as Record<string, any>,
  sidebarJobs: {} as Record<string, any>,
  sidebarFiles: {} as Record<string, any>,
  knowledge: { collections: [], collectionsLoaded: true, loading: false, error: null },
  desktop: { profiles: {}, screens: [], users: {} } as any,
  settings: {
    settings: {
      general: { timezone: "Asia/Shanghai" },
      models: { conversation: { ref: "p/m", thinking: "low" }, work: { ref: "p/m", thinking: "low" }, roster: [] },
      image: { source: "off" },
      providers: [],
    },
  },
  saveRoutine: vi.fn(async () => undefined),
  createRoutine: vi.fn(async () => undefined),
}));

vi.mock("./Select.tsx", () => ({
  Select: (props: { "aria-label"?: string; value: string; options: { value: string; label: string; disabled?: boolean; icon?: unknown }[]; onChange: (v: string) => void }) => {
    if (props["aria-label"]) captured.selects.set(props["aria-label"], props);
    const chosen = props.options.find((opt) => opt.value === props.value);
    return createElement("div", { "data-select": props["aria-label"], "data-value": props.value }, chosen?.label ?? "");
  },
}));

vi.mock("../store.ts", () => ({
  useApp: () => state,
  useAppSelect: <T,>(fn: (s: typeof state) => T) => fn(state),
  shallow: Object.is,
  getState: () => state,
  assistantSessionKey: (aid: string, tid?: string | null) => (tid ? `${aid}@${tid}` : aid),
  openAssistantPanel: vi.fn(),
  openGroupSettings: vi.fn(),
  openMemberPanel: vi.fn(),
  archiveGroup: vi.fn(),
  archiveAssistant: vi.fn(),
  patchGroup: vi.fn(async () => null),
  patchAssistant: vi.fn(async () => null),
  patchGroupMemberModels: vi.fn(async () => null),
  patchAssistantTopicConfig: vi.fn(async () => null),
  resetGroupRule: vi.fn(async () => null),
  resetAssistantTopicRule: vi.fn(async () => null),
  addAssistantTopicRule: vi.fn(async () => null),
  updateAssistantTopicRule: vi.fn(async () => null),
  deleteAssistantTopicRule: vi.fn(async () => undefined),
  enableAssistantTopics: vi.fn(async () => null),
  createDraft: vi.fn(async () => undefined),
  select: vi.fn(),
  setText: vi.fn(),
  focusComposer: vi.fn(),
  photoUrl: (p: string) => p,
  fileUrl: (p: string) => p,
  loadModels: vi.fn(async () => ({ models: [], updatedAt: null, error: null })),
  loadPlugins: vi.fn(async () => undefined),
  loadGroupProfile: vi.fn(async () => undefined),
  loadAssistantTopicConfig: vi.fn(async () => undefined),
  loadAssistantSkills: vi.fn(async () => undefined),
  loadKnowledge: vi.fn(async () => undefined),
  loadSidebarCollections: vi.fn(async () => undefined),
  loadSidebarJobs: vi.fn(async () => undefined),
  loadSidebarFiles: vi.fn(async () => undefined),
  collapsePanel: vi.fn(),
  openNewRoutine: vi.fn(),
  openRoutine: vi.fn(),
  openJob: vi.fn(),
  openJobs: vi.fn(),
  openSidebarPage: vi.fn(),
  openFilePreview: vi.fn(),
  openKnowledge: vi.fn(),
  openSettingsSection: vi.fn(),
  openPlugins: vi.fn(),
  jumpToDelegation: vi.fn(),
  jumpToJob: vi.fn(),
  setNotice: vi.fn(),
  addRule: vi.fn(async () => null),
  updateRule: vi.fn(async () => null),
  deleteRule: vi.fn(async () => undefined),
  changeAssistantSkill: vi.fn(async () => undefined),
  patchPlugin: vi.fn(async () => undefined),
  runRoutine: vi.fn(),
  saveRoutine: state.saveRoutine,
  createRoutine: state.createRoutine,
  deleteRoutine: vi.fn(),
  showNowWide: vi.fn(),
  setNowWide: vi.fn(),
  toggleNowWide: vi.fn(),
  panelLogin: () => null,
  finishLoginDesktop: vi.fn(),
  closeLoginDesktop: vi.fn(),
  backPanel: vi.fn(),
  closeTopic: vi.fn(async () => null),
  reopenTopic: vi.fn(async () => null),
  closeAssistantTopic: vi.fn(async () => null),
  reopenAssistantTopic: vi.fn(async () => null),
  ensureFeedWatch: vi.fn(),
  unwatchFeed: vi.fn(),
  resumeFeedWatch: vi.fn(),
  panelAssistant: () => "hob",
  patchGroupReplyMode: vi.fn(async () => null),
}));

import { Panel } from "./Panel.tsx";

const routine: Routine = {
  id: "rt-1",
  assistantId: "hob",
  name: "早报",
  instruction: "整理早报",
  schedules: ["0 8 * * *"],
  active: true,
  createdAt: "2026-12-01T00:00:00Z",
  runs: [],
};

const channelsWithLines: ChannelsView = {
  platforms: [
    { id: "telegram", name: "Telegram", config: [] },
    { id: "weixin", name: "微信", config: [] },
  ],
  lines: [
    { id: "ln-tg", platform: "telegram", name: "我的电报", botName: "@my_bot", config: {}, secrets: {}, owner: { userId: "u1", chatId: "c1" }, createdAt: "2026-12-01T00:00:00Z", status: { state: "online" } },
    { id: "ln-disabled", platform: "weixin", name: "停用的微信", config: {}, secrets: {}, owner: { userId: "u1", chatId: "c1" }, disabled: true, createdAt: "2026-12-01T00:00:00Z", status: { state: "disabled" } },
    { id: "ln-unpaired", platform: "telegram", name: "未配对", config: {}, secrets: {}, createdAt: "2026-12-01T00:00:00Z", status: { state: "online" } },
  ],
};

beforeEach(() => {
  captured.selects.clear();
  state.saveRoutine.mockClear();
  state.createRoutine.mockClear();
  state.routines = [{ ...routine }];
  state.channels = null;
  state.panelStack = [{ kind: "routine", id: "rt-1" }];
});

describe("定时任务「发送至」界面", () => {
  it("没有可用线路时不显示「发送至」一行", () => {
    state.channels = { platforms: channelsWithLines.platforms, lines: [] };
    const html = renderToStaticMarkup(createElement(Panel));
    expect(html).not.toContain("发送至");
    expect(captured.selects.has("发送至")).toBe(false);
  });

  it("有可用线路时显示「发送至」：列出「跟随对话」和已配对启用的线路，选择和清空都能保存", () => {
    state.channels = channelsWithLines;
    const html = renderToStaticMarkup(createElement(Panel));
    expect(html).toContain("发送至");
    expect(html).toContain("跟随对话");

    const select = captured.selects.get("发送至")!;
    expect(select).toBeDefined();
    expect(select.value).toBe("");
    // 只有「跟随对话」+ 1 条已配对且未停用的线路（停用和未配对的不列）
    expect(select.options.map((opt) => ({ value: opt.value, label: opt.label }))).toEqual([
      { value: "", label: "跟随对话" },
      { value: "ln-tg", label: "我的电报" },
    ]);
    expect(select.options[1]!.icon).toBeTruthy();

    // 选择一条线路 -> saveRoutine(id, { channel: "ln-tg" })
    select.onChange("ln-tg");
    expect(state.saveRoutine).toHaveBeenCalledWith("rt-1", { channel: "ln-tg" });

    // 切回「跟随对话」-> saveRoutine(id, { channel: null })
    select.onChange("");
    expect(state.saveRoutine).toHaveBeenCalledWith("rt-1", { channel: null });
  });

  it("列表里对指定了线路的定时任务显示平台小图标", () => {
    state.channels = channelsWithLines;
    state.routines = [{ ...routine, channel: "ln-tg" }];
    state.panelStack = [{ kind: "routines" }];
    const html = renderToStaticMarkup(createElement(Panel));
    expect(html).toContain("早报");
    expect(html).toContain('class="ch-list-badge"');
    expect(html).toContain('aria-label="Telegram"');
  });
});
