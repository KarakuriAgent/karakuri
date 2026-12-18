import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { refreshPush } from "./push";
import { withColors } from "./avatar";
import { api, ApiError, type BotGroup, type BotView, type PluginListResponse, type ServerEvent, type AgentProfile, type Me, type ModelConfig, type ProviderConfig, type Session, type Settings, type SkillView, type ToolApproval, type ToolProviderView, type ToolQuestion, type VoiceStatus } from "./api";

type Toast = { id: number; kind: "info" | "error" | "success"; text: string };

interface AppState {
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
  toast(text: string, kind?: Toast["kind"]): void;
  /** 例外をトーストで表示する */
  report(e: unknown): void;
}

type EventListener = (e: ServerEvent | "ready") => void;

/** サーバーは 15 秒ごとに何か送る。これより長く途絶えたら、切れたとみなす */
const SILENCE_MS = 40_000;

const Ctx = createContext<AppState | null>(null);

export function AppProvider({ children }: { children: ReactNode }) {
  const [me, setMe] = useState<Me>();
  const [settings, setSettings] = useState<Settings>({});
  const [providers, setProviders] = useState<ProviderConfig[]>([]);
  const [models, setModels] = useState<ModelConfig[]>([]);
  const [agents, setAgents] = useState<AgentProfile[]>([]);
  const [groups, setGroups] = useState<BotGroup[]>([]);
  const [toolProviders, setToolProviders] = useState<ToolProviderView[]>([]);
  const [plugins, setPlugins] = useState<PluginListResponse>({ plugins: [], pluginsDir: "", configPath: "" });
  const [skills, setSkills] = useState<{ root: string; skills: SkillView[] }>({ root: "", skills: [] });
  const [bots, setBots] = useState<BotView[]>([]);
  const [sessions, setSessions] = useState<Session[]>([]);
  const [approvals, setApprovals] = useState<ToolApproval[]>([]);
  const [questions, setQuestions] = useState<ToolQuestion[]>([]);
  const [voiceStatus, setVoiceStatus] = useState<VoiceStatus>();
  const [loaded, setLoaded] = useState(false);
  const [toasts, setToasts] = useState<Toast[]>([]);
  const seq = useRef(0);
  const listeners = useRef(new Set<EventListener>());

  const toast = useCallback((text: string, kind: Toast["kind"] = "info") => {
    const id = ++seq.current;
    setToasts((t) => [...t, { id, kind, text }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), kind === "error" ? 7000 : 3500);
  }, []);

  const report = useCallback(
    (e: unknown) => {
      if (e instanceof ApiError && e.status === 401) return;
      toast(e instanceof Error ? e.message : String(e), "error");
    },
    [toast],
  );

  const reloadVoiceStatus = useCallback(async () => {
    const v = await api.voiceStatus().catch(() => undefined);
    if (v) setVoiceStatus(v);
    return v;
  }, []);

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
    setAgents(await withColors(a));
    setGroups(g);
    setToolProviders(t);
    setSkills(k);
    setPlugins(pl);
    setBots(await withColors(b));
    if (vs) setVoiceStatus(vs);
  }, []);

  const reloadApprovals = useCallback(async () => setApprovals(await api.approvals()), []);
  const reloadQuestions = useCallback(async () => setQuestions(await api.questions()), []);

  const onEvent = useCallback((fn: EventListener) => {
    listeners.current.add(fn);
    return () => void listeners.current.delete(fn);
  }, []);

  // 全体のイベントにつなぎ続ける
  useEffect(() => {
    if (!loaded || !me) return;
    let stopped = false;
    let conn: AbortController | undefined;
    let last = Date.now();
    let wake: (() => void) | undefined;
    const check = () => {
      if (document.visibilityState !== "visible") return;
      if (Date.now() - last > SILENCE_MS) conn?.abort();
      wake?.();
    };
    const timer = setInterval(() => Date.now() - last > SILENCE_MS && conn?.abort(), 10_000);
    document.addEventListener("visibilitychange", check);
    window.addEventListener("online", check);
    (async () => {
      for (let failures = 0; !stopped; failures++) {
        conn = new AbortController();
        last = Date.now();
        try {
          for await (const e of api.events(conn.signal, () => (last = Date.now()))) {
            const ready = !("event" in e);
            if (ready) {
              failures = 0;
              setBots(await withColors(await api.bots()));
              await Promise.all([reloadApprovals(), reloadQuestions()]);
            } else if (e.event.type === "bot.state") {
              const { state } = e.event;
              setBots((cur) => cur.map((b) => (b.id === e.agentId ? { ...b, state } : b)));
            } else if (e.event.type === "approval.requested") {
              const { approval } = e.event;
              setApprovals((cur) => [...cur.filter((a) => a.id !== approval.id), approval]);
            } else if (e.event.type === "approval.updated") {
              const { approval } = e.event;
              setApprovals((cur) => cur.map((a) => (a.id === approval.id ? approval : a)));
            } else if (e.event.type === "approval.resolved") {
              const { id } = e.event.approval;
              setApprovals((cur) => cur.filter((a) => a.id !== id));
            } else if (e.event.type === "question.asked") {
              const { question } = e.event;
              setQuestions((cur) => [...cur.filter((q) => q.id !== question.id), question]);
            } else if (e.event.type === "question.resolved") {
              const { questionId } = e.event;
              setQuestions((cur) => cur.filter((q) => q.id !== questionId));
            } else if (e.event.type === "run.completed" || e.event.type === "run.failed") {
              const { runId } = e.event;
              setApprovals((cur) => (cur.some((a) => a.runId === runId) ? cur.filter((a) => a.runId !== runId) : cur));
              setQuestions((cur) => (cur.some((q) => q.runId === runId) ? cur.filter((q) => q.runId !== runId) : cur));
            }
            for (const fn of [...listeners.current]) fn(ready ? "ready" : (e as ServerEvent));
          }
        } catch (e) {
          if (e instanceof ApiError && e.status === 401) return;
        }
        conn.abort();
        if (stopped) return;
        await new Promise<void>((r) => {
          wake = r;
          setTimeout(r, Math.min(1000 * 2 ** failures, 15_000));
        });
      }
    })();
    return () => {
      stopped = true;
      conn?.abort();
      wake?.();
      clearInterval(timer);
      document.removeEventListener("visibilitychange", check);
      window.removeEventListener("online", check);
    };
  }, [loaded, me, reloadApprovals, reloadQuestions]);

  const reloadSessions = useCallback(async () => setSessions(await api.sessions()), []);

  useEffect(() => {
    (async () => {
      try {
        setMe(await api.me());
        await Promise.all([reloadConfig(), reloadSessions()]);
        void refreshPush().then((m) => m && toast(m, "error"), () => {});
      } catch (e) {
        report(e);
      } finally {
        setLoaded(true);
      }
    })();
  }, [reloadConfig, reloadSessions, report, toast]);

  const value = useMemo(
    () => ({ me, settings, providers, models, agents, groups, toolProviders, plugins, skills: skills.skills, skillsRoot: skills.root, bots, sessions, approvals, reloadApprovals, questions, reloadQuestions, voiceStatus, reloadVoiceStatus, loaded, reloadConfig, reloadSessions, onEvent, toast, report }),
    [me, settings, providers, models, agents, groups, toolProviders, plugins, skills, bots, sessions, approvals, reloadApprovals, questions, reloadQuestions, voiceStatus, reloadVoiceStatus, loaded, reloadConfig, reloadSessions, onEvent, toast, report],
  );

  return (
    <Ctx.Provider value={value}>
      {children}
      <div className="pointer-events-none fixed inset-x-0 bottom-4 z-50 flex flex-col items-center gap-2 px-4">
        {toasts.map((t) => (
          <div
            key={t.id}
            className={`pointer-events-auto max-w-lg rounded-lg px-4 py-2.5 text-sm shadow-lg ${
              t.kind === "error"
                ? "bg-red-600 text-white"
                : t.kind === "success"
                  ? "bg-emerald-600 text-white"
                  : "bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-900"
            }`}
          >
            {t.text}
          </div>
        ))}
      </div>
    </Ctx.Provider>
  );
}

export function useApp(): AppState {
  const v = useContext(Ctx);
  if (!v) throw new Error("AppProvider がありません");
  return v;
}
