// Web の settings/GeneralTab.tsx と NotificationsCard.tsx を移したもの
import { useCallback, useEffect, useState } from "react";
import { Text, useColorScheme, View } from "react-native";
import * as Clipboard from "expo-clipboard";
import { Check, Copy, KeyRound, LogOut, Send, Trash2 } from "lucide-react-native";
import type { ApiTokenView, PushDeviceView } from "@karakuri/client";
import { useApp, useClient } from "@karakuri/client/react";
import { cacheSize, clearCache } from "../platform/cache";
import { disablePush, enablePush, savedDevice } from "../platform/push";
import { clearWidget } from "../widget/WidgetSync";
import { useSession } from "../session";
import { Button, Card, Checkbox, confirmAsk, Field, H2, Hint, Input, mono, Rows, Select, Txt } from "../ui/kit";
import { useTheme } from "../ui/theme";

const day = (iso: string) => new Date(iso).toLocaleDateString("ja-JP", { year: "numeric", month: "numeric", day: "numeric" });

function zoneList(current?: string): string[] {
  let all: string[] = [];
  try {
    all = (Intl as unknown as { supportedValuesOf?(k: string): string[] }).supportedValuesOf?.("timeZone") ?? [];
  } catch {
    // 使えないときは、今の値と UTC だけ
  }
  return [...new Set([...(current ? [current] : []), ...all, "UTC"])].sort();
}

function NotificationsCard() {
  const { api } = useClient();
  const { toast, report } = useApp();
  const t = useTheme();
  const [devices, setDevices] = useState<PushDeviceView[]>([]);
  const [supported, setSupported] = useState<boolean>();
  const [mine, setMine] = useState<string>();
  const [busy, setBusy] = useState(false);
  const reload = useCallback(async () => {
    const r = await api.push();
    setDevices(r.devices);
    setSupported((r.kinds ?? []).includes("fcm"));
    setMine((await savedDevice())?.id);
  }, [api]);
  useEffect(() => void reload().catch(report), [reload, report]);
  const on = !!mine && devices.some((d) => d.id === mine);

  const run = (fn: () => Promise<void>) => async () => {
    setBusy(true);
    try {
      await fn();
    } catch (e) {
      report(e);
    } finally {
      await reload().catch(() => {});
      setBusy(false);
    }
  };
  const toggle = run(async () => {
    if (on) return disablePush(api);
    await enablePush(api);
    toast("この端末で通知を受け取ります", "success");
  });

  return (
    <Card>
      <View style={{ gap: 4 }}>
        <H2>通知</H2>
        <Hint>画面を閉じていても、返信・失敗・承認待ちを知らせます。Bot ごとのオン・オフは、Bot の編集画面で選べます。</Hint>
      </View>
      {/* Web は Checkbox の下に mt-2 で注意を出す */}
      <View style={{ gap: 8 }}>
        <Checkbox label="この端末で受け取る" checked={on} disabled={busy || (!on && supported === false)} onChange={() => void toggle()} />
        {supported === false && !on ? (
          <Text style={{ fontSize: 14, lineHeight: 20, color: t.warn }}>サーバーがアプリへの通知に対応していません。サーバーに KARAKURI_FCM_SERVICE_ACCOUNT を設定してください。</Text>
        ) : (
          <Hint small>音声アシスタントのアプリや、この端末のブラウザでも通知を受けていると、同じ知らせが重なって届きます。どれか 1 つにしてください。</Hint>
        )}
      </View>
      {devices.length > 0 && (
        <View style={{ borderTopWidth: 1, borderColor: t.cardBorder }}>
          <Rows bordered={false}>
            {devices.map((d) => (
              <View key={d.id} style={{ flexDirection: "row", alignItems: "center", gap: 8, paddingVertical: 10 }}>
                <View style={{ flex: 1, minWidth: 0 }}>
                  <Txt numberOfLines={1}>{d.label}</Txt>
                  <Hint small>
                    {d.id === mine && "この端末 · "}
                    {day(d.createdAt)} に登録
                  </Hint>
                  {d.lastError ? (
                    <Text style={{ fontSize: 12, lineHeight: 16, color: t.danger }}>
                      {day(d.lastError.at)} に送れませんでした：
                      {d.lastError.message}
                    </Text>
                  ) : null}
                </View>
                <Button
                  size="sm"
                  icon={Send}
                  disabled={busy}
                  onPress={run(async () => {
                    const r = await api.testPushDevice(d.id);
                    if (!r.ok) throw new Error(`送れませんでした：${r.error}`);
                    toast("送りました。届かないときは、端末の側の通知の設定を確認してください");
                  })}
                >
                  試しに送る
                </Button>
                <Button
                  size="sm"
                  variant="danger"
                  icon={Trash2}
                  accessibilityLabel={`${d.label} を削除`}
                  disabled={busy}
                  onPress={run(async () => {
                    if (d.id === mine) return disablePush(api);
                    if (await confirmAsk(`「${d.label}」に通知を送るのをやめますか？`, { ok: "やめる", destructive: true })) await api.deletePushDevice(d.id);
                  })}
                />
              </View>
            ))}
          </Rows>
        </View>
      )}
    </Card>
  );
}

