// ウィジェットに出す中身。アプリが開いている間に保存し、ウィジェットはそれを描く（閉じているときはサーバーから読み直す）
import { createApi, type BotView, type Settings, type ToolApproval, type ToolQuestion } from "@karakuri/client";
import { storage } from "../platform/storage";
import type { Session } from "../session";

const KEY = "karakuri:widget";

export interface WidgetSnapshot {
  /** ログインしていなければ undefined */
  main?: { id: string; name: string; running: boolean; unread: boolean };
  /** 決めることが残っている承認と質問 */
  waiting: number;
  /** 新着のあるほかの Bot */
  unreadOthers: number;
  at: string;
}

export function snapshotOf(x: { bots: BotView[]; settings: Settings; approvals: ToolApproval[]; questions: ToolQuestion[] }): WidgetSnapshot {
  const main = x.bots.find((b) => b.id === x.settings.mainBotId);
  return {
    ...(main ? { main: { id: main.id, name: main.name, running: main.state.running, unread: main.state.unread } } : {}),
    waiting: x.approvals.length + x.questions.length,
    unreadOthers: x.bots.filter((b) => b.id !== main?.id && b.state.unread).length,
    at: new Date().toISOString(),
  };
}

export async function saveSnapshot(s: WidgetSnapshot): Promise<void> {
  await storage.set(KEY, JSON.stringify(s));
}

export async function loadSnapshot(): Promise<WidgetSnapshot | undefined> {
  try {
    const raw = await storage.get(KEY);
    return raw ? (JSON.parse(raw) as WidgetSnapshot) : undefined;
  } catch {
    return undefined;
  }
}

/** アプリが閉じているときに、サーバーから読み直す */
export async function fetchSnapshot(session: Session): Promise<WidgetSnapshot> {
  const api = createApi({
    http: { baseUrl: session.server, credentials: "omit", fetch: (url, init) => fetch(url, init) },
    auth: { headers: () => ({ authorization: `Bearer ${session.token}` }), unauthorized: () => {} },
  });
  const [bots, settings, approvals, questions] = await Promise.all([api.bots(), api.settings(), api.approvals(), api.questions()]);
  return snapshotOf({ bots, settings, approvals, questions });
}
