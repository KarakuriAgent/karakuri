import { createContext, createElement, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ApiError, type AgentProfile, type BotGroup, type BotView, type Me, type ModelConfig, type PluginListResponse, type ProviderConfig, type Session, type Settings, type SkillView, type ToolApproval, type ToolProviderView, type ToolQuestion, type VoiceStatus } from "../api";
import { withColors } from "../avatar";
import { connectEvents, type StreamEvent } from "../events";
import type { ToastKind } from "../ports";
import { applyEvent, type LiveState } from "../state";
import { useClient } from "./context";

export interface AppState {
  me?: Me;
  settings: Settings;
  providers: ProviderConfig[];
  models: ModelConfig[];
  agents: AgentProfile[];
  groups: BotGroup[];
  toolProviders: ToolProviderView[];
  plugins: PluginListResponse;
  skills: SkillView[];
  /** スキルの置き場所 */
  skillsRoot: string;
  bots: BotView[];
  sessions: Session[];
  /** 承認を待っている道具の呼び出し（すべての会話の分。古い順） */
  approvals: ToolApproval[];
  reloadApprovals(): Promise<void>;
  /** 道具の途中で、答えを待っている質問（すべての会話の分。古い順） */
  questions: ToolQuestion[];
  reloadQuestions(): Promise<void>;
  voiceStatus?: VoiceStatus;
  reloadVoiceStatus(): Promise<VoiceStatus | undefined>;
  loaded: boolean;
  reloadConfig(): Promise<void>;
  reloadSessions(): Promise<void>;
  /** 全体のイベントを受け取る。"ready" はつながった（つなぎ直した）合図で、状態を読み直す */
  onEvent(fn: EventListener): () => void;
  toast(text: string, kind?: ToastKind): void;
  /** 例外をトーストで表示する */
  report(e: unknown): void;
}

export type EventListener = (e: StreamEvent) => void;

const Ctx = createContext<AppState | null>(null);

/** サーバーの状態を読み込み、全体のイベントで最新に保つ。表示は環境ごとに行う */
export function AppProvider({ children }: { children?: ReactNode }) {
  const { api, platform } = useClient();
  const [me, setMe] = useState<Me>();
  const [settings, setSettings] = useState<Settings>({});
  const [providers, setProviders] = useState<ProviderConfig[]>([]);
  const [models, setModels] = useState<ModelConfig[]>([]);
  const [agents, setAgents] = useState<AgentProfile[]>([]);
  const [groups, setGroups] = useState<BotGroup[]>([]);
  const [toolProviders, setToolProviders] = useState<ToolProviderView[]>([]);
  const [plugins, setPlugins] = useState<PluginListResponse>({ plugins: [], pluginsDir: "", configPath: "" });
  const [skills, setSkills] = useState<{ root: string; skills: SkillView[] }>({ root: "", skills: [] });
  const [live, setLive] = useState<LiveState>({ bots: [], approvals: [], questions: [] });
  const [sessions, setSessions] = useState<Session[]>([]);
  const [voiceStatus, setVoiceStatus] = useState<VoiceStatus>();
  const [loaded, setLoaded] = useState(false);
  const listeners = useRef(new Set<EventListener>());

  const toast = useCallback((text: string, kind: ToastKind = "info") => platform.toast(text, kind), [platform]);

  const report = useCallback(
    (e: unknown) => {
      if (e instanceof ApiError && e.status === 401) return;
      toast(e instanceof Error ? e.message : String(e), "error");
    },
    [toast],
  );

  const colored = useCallback(<T extends Pick<AgentProfile, "avatar">>(xs: T[]) => withColors(xs, platform.avatarColor?.bind(platform)), [platform]);

  const reloadVoiceStatus = useCallback(async () => {
    const v = await api.voiceStatus().catch(() => undefined);
    if (v) setVoiceStatus(v);
    return v;
  }, [api]);

  const reloadConfig = useCallback(async () => {
    const [s, p, m, a, g, b, t, k, pl, vs] = await Promise.all([
      api.settings(),
      api.providers(),
      api.models(),
      api.agents(),
      api.groups(),
      api.bots(),
      api.toolProviders(),
      api.skills(),
      api.plugins(),
      api.voiceStatus().catch(() => undefined),
    ]);
    setSettings(s);
    setProviders(p);
    setModels(m);
    setAgents(await colored(a));
    setGroups(g);
    setToolProviders(t);
    setSkills(k);
    setPlugins(pl);
    const bots = await colored(b);
    setLive((cur) => ({ ...cur, bots }));
    if (vs) setVoiceStatus(vs);
  }, [api, colored]);

  const reloadApprovals = useCallback(async () => {
    const approvals = await api.approvals();
    setLive((cur) => ({ ...cur, approvals }));
  }, [api]);
  const reloadQuestions = useCallback(async () => {
    const questions = await api.questions();
    setLive((cur) => ({ ...cur, questions }));
  }, [api]);

  const onEvent = useCallback((fn: EventListener) => {
    listeners.current.add(fn);
    return () => void listeners.current.delete(fn);
  }, []);

  // 全体のイベントにつなぎ続ける
  useEffect(() => {
    if (!loaded || !me) return;
    return connectEvents({ api, presence: platform.presence, network: platform.network }, async (e) => {
      if (e === "ready") {
        const bots = await colored(await api.bots());
        setLive((cur) => ({ ...cur, bots }));
        await Promise.all([reloadApprovals(), reloadQuestions()]);
      } else {
        setLive((cur) => applyEvent(cur, e));
      }
      for (const fn of [...listeners.current]) fn(e);
    });
  }, [loaded, me, api, platform, colored, reloadApprovals, reloadQuestions]);

  const reloadSessions = useCallback(async () => setSessions(await api.sessions()), [api]);

  useEffect(() => {
    (async () => {
      try {
        setMe(await api.me());
        await Promise.all([reloadConfig(), reloadSessions()]);
        void platform.push.refresh().then((m) => m && toast(m, "error"), () => {});
      } catch (e) {
        report(e);
      } finally {
        setLoaded(true);
      }
    })();
  }, [api, platform, reloadConfig, reloadSessions, report, toast]);

  const { bots, approvals, questions } = live;
  const value = useMemo(
    () => ({ me, settings, providers, models, agents, groups, toolProviders, plugins, skills: skills.skills, skillsRoot: skills.root, bots, sessions, approvals, reloadApprovals, questions, reloadQuestions, voiceStatus, reloadVoiceStatus, loaded, reloadConfig, reloadSessions, onEvent, toast, report }),
    [me, settings, providers, models, agents, groups, toolProviders, plugins, skills, bots, sessions, approvals, reloadApprovals, questions, reloadQuestions, voiceStatus, reloadVoiceStatus, loaded, reloadConfig, reloadSessions, onEvent, toast, report],
  );

  return createElement(Ctx.Provider, { value }, children);
}

export function useApp(): AppState {
  const v = useContext(Ctx);
  if (!v) throw new Error("AppProvider がありません");
  return v;
}