function ApiTokensCard() {
  const { api } = useClient();
  const { toast, report } = useApp();
  const t = useTheme();
  const dark = useColorScheme() === "dark";
  const [tokens, setTokens] = useState<ApiTokenView[]>([]);
  const [label, setLabel] = useState("");
  const [creating, setCreating] = useState(false);
  const [issued, setIssued] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => void api.tokens().then((r) => setTokens(r.tokens), report), [api, report]);

  const create = async () => {
    if (!label.trim()) return;
    setCreating(true);
    try {
      const r = await api.createToken(label.trim());
      setIssued(r.token);
      setLabel("");
      setTokens((cur) => [r.item, ...cur]);
      toast("API トークンを発行しました", "success");
    } catch (e) {
      report(e);
    } finally {
      setCreating(false);
    }
  };

  const remove = async (x: ApiTokenView) => {
    if (!(await confirmAsk(`トークン「${x.label}」を無効化しますか？\nこのトークンを使っている端末は接続できなくなります。`, { ok: "無効化", destructive: true }))) return;
    try {
      await api.deleteToken(x.id);
      setTokens((cur) => cur.filter((y) => y.id !== x.id));
      toast("トークンを削除しました", "success");
    } catch (e) {
      report(e);
    }
  };

  return (
    <Card>
      <View style={{ gap: 2 }}>
        <H2>個人用 API トークン</H2>
        <Hint small>モバイル音声アシスタントアプリや常駐ブリッジから Bearer 認証で接続するためのトークンです</Hint>
      </View>
      {/* スマホの幅では、欄とボタンを縦に gap-2 で並べる */}
      <View style={{ gap: 8 }}>
        <Field label="端末・用途の名前">
          <Input value={label} onChangeText={setLabel} placeholder="Android (Pixel / Even G2)" onSubmitEditing={() => void create()} returnKeyType="done" />
        </Field>
        <Button icon={KeyRound} loading={creating} disabled={!label.trim()} onPress={() => void create()}>
          トークンを発行
        </Button>
      </View>
      {issued && (
        <View style={{ borderWidth: 1, borderColor: dark ? "#065f46" : "#6ee7b7", backgroundColor: dark ? "#022c2266" : "#ecfdf5b3", borderRadius: 12, padding: 14, gap: 8 }}>
          <Text style={{ fontSize: 12, lineHeight: 16, fontWeight: "500", color: t.tones.green.fg }}>このトークンは一度だけ表示されます。アプリの設定に貼り付けて保管してください。</Text>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
            <Text
              selectable
              style={{ flex: 1, minWidth: 0, fontFamily: mono, fontSize: 12, lineHeight: 16, color: t.text, backgroundColor: t.field, borderRadius: 8, paddingHorizontal: 12, paddingVertical: 6 }}
            >
              {issued}
            </Text>
            <Button
              size="sm"
              icon={copied ? Check : Copy}
              onPress={async () => {
                await Clipboard.setStringAsync(issued);
                setCopied(true);
                setTimeout(() => setCopied(false), 1800);
              }}
            >
              {copied ? "コピー済み" : "コピー"}
            </Button>
          </View>
        </View>
      )}
      {tokens.length > 0 && (
        <Rows>
          {tokens.map((x) => (
            <View key={x.id} style={{ flexDirection: "row", alignItems: "center", gap: 12, paddingHorizontal: 14, paddingVertical: 10 }}>
              <View style={{ flex: 1, minWidth: 0 }}>
                <Txt numberOfLines={1} style={{ fontWeight: "500" }}>
                  {x.label}
                </Txt>
                <Hint small>
                  発行: {new Date(x.createdAt).toLocaleDateString("ja-JP")}
                  {x.lastUsedAt && ` · 最終利用: ${new Date(x.lastUsedAt).toLocaleString("ja-JP")}`}
                </Hint>
              </View>
              <Button variant="danger" size="sm" icon={Trash2} onPress={() => void remove(x)}>
                削除
              </Button>
            </View>
          ))}
        </Rows>
      )}
    </Card>
  );
}

