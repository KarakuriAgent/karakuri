import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { api, ApiError, type AgentProfile, type Me, type ModelConfig, type ProviderConfig, type Session, type Settings } from "./api";

type Toast = { id: number; kind: "info" | "error" | "success"; text: string };

interface AppState {
  me?: Me;
  settings: Settings;
  providers: ProviderConfig[];
  models: ModelConfig[];
  agents: AgentProfile[];
  sessions: Session[];
  loaded: boolean;
  reloadConfig(): Promise<void>;
  reloadSessions(): Promise<void>;
  toast(text: string, kind?: Toast["kind"]): void;
  /** 例外をトーストで表示する */
  report(e: unknown): void;
}

const Ctx = createContext<AppState | null>(null);

export function AppProvider({ children }: { children: ReactNode }) {
  const [me, setMe] = useState<Me>();
  const [settings, setSettings] = useState<Settings>({});
  const [providers, setProviders] = useState<ProviderConfig[]>([]);
  const [models, setModels] = useState<ModelConfig[]>([]);
  const [agents, setAgents] = useState<AgentProfile[]>([]);
  const [sessions, setSessions] = useState<Session[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [toasts, setToasts] = useState<Toast[]>([]);
  const seq = useRef(0);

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

  const reloadConfig = useCallback(async () => {
    const [s, p, m, a] = await Promise.all([api.settings(), api.providers(), api.models(), api.agents()]);
    setSettings(s);
    setProviders(p);
    setModels(m);
    setAgents(a);
  }, []);

  const reloadSessions = useCallback(async () => setSessions(await api.sessions()), []);

  useEffect(() => {
    (async () => {
      try {
        setMe(await api.me());
        await Promise.all([reloadConfig(), reloadSessions()]);
      } catch (e) {
        report(e);
      } finally {
        setLoaded(true);
      }
    })();
  }, [reloadConfig, reloadSessions, report]);

  const value = useMemo(
    () => ({ me, settings, providers, models, agents, sessions, loaded, reloadConfig, reloadSessions, toast, report }),
    [me, settings, providers, models, agents, sessions, loaded, reloadConfig, reloadSessions, toast, report],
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
