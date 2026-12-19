// Web の settings/ServerExtras.tsx を移したもの
import { useEffect, useState } from "react";
import { Pressable, ScrollView, Text, View } from "react-native";
import { ChevronRight, RefreshCw } from "lucide-react-native";
import type { RemoteSkillView, ToolLogLine, ToolPrompt, ToolProviderView } from "@karakuri/client";
import { useApp, useClient } from "@karakuri/client/react";
import { Badge, Button, Hint, mono } from "../ui/kit";
import { useTheme } from "../ui/theme";
import { ImportSkill } from "./ImportSkill";

type Section = "prompts" | "skills" | "logs";

/** 外のサーバーが用意した定型文・スキルと、送ってきたログ */
export function ServerExtras({ provider: p }: { provider: ToolProviderView }) {
  const { api } = useClient();
  const { report } = useApp();
  const t = useTheme();
  const ready = p.enabled && (!p.login || p.login.state === "ok") && !!p.check && !p.check.error;
  const [prompts, setPrompts] = useState<ToolPrompt[]>([]);
  const [logs, setLogs] = useState<ToolLogLine[]>([]);
  const [open, setOpen] = useState<Section | null>(null);
  const [skills, setSkills] = useState<RemoteSkillView[]>([]);
  const [importing, setImporting] = useState<RemoteSkillView>();

  // ないサーバーも多いので、あるときだけ見出しを出す。取れなくても、ほかの操作の邪魔はしない
  const loadLogs = () => (p.logs ? api.toolLogs(p.id) : Promise.resolve([]));
  useEffect(() => {
    let live = true;
    if (p.prompts && ready) api.toolPrompts(p.id).then((v) => live && setPrompts(v), () => {});
    else setPrompts([]);
    if (p.skills && ready) api.remoteSkills(p.id).then((v) => live && setSkills(v), () => {});
    else setSkills([]);
    loadLogs().then((v) => live && setLogs(v), () => {});
    return () => void (live = false);
  }, [p.id, p.prompts, p.skills, p.logs, ready, p.check?.at]);

  const toggle = (k: Section, label: string) => (
    <Pressable onPress={() => setOpen(open === k ? null : k)} accessibilityState={{ expanded: open === k }} style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
      <ChevronRight size={14} color={t.muted} style={{ transform: [{ rotate: open === k ? "90deg" : "0deg" }] }} />
      <Text style={{ fontSize: 13, lineHeight: 19, color: t.muted }}>{label}</Text>
    </Pressable>
  );
  if (!prompts.length && !skills.length && !logs.length) return null;

  return (
    <View style={{ gap: 8 }}>
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 16 }}>
        {prompts.length > 0 && toggle("prompts", `定型文 ${prompts.length} 個`)}
        {skills.length > 0 && toggle("skills", `スキル ${skills.length} 個${skills.some((s) => s.changed) ? "（更新あり）" : ""}`)}
        {logs.length > 0 && toggle("logs", "ログ")}
      </View>
      {open === "prompts" && prompts.length > 0 && (
        <View style={{ gap: 8 }}>
          <Hint small>このサーバーの道具を使う Bot との会話で、入力欄の「＋」から選べます。</Hint>
          <View style={{ gap: 6 }}>
            {prompts.map((x) => (
              <View key={x.name}>
                <Text style={{ fontSize: 13, lineHeight: 19, fontWeight: "500", color: t.muted }}>{x.label ?? x.name}</Text>
                {x.description ? <Hint small>{x.description}</Hint> : null}
              </View>
            ))}
          </View>
        </View>
      )}
      {open === "skills" && skills.length > 0 && (
        <View style={{ gap: 8 }}>
          <Hint small>中身を見てから取り込むと、ほかのスキルと同じように Bot に選べます。</Hint>
          <View style={{ gap: 8 }}>
            {skills.map((s) => (
              <View key={s.uri} style={{ flexDirection: "row", alignItems: "flex-start", gap: 12 }}>
                <View style={{ flex: 1, gap: 2 }}>
                  <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 6 }}>
                    <Text style={{ fontSize: 13, lineHeight: 19, fontWeight: "500", color: t.muted }}>{s.name}</Text>
                    {s.changed ? <Badge tone="amber">更新あり</Badge> : s.local ? <Badge tone="green">取り込み済み</Badge> : null}
                  </View>
                  <Hint small>{s.problem ? `取り込めません：${s.problem}` : s.description}</Hint>
                </View>
                {!s.problem && (!s.local || s.changed) && (
                  <Button size="sm" onPress={() => setImporting(s)}>
                    中身を見る
                  </Button>
                )}
              </View>
            ))}
          </View>
        </View>
      )}
      {importing && (
        <ImportSkill
          providerId={p.id}
          from={p.name}
          skill={importing}
          onClose={() => setImporting(undefined)}
          onDone={() => {
            setImporting(undefined);
            void api.remoteSkills(p.id).then(setSkills, report);
          }}
        />
      )}
      {open === "logs" && logs.length > 0 && (
        <View style={{ gap: 8 }}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
            <Hint small style={{ flex: 1 }}>
              サーバーが送ってきた警告とエラー。karakuri を再起動すると消えます。
            </Hint>
            <Pressable hitSlop={6} onPress={() => void loadLogs().then(setLogs, report)} style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
              <RefreshCw size={12} color={t.subtle} />
              <Text style={{ fontSize: 12, lineHeight: 16, color: t.subtle }}>読み直す</Text>
            </Pressable>
          </View>
          <ScrollView style={{ maxHeight: 256, borderRadius: 8, backgroundColor: t.side }} contentContainerStyle={{ padding: 12, gap: 4 }} nestedScrollEnabled>
            {[...logs].reverse().map((l, i) => (
              <Text key={i} selectable style={{ fontFamily: mono, fontSize: 12, lineHeight: 16, color: t.text }}>
                <Text style={{ color: t.subtle }}>
                  {new Date(l.at).toLocaleString("ja-JP")} {l.level}
                </Text>{" "}
                {l.text}
              </Text>
            ))}
          </ScrollView>
        </View>
      )}
    </View>
  );
}
