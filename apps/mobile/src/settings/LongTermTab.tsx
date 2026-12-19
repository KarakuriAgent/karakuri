// Web の settings/LongTermTab.tsx を移したもの
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Pressable, Text, View } from "react-native";
import { router } from "expo-router";
import { ChevronRight, ExternalLink, Pencil, Quote, RefreshCw, Trash2, Undo2 } from "lucide-react-native";
import type { LongTermFact, LongTermStatus } from "@karakuri/client";
import { useApp, useClient } from "@karakuri/client/react";
import { Badge, Button, Card, confirmAsk, EmptyState, Hint, Input, Rows, Textarea, Txt } from "../ui/kit";
import { useTheme } from "../ui/theme";
import { useOpenSettings } from "./nav";

const KINDS: Record<string, string> = { preference: "好み", profile: "プロフィール", decision: "決めたこと", relation: "人間関係", event: "出来事", procedure: "手順" };
const day = (iso: string) => new Date(iso).toLocaleDateString("ja-JP");
const ENDED: Record<Exclude<LongTermFact["status"], "current">, string> = { superseded: "置き換わった", expired: "期限切れ", forgotten: "忘れさせた" };

/** 長期記憶で覚えている事実の確認と修正（docs/long-term-memory.md 7 段目） */
export function LongTermTab() {
  const openSettings = useOpenSettings();
  const { api } = useClient();
  const { report, toast } = useApp();
  const t = useTheme();
  const [status, setStatus] = useState<LongTermStatus>();
  const [state, setState] = useState<"current" | "past">("current");
  const [facts, setFacts] = useState<LongTermFact[]>();
  const [query, setQuery] = useState("");
  const [busy, setBusy] = useState(false);
  const [profileOpen, setProfileOpen] = useState(false);

  // 切り替えが速いと、前の答えが後から届くことがある。最後に頼んだものだけを使う
  const latest = useRef(0);
  const load = useCallback(async () => {
    const n = ++latest.current;
    setBusy(true);
    try {
      const [s, f] = await Promise.all([api.longTermStatus(), api.longTermFacts(state)]);
      if (n !== latest.current) return;
      setStatus(s);
      setFacts(f);
    } catch (e) {
      if (n === latest.current) report(e);
    } finally {
      if (n === latest.current) setBusy(false);
    }
  }, [api, state, report]);
  useEffect(() => void load(), [load]);

  const act = async (fn: () => Promise<unknown>, done?: string) => {
    try {
      await fn();
      if (done) toast(done);
      await load();
      return true;
    } catch (e) {
      report(e);
      return false;
    }
  };

  // ユーザーについての事実を先に、Bot の仕事の事実は Bot ごとに
  const groups = useMemo(() => {
    const q = query.trim().toLowerCase();
    const shown = (facts ?? []).filter((f) => !q || f.text.toLowerCase().includes(q) || f.quote.toLowerCase().includes(q));
    const by = new Map<string, LongTermFact[]>();
    for (const f of shown) {
      const key = f.scope === "user" ? "ユーザーについて" : `Bot「${f.botName ?? f.agentId}」の仕事`;
      by.set(key, [...(by.get(key) ?? []), f]);
    }
    return [...by].sort(([a], [b]) => (a === "ユーザーについて" ? -1 : b === "ユーザーについて" ? 1 : a.localeCompare(b, "ja")));
  }, [facts, query]);

  if (status && !status.active && status.facts === 0 && state === "current" && facts?.length === 0) {
    return (
      <EmptyState title="長期記憶が登録されていません" action={<Button onPress={() => openSettings("/settings/tools")}>道具を開く</Button>}>
        設定の「道具」で「長期記憶」を追加すると、過去の会話を探せるようになります。「記憶の整理に使うモデル」を選ぶと、会話から覚えた事実がここに並びます。
      </EmptyState>
    );
  }

  return (
    <View style={{ gap: 16 }}>
      {status && (
        <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "flex-start", justifyContent: "space-between", gap: 12 }}>
          <Hint style={{ flexShrink: 1 }}>
            {status.active ? "" : "長期記憶は今止まっています。"}
            やりとり {status.runs} 件を索引に入れ、事実を {status.facts} 件覚えています。
            {status.ingest && status.pending > 0 && ` 取り込み待ちが ${status.pending} 件あります。`}
            {status.consolidatedOn && ` 最後の夜の整理は ${status.consolidatedOn} です。`}
            {!status.ingest && " 「記憶の整理に使うモデル」がないので、新しい事実は作りません。"}
          </Hint>
          <Button icon={RefreshCw} loading={busy} onPress={() => void load()}>
            再読み込み
          </Button>
        </View>
      )}

      {status?.profile && (
        <Card padding={16} style={{ gap: 8 }}>
          <Pressable onPress={() => setProfileOpen((v) => !v)} style={{ flexDirection: "row", alignItems: "center", gap: 6 }} accessibilityRole="button" accessibilityState={{ expanded: profileOpen }}>
            <ChevronRight size={14} color={t.text} style={{ transform: [{ rotate: profileOpen ? "90deg" : "0deg" }] }} />
            <Txt style={{ flex: 1, fontWeight: "500" }}>ユーザー像（{day(status.profile.at)} にまとめたもの）</Txt>
          </Pressable>
          {profileOpen && (
            <>
              <Text selectable style={{ fontSize: 14, lineHeight: 24, color: t.label }}>
                {status.profile.text}
              </Text>
              <Hint small>覚えている事実から毎晩まとめ直します。Bot は必要なときに読みます（システムプロンプトには入れません）。</Hint>
            </>
          )}
        </Card>
      )}

      <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
        <View style={{ flexDirection: "row", borderWidth: 1, borderColor: t.cardBorder, borderRadius: 8, padding: 2 }} accessibilityRole="tablist">
          {(["current", "past"] as const).map((s) => (
            <Pressable
              key={s}
              accessibilityRole="tab"
              accessibilityState={{ selected: state === s }}
              onPress={() => setState(s)}
              style={({ pressed }) => ({ borderRadius: 6, paddingHorizontal: 12, paddingVertical: 4, backgroundColor: state === s ? t.selected : pressed ? t.hover : "transparent" })}
            >
              <Text style={{ fontSize: 14, lineHeight: 20, fontWeight: state === s ? "500" : "400", color: state === s ? t.text : t.muted }}>{s === "current" ? "今覚えていること" : "過去のもの"}</Text>
            </Pressable>
          ))}
        </View>
        <Input value={query} onChangeText={setQuery} placeholder="絞り込み" accessibilityLabel="絞り込み" style={{ width: 224 }} />
      </View>

      {facts?.length === 0 && <Hint style={{ paddingVertical: 24, textAlign: "center" }}>{state === "current" ? "まだ覚えている事実はありません" : "過去のものはありません"}</Hint>}
      {groups.map(([title, list]) => (
        <View key={title} style={{ gap: 8 }}>
          <Txt style={{ fontWeight: "500" }}>
            {title} <Text style={{ fontWeight: "400", color: t.subtle }}>{list.length}</Text>
          </Txt>
          <Rows>
            {list.map((f) => (
              <FactRow
                key={f.id}
                fact={f}
                onEdit={(text) => act(() => api.editLongTermFact(f.id, text))}
                onForget={async () => {
                  if (await confirmAsk(`「${f.text}」を忘れさせますか？（「過去のもの」から戻せます）`, { ok: "忘れさせる", destructive: true }))
                    void act(() => api.forgetLongTermFact(f.id), "忘れさせました");
                }}
                onRestore={() => void act(() => api.restoreLongTermFact(f.id), "戻しました")}
              />
            ))}
          </Rows>
        </View>
      ))}
      <Hint small>
        直した事実は、それより前の会話を根拠に書き換えられません。忘れさせた事実と同じ発言からは、もう事実を作りません。会話を消したり Bot の会話をリセットしたりすると、そこから覚えた事実も消えます。
      </Hint>
    </View>
  );
}

