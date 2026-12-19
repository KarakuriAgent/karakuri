// Web の bots/SubscriptionsPanel.tsx を移したもの
import { useCallback, useEffect, useState } from "react";
import { Pressable, Text, View } from "react-native";
import { Pencil, Plus, Trash2 } from "lucide-react-native";
import type { BotView, SubscriptionView } from "@karakuri/client";
import { useApp, useClient } from "@karakuri/client/react";
import { Badge, Button, Checkbox, confirmAsk, Field, Hint, Input, Modal, mono, Rows, Select, Textarea, Txt } from "../ui/kit";
import { useTheme } from "../ui/theme";

/** 中身を読む道具。見張るサーバーで、これを選んでいる必要がある */
export const WATCH_TOOL = "mcp_read_resource";
const POLL_MS = 5_000;

const when = (iso: string) => new Date(iso).toLocaleString("ja-JP", { month: "numeric", day: "numeric", hour: "numeric", minute: "2-digit" });

function Status({ s }: { s: SubscriptionView }) {
  if (!s.enabled) return <Badge>停止中</Badge>;
  if (s.status?.state === "watching") return <Badge tone="green">見張り中</Badge>;
  return <Badge tone={s.status?.error ? "red" : "amber"}>{s.status?.state === "off" ? "見張れません" : "つないでいます"}</Badge>;
}

function SubscriptionForm({ bot, initial, onDone }: { bot: BotView; initial?: SubscriptionView; onDone(saved: boolean): void }) {
  const { api } = useClient();
  const { toolProviders, report } = useApp();
  const t = useTheme();
  const usable = toolProviders.filter((p) => p.enabled && bot.tools.some((b) => b.providerId === p.id && b.include.includes(WATCH_TOOL)));
  const [providerId, setProviderId] = useState(initial?.providerId ?? usable[0]?.id ?? "");
  const [uri, setUri] = useState(initial?.uri ?? "");
  const [instruction, setInstruction] = useState(initial?.instruction ?? "");
  const [found, setFound] = useState<{ uri: string; name: string }[]>([]);
  const [busy, setBusy] = useState(false);

  // 候補が取れなくても、URI を直接書ける
  useEffect(() => {
    let live = true;
    setFound([]);
    if (providerId) api.toolResources(providerId).then((r) => live && setFound(r), () => {});
    return () => void (live = false);
  }, [api, providerId]);

  if (!initial && !usable.length) return <Hint>先に「Bot を編集」の「道具」で、見張りたいサーバーの「リソースの読み取り」を選んでください。</Hint>;

  const save = async () => {
    setBusy(true);
    const body = { uri: uri.trim(), instruction: instruction.trim() };
    try {
      await (initial ? api.updateSubscription(bot.id, initial.id, body) : api.addSubscription(bot.id, { providerId, ...body }));
      onDone(true);
    } catch (e) {
      report(e);
      setBusy(false);
    }
  };

  // Web の datalist の代わりに、書きかけに合う候補を下に並べる
  const q = uri.trim().toLowerCase();
  const hints = found.filter((r) => r.uri !== uri && (!q || r.uri.toLowerCase().includes(q) || r.name.toLowerCase().includes(q))).slice(0, 8);

  return (
    <View style={{ gap: 12 }}>
      {!initial && (
        <Field label="サーバー">
          <Select title="サーバー" value={providerId} options={usable.map((p) => ({ value: p.id, label: p.name }))} onChange={setProviderId} />
        </Field>
      )}
      <Field label="見張るリソースの URI">
        <Input value={uri} maxLength={1000} onChangeText={setUri} placeholder="file:///notes/todo.md" autoCapitalize="none" autoCorrect={false} />
        {hints.length > 0 && (
          <View style={{ gap: 2 }}>
            {hints.map((r) => (
              <Pressable key={r.uri} onPress={() => setUri(r.uri)} style={({ pressed }) => ({ borderRadius: 6, paddingHorizontal: 8, paddingVertical: 6, backgroundColor: pressed ? t.hover : "transparent" })}>
                <Text numberOfLines={1} style={{ fontFamily: mono, fontSize: 12, color: t.text }}>
                  {r.uri}
                </Text>
                {r.name ? <Hint small>{r.name}</Hint> : null}
              </Pressable>
            ))}
          </View>
        )}
      </Field>
      <Field label="変わったらどうするか">
        <Textarea rows={3} value={instruction} maxLength={4000} onChangeText={setInstruction} placeholder="例: 中身を読んで、増えた予定を教えて" />
      </Field>
      <View style={{ flexDirection: "row", justifyContent: "flex-end", gap: 8 }}>
        <Button size="sm" onPress={() => onDone(false)}>
          キャンセル
        </Button>
        <Button size="sm" variant="primary" loading={busy} disabled={!uri.trim() || !instruction.trim()} onPress={() => void save()}>
          保存
        </Button>
      </View>
    </View>
  );
}