const sizeText = (n: number) => (n < 1024 * 1024 ? `${Math.ceil(n / 1024)} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`);

/** 前に読んだ一覧や会話の写し。消すと、次に開くときはサーバーから読み終えるまで待つ */
function CacheCard() {
  const { toast, report } = useApp();
  const [size, setSize] = useState<number>();
  const [busy, setBusy] = useState(false);
  const reload = useCallback(() => cacheSize().then(setSize, () => setSize(undefined)), []);
  useEffect(() => void reload(), [reload]);
  return (
    <Card>
      <H2>キャッシュ</H2>
      <Hint>前に読んだ一覧や会話をこの端末に置いて、通信が遅くても先に表示します。表示のあとにサーバーから読み直します。</Hint>
      <Txt>使っている大きさ: {size === undefined ? "-" : sizeText(size)}</Txt>
      <Button
        icon={Trash2}
        loading={busy}
        onPress={async () => {
          setBusy(true);
          try {
            await clearCache();
            toast("キャッシュを消しました", "success");
          } catch (e) {
            report(e);
          } finally {
            await reload();
            setBusy(false);
          }
        }}
      >
        キャッシュを消す
      </Button>
    </Card>
  );
}

export function GeneralTab() {
  const { api } = useClient();
  const { settings, me, reloadConfig, toast, report } = useApp();
  const { session, logout } = useSession();
  const t = useTheme();
  const zones = zoneList(settings.timezone);
  return (
    <View style={{ gap: 24 }}>
      <Card>
        <H2>日時</H2>
        <Field label="タイムゾーン" hint="モデルに伝えるメッセージの受信日時に使います">
          <Select
            title="タイムゾーン"
            value={settings.timezone ?? ""}
            options={zones.map((z) => ({ value: z, label: z }))}
            onChange={async (v) => {
              try {
                await api.updateSettings({ timezone: v });
                await reloadConfig();
                toast("保存しました", "success");
              } catch (err) {
                report(err);
              }
            }}
          />
        </Field>
      </Card>

      <NotificationsCard />

      <ApiTokensCard />

      <CacheCard />

      <Card>
        <H2>アカウント</H2>
        <View style={{ gap: 8 }}>
          {(
            [
              ["サーバー", session?.server ?? "-"],
              ["メール", me?.email ?? "-"],
              ["名前", me?.name ?? "-"],
              ["認証", `SaaS OIDC（${me?.via === "bearer" ? "Bearer" : "セッション"}）`],
            ] as const
          ).map(([k, v]) => (
            <View key={k} style={{ flexDirection: "row" }}>
              <Text style={{ width: 128, fontSize: 14, lineHeight: 20, color: t.subtle }}>{k}</Text>
              <Txt style={{ flex: 1 }}>{v}</Txt>
            </View>
          ))}
        </View>
        <Button
          style={{ marginTop: 4 }}
          icon={LogOut}
          onPress={async () => {
            if (await confirmAsk("この端末のトークンをサーバーから消します。もう一度使うときは、ログインし直してください。", { title: "ログアウトしますか", ok: "ログアウト", destructive: true })) {
              await disablePush(api).catch(() => {}); // 消せなくても、ログアウトは続ける
              await logout();
              await clearWidget();
            }
          }}
        >
          ログアウト
        </Button>
        {!session?.tokenId ? <Hint small>貼り付けたトークンは、ログアウトしてもサーバーに残ります。上の一覧から消してください。</Hint> : null}
      </Card>
    </View>
  );
}