function FactRow({ fact: f, onEdit, onForget, onRestore }: { fact: LongTermFact; onEdit(text: string): Promise<boolean>; onForget(): void; onRestore(): void }) {
  const t = useTheme();
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(f.text);
  const [saving, setSaving] = useState(false);
  const [evidence, setEvidence] = useState(false);
  const link = f.source.link;

  if (editing) {
    return (
      <View style={{ gap: 8, padding: 12 }}>
        <Textarea autoFocus rows={2} maxLength={150} value={text} onChangeText={setText} accessibilityLabel="事実" />
        <View style={{ flexDirection: "row", justifyContent: "flex-end", gap: 8 }}>
          <Button
            size="sm"
            onPress={() => {
              setText(f.text);
              setEditing(false);
            }}
          >
            キャンセル
          </Button>
          <Button
            size="sm"
            variant="primary"
            loading={saving}
            disabled={!text.trim() || text.trim() === f.text}
            onPress={async () => {
              setSaving(true);
              if (await onEdit(text.trim())) setEditing(false);
              setSaving(false);
            }}
          >
            保存
          </Button>
        </View>
      </View>
    );
  }

  return (
    <View style={{ padding: 12, flexDirection: "row", alignItems: "flex-start", gap: 8 }}>
      <View style={{ flex: 1, minWidth: 0 }}>
        <Text selectable style={{ fontSize: 14, lineHeight: 24, color: f.status !== "current" ? t.subtle : t.text }}>
          {f.text}
        </Text>
        <View style={{ marginTop: 4, flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 6 }}>
          <Badge>{KINDS[f.kind] ?? f.kind}</Badge>
          {f.confidence < 0.5 && <Badge tone="amber">推測</Badge>}
          {f.editedByUser && <Badge tone="blue">自分で書いた・直した</Badge>}
          {f.status !== "current" && <Badge tone={f.status === "forgotten" ? "red" : "zinc"}>{ENDED[f.status]}</Badge>}
          <Hint small>
            {day(f.validFrom)} から{f.validUntil ? ` ${day(f.validUntil)} まで` : ""}
          </Hint>
          {f.recallCount > 0 && <Hint small>· 思い出した {f.recallCount} 回</Hint>}
        </View>
        {f.replacedBy && <Hint small style={{ marginTop: 4 }}>→ {f.replacedBy.text}</Hint>}
        {evidence && (
          <View style={{ marginTop: 8, borderRadius: 8, backgroundColor: t.surface, padding: 8 }}>
            <Hint small>根拠：{f.source.place}</Hint>
            <Text selectable style={{ marginTop: 4, borderLeftWidth: 2, borderColor: t.border, paddingLeft: 8, fontSize: 14, lineHeight: 20, color: t.text }}>
              {f.quote}
            </Text>
            {link && (
              <Button size="sm" variant="ghost" style={{ marginTop: 4 }} icon={ExternalLink} onPress={() => router.push(link.kind === "bot" ? `/b/${encodeURIComponent(link.botId)}` : `/c/${encodeURIComponent(link.sessionId)}`)}>
                会話を開く
              </Button>
            )}
          </View>
        )}
      </View>
      <Button size="sm" variant="ghost" accessibilityLabel="根拠" icon={Quote} onPress={() => setEvidence((v) => !v)} />
      {f.status === "current" && (
        <>
          <Button size="sm" variant="ghost" accessibilityLabel="直す" icon={Pencil} onPress={() => setEditing(true)} />
          <Button size="sm" variant="danger" accessibilityLabel="忘れさせる" icon={Trash2} onPress={onForget} />
        </>
      )}
      {f.status === "forgotten" && (
        <Button size="sm" variant="ghost" icon={Undo2} onPress={onRestore}>
          戻す
        </Button>
      )}
    </View>
  );
}