export function SubscriptionsPanel({ bot, onClose }: { bot: BotView; onClose(): void }) {
  const { api } = useClient();
  const { toolProviders, report } = useApp();
  const t = useTheme();
  const [items, setItems] = useState<SubscriptionView[]>();
  const [editing, setEditing] = useState<string | null>(null);

  const reload = useCallback(() => api.subscriptions(bot.id).then(setItems), [api, bot.id]);
  // つながったかどうかは、後から変わる
  useEffect(() => {
    reload().catch(report);
    const t = setInterval(() => void reload().catch(() => {}), POLL_MS);
    return () => clearInterval(t);
  }, [reload, report]);

  const act = (fn: () => Promise<unknown>) => void fn().then(reload).catch(report);
  const done = (saved: boolean) => {
    setEditing(null);
    if (saved) void reload().catch(report);
  };

  return (
    <Modal open wide onClose={onClose} title={`${bot.name} の変更の見張り`}>
      <Hint>MCP サーバーのリソースが変わったら、書いておいた指示で Bot が動きます。1 つにつき 1 時間に 20 回までです。</Hint>
      {editing === "new" ? (
        <SubscriptionForm bot={bot} onDone={done} />
      ) : (
        <Button size="sm" icon={Plus} onPress={() => setEditing("new")}>
          追加
        </Button>
      )}
      <Rows>
        {items?.map((s) => (
          <View key={s.id} style={{ padding: 12 }}>
            {editing === s.id ? (
              <SubscriptionForm bot={bot} initial={s} onDone={done} />
            ) : (
              <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 8 }}>
                <View style={{ flex: 1, minWidth: 0, gap: 4 }}>
                  <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
                    <Txt style={{ fontWeight: "500" }}>{toolProviders.find((p) => p.id === s.providerId)?.name ?? s.providerId}</Txt>
                    <Status s={s} />
                  </View>
                  <Text selectable style={{ fontFamily: mono, fontSize: 12, lineHeight: 16, color: t.subtle }}>
                    {s.uri}
                  </Text>
                  <Txt>{s.instruction}</Txt>
                  {s.status?.error && <Text style={{ fontSize: 12, lineHeight: 16, color: t.danger }}>{s.status.error}</Text>}
                  {s.status?.state === "watching" && s.status.at && (
                    <Hint small>
                      {when(s.status.at)} から見張っています{s.status.lostAt && `（その前に切れたのは ${when(s.status.lostAt)}）`}。つながっていない間の変更は届きません
                    </Hint>
                  )}
                  <Checkbox label="見張る" checked={s.enabled} onChange={(enabled) => act(() => api.updateSubscription(bot.id, s.id, { enabled }))} />
                </View>
                <Button size="sm" variant="ghost" accessibilityLabel="編集" icon={Pencil} onPress={() => setEditing(s.id)} />
                <Button
                  size="sm"
                  variant="danger"
                  accessibilityLabel="削除"
                  icon={Trash2}
                  onPress={async () => {
                    if (await confirmAsk("この見張りを削除しますか？", { ok: "削除", destructive: true })) act(() => api.deleteSubscription(bot.id, s.id));
                  }}
                />
              </View>
            )}
          </View>
        ))}
        {items?.length === 0 && <Hint style={{ paddingHorizontal: 12, paddingVertical: 24, textAlign: "center" }}>まだありません</Hint>}
      </Rows>
    </Modal>
  );
}
