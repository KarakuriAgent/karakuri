// Web の settings/AgentForm.tsx を移したもの
import { useState } from "react";
import { Pressable, Text, View } from "react-native";
import { router } from "expo-router";
import * as ImagePicker from "expo-image-picker";
import { shrink } from "../platform/image";
import { Camera, Trash2, Volume2 } from "lucide-react-native";
import { playAudio } from "../platform/audio";
import {
  cleanCommandSettings,
  cleanPolicies,
  closestLevel,
  DEFAULT_MAX_TURNS,
  MAIN_GROUP_ID,
  modelsForTask,
  providersForTask,
  resolveTtsSelectionMeta,
  saveGroupMain,
  thinkingOptions,
  type AgentBody,
  type AgentProfile,
  type CommandSettings,
  toolsByOf,
} from "@karakuri/client";
import { useApp, useClient } from "@karakuri/client/react";
import { Avatar } from "../ui/Avatar";
import { Button, Checkbox, confirmAsk, Field, Hint, Input, Modal, mono, numOrUndef, Select, Textarea } from "../ui/kit";
import { useTheme } from "../ui/theme";
import { AgentJudge } from "./JudgeCard";
import { SkillPicker } from "./SkillPicker";
import { ToolPicker } from "./ToolPicker";

/** サーバーが受け取るアイコンの大きさ（512KB）を、data URL の文字数にしたもの */
const MAX_AVATAR_CHARS = Math.ceil((512 * 1024) / 3) * 4;

/** 名前から ID を作る。ID はほかの Bot への宛先にもなるので、英数字の名前ならそのまま使う */
function makeId(name: string, taken: string[]): string {
  const slug = name.trim().toLowerCase().replace(/\s+/g, "-");
  const base = /^[a-z0-9][a-z0-9._-]*$/.test(slug) ? slug : "bot";
  for (let i = base === "bot" ? 1 : 0; ; i++) {
    const id = i ? `${base}-${i}` : base;
    if (!taken.includes(id)) return id;
  }
}

/** 画像を選び、正方形に切り抜いて 256px に縮める（Web の readAvatar と同じ大きさ）。色は付けない（ID から決まる色になる） */
async function pickAvatar(): Promise<NonNullable<AgentProfile["avatar"]> | undefined> {
  const r = await ImagePicker.launchImageLibraryAsync({ mediaTypes: ["images"], allowsEditing: true, aspect: [1, 1], quality: 1 });
  const a = r.canceled ? undefined : r.assets[0];
  if (!a) return undefined;
  const img = await shrink(a.uri, 256, 0.85);
  if (img.data.length > MAX_AVATAR_CHARS) throw new Error("画像が大きすぎます（512KB まで）");
  return { image: `data:${img.mimeType};base64,${img.data}` };
}

/** チャット用エージェントと Bot の作成・編集 */
export function AgentForm({
  kind,
  initial,
  groupId: initialGroup = MAIN_GROUP_ID,
  asMain,
  onClose,
}: {
  kind: AgentProfile["kind"];
  initial?: AgentProfile;
  /** 新しい Bot を入れるグループ */
  groupId?: string;
  /** メインの Bot として作る */
  asMain?: boolean;
  onClose(): void;
}) {
  const { api } = useClient();
  const { agents, bots, groups, models, settings, voiceStatus, toolProviders, providers, plugins, reloadConfig, toast, report } = useApp();
  const t = useTheme();
  const [previewingVoice, setPreviewingVoice] = useState(false);
  const isBot = kind === "bot";
  const isMain = !!initial && initial.id === settings.mainBotId;
  const leads = (id?: string) => !!initial && groups.find((g) => g.id === id)?.leadBotId === initial.id;
  const [id, setId] = useState(initial?.id ?? "");
  const [avatar, setAvatar] = useState(initial?.avatar);
  const [description, setDescription] = useState(initial?.description ?? "");
  const [groupId, setGroupId] = useState(initial?.groupId ?? initialGroup);
  const [messaging, setMessaging] = useState(initial?.messaging ?? true);
  const [notify, setNotify] = useState(initial?.notify ?? true);
  const [main, setMain] = useState(asMain || isMain || leads(initial?.groupId));
  /** 移る先のグループのメインを、黙って入れ替えないように選び直してもらう */
  const pickGroup = (id: string) => {
    setGroupId(id);
    setMain(leads(id));
  };
  const [name, setName] = useState(initial?.name ?? "");
  const [modelId, setModelId] = useState(initial?.modelId ?? models[0]?.id ?? "");
  const [thinking, setThinking] = useState<AgentProfile["thinkingLevel"]>(initial?.thinkingLevel ?? "off");
  const [prompt, setPrompt] = useState(initial?.systemPrompt ?? "");
  const [temp, setTemp] = useState(String(initial?.params?.temperature ?? ""));
  const [maxTok, setMaxTok] = useState(String(initial?.params?.maxTokens ?? ""));
  const [unlimited, setUnlimited] = useState(initial?.maxTurns === 0);
  const [maxTurns, setMaxTurns] = useState(initial?.maxTurns ? String(initial.maxTurns) : "");
  const [tools, setTools] = useState(initial?.tools ?? []);
  const [skills, setSkills] = useState(initial?.skills ?? []);
  const [secrets, setSecrets] = useState<Record<string, string>>({});
  const [judge, setJudge] = useState(initial?.approvalJudge ?? {});
  /** このモデルの道具を決めるプラグイン */
  const toolsBy = toolsByOf(modelId, models, providers, plugins.plugins);
  const [customVoice, setCustomVoice] = useState(Boolean(initial?.voice));
  const [voiceProviderId, setVoiceProviderId] = useState(initial?.voice ? (initial.voice.providerId ?? "") : (settings.voice?.tts.providerId ?? voiceStatus?.ttsProviderId ?? ""));
  const [voiceModelId, setVoiceModelId] = useState(initial?.voice ? (initial.voice.modelId ?? "") : (settings.voice?.tts.modelId ?? voiceStatus?.models?.tts?.id ?? ""));
  const [voiceName, setVoiceName] = useState(initial?.voice?.voice ?? settings.voice?.tts.voice ?? voiceStatus?.voices[0] ?? "none");
  const [voiceCaption, setVoiceCaption] = useState(initial?.voice?.voiceCaption ?? "");
  const [voiceInstructions, setVoiceInstructions] = useState(initial?.voice?.instructions ?? "");
  const [voiceSpeed, setVoiceSpeed] = useState(String(initial?.voice?.speed ?? ""));
  const [busy, setBusy] = useState(false);
  const ttsProviders = providersForTask(voiceStatus?.providers, "tts");
  // 「全体設定を使う」なら、プロバイダーもモデルも全体のものに従う
  const globalTts = { providerId: settings.voice?.tts.providerId ?? voiceStatus?.ttsProviderId, modelId: settings.voice?.tts.modelId };
  const ttsModels = voiceProviderId ? modelsForTask(voiceStatus?.availableModels, "tts", voiceProviderId) : [];
  const ttsMeta = resolveTtsSelectionMeta(voiceStatus, voiceProviderId || globalTts.providerId, (voiceProviderId ? voiceModelId : globalTts.modelId) || undefined, voiceName);
  const model = models.find((m) => m.id === modelId);

  const peers = bots.filter((b) => b.groupId === groupId && b.id !== initial?.id && b.messaging !== false);
  const newId = id.trim() || (isBot ? makeId(name, agents.map((a) => a.id)) : "");
  const duplicate = !initial && agents.some((a) => a.id === newId);

  const remove = async () => {
    if (!(await confirmAsk(`「${initial!.name}」を削除しますか？\n会話と記憶も消えます。元に戻せません。`, { ok: "削除", destructive: true }))) return;
    setBusy(true);
    try {
      await api.deleteAgent(initial!.id);
      onClose();
      await reloadConfig();
    } catch (e) {
      setBusy(false);
      report(e);
    }
  };

  const submit = async () => {
    setBusy(true);
    try {
      const params = { temperature: numOrUndef(temp), maxTokens: numOrUndef(maxTok) };
      const body: AgentBody = {
        avatar: avatar ?? null,
        name: name.trim(),
        modelId,
        thinkingLevel: closestLevel(model, thinking),
        systemPrompt: prompt,
        params: params.temperature === undefined && params.maxTokens === undefined ? undefined : params,
        maxTurns: unlimited ? 0 : (numOrUndef(maxTurns) ?? null),
        tools: tools.filter((b) => toolProviders.some((p) => p.id === b.providerId)).map((b) => ({
          ...b,
          policies: cleanPolicies(b.policies ?? {}),
          ...(b.settings && toolProviders.find((p) => p.id === b.providerId)?.kind === "command" ? { settings: cleanCommandSettings(b.settings) } : {}),
        })),
        approvalJudge: judge.modelId !== undefined || judge.guide?.trim() ? judge : null,
        voice: customVoice
          ? {
              ...(voiceProviderId.trim() ? { providerId: voiceProviderId.trim() } : {}),
              ...(voiceModelId.trim() ? { modelId: voiceModelId.trim() } : {}),
              ...(voiceName.trim() ? { voice: voiceName.trim() } : {}),
              ...(voiceCaption.trim() ? { voiceCaption: voiceCaption.trim() } : {}),
              ...(voiceInstructions.trim() ? { instructions: voiceInstructions.trim() } : {}),
              ...(numOrUndef(voiceSpeed) !== undefined ? { speed: numOrUndef(voiceSpeed) } : {}),
            }
          : null,
        skills,
        notify,
        ...(isBot ? { description: description.trim(), groupId, messaging } : {}),
      };
      const { updateAgent, createAgent } = isBot ? { updateAgent: api.updateBot, createAgent: api.createBot } : api;
      const saved = initial ? await updateAgent(initial.id, body) : await createAgent({ ...body, id: newId });
      const known = new Set(body.tools!.flatMap((b) => ((b.settings as CommandSettings | undefined)?.env ?? []).flatMap((e) => (e.secret ? [e.name] : []))));
      const failed: string[] = [];
      for (const [name, value] of Object.entries(secrets)) if (value && known.has(name)) await api.setAgentSecret(saved.id, name, value).catch(() => failed.push(name));
      if (failed.length) toast(`秘密の値を保存できませんでした：${failed.join("、")}。編集画面から入れ直してください`, "error");
      if (isBot) await saveGroupMain(api, groups.find((g) => g.id === groupId), saved.id, !!main, settings.mainBotId);
      await reloadConfig();
      if (isBot && !initial) router.push(`/b/${encodeURIComponent(saved.id)}`);
      toast("保存しました", "success");
      onClose();
    } catch (e) {
      report(e);
    } finally {
      setBusy(false);
    }
  };

  // Web は grid-cols-2（スマホの幅でも 2 列のまま）
  const half = { flex: 1, minWidth: 0 };

  return (
    <Modal
      open
      wide
      onClose={onClose}
      title={initial ? `${initial.name} を編集` : asMain ? "メインの Bot を作成" : isBot ? "Bot を作成" : "エージェントを作成"}
      footer={
        <>
          {isBot && initial && (
            <Button style={{ marginRight: "auto" }} variant="danger" icon={Trash2} iconSize={14} disabled={busy} onPress={() => void remove()}>
              削除
            </Button>
          )}
          <Button onPress={onClose}>キャンセル</Button>
          <Button variant="primary" loading={busy} disabled={!name.trim() || !modelId || !(initial || newId) || duplicate} onPress={() => void submit()}>
            保存
          </Button>
        </>
      }
    >
      <View style={{ flexDirection: "row", alignItems: "center", gap: 16 }}>
        <Pressable onPress={() => void pickAvatar().then((a) => a && setAvatar(a), report)} accessibilityLabel="アイコンを選ぶ" accessibilityRole="button">
          <Avatar agent={{ id: newId || "new", name: name.trim() || "?", avatar }} size={64} />
          <View style={{ position: "absolute", right: -4, bottom: -4, borderRadius: 999, borderWidth: 2, borderColor: t.sheet, backgroundColor: t.primary, padding: 4 }}>
            <Camera size={12} color={t.onPrimary} />
          </View>
        </Pressable>
        <View style={{ flex: 1, gap: 4 }}>
          <Hint>アイコンの画像。正方形に切り抜かれます</Hint>
          {avatar && (
            <Text style={{ fontSize: 14, lineHeight: 20, color: t.danger, alignSelf: "flex-start" }} onPress={() => setAvatar(undefined)}>
              画像を外す
            </Text>
          )}
        </View>
      </View>
      <View style={{ flexDirection: "row", gap: 12 }}>
        <Field label="名前" style={half}>
          <Input value={name} onChangeText={setName} placeholder={isBot ? "秘書" : "アシスタント"} />
        </Field>
        <Field label="ID" style={half} hint={initial ? "作成後は変更できません" : duplicate ? "この ID はもう使われています" : isBot ? "空なら自動で付けます（英数字と . _ -）" : "英数字と . _ : / -"}>
          <Input
            value={id}
            onChangeText={setId}
            editable={!initial}
            placeholder={isBot && name.trim() ? newId : "assistant"}
            autoCapitalize="none"
            autoCorrect={false}
            style={{ fontFamily: mono }}
          />
        </Field>
      </View>
      {isBot && (
        <>
          <Field label="役割の説明（任意）" hint="同じグループのほかの Bot が、何を頼めるかを知るために読みます">
            <Input maxLength={1000} value={description} onChangeText={setDescription} placeholder="予定の整理と、調べものの取りまとめ" />
          </Field>
          <Field label="グループ" hint={isMain ? "メインの Bot はメイングループから移せません。先に別の Bot をメインにしてください" : undefined}>
            <Select title="グループ" value={groupId} onChange={pickGroup} disabled={isMain || asMain} options={groups.map((g) => ({ value: g.id, label: g.name }))} />
          </Field>
          {initial?.groupId && groupId !== initial.groupId && (
            <View style={{ borderRadius: 8, backgroundColor: t.tones.amber.bg, paddingHorizontal: 12, paddingVertical: 8 }}>
              <Text style={{ color: t.tones.amber.fg, fontSize: 14, lineHeight: 20 }}>移動すると、今のグループの Bot とはやりとりできなくなります。</Text>
            </View>
          )}
          <View style={{ flexDirection: "row", flexWrap: "wrap", columnGap: 24, rowGap: 8 }}>
            <Checkbox label="同じグループの Bot とやりとりする" checked={messaging} onChange={setMessaging} />
            <Checkbox label="メインの Bot にする" checked={!!main} disabled={isMain || asMain} onChange={setMain} />
          </View>
          {messaging && <Hint small>やりとりできる相手: {peers.map((b) => b.name).join("、") || "まだいません"}</Hint>}
        </>
      )}
      <View style={{ gap: 4 }}>
        <Checkbox label="端末に通知する" checked={notify} onChange={setNotify} />
        <Hint small>{isBot ? "" : "すべてのチャットに効きます。"}承認待ちは、オフでも通知します。受け取る端末は、設定の「一般」で選びます</Hint>
      </View>
      <View style={{ flexDirection: "row", gap: 12 }}>
        <Field label="モデル" style={half}>
          <Select title="モデル" value={modelId} onChange={setModelId} options={models.map((m) => ({ value: m.id, label: m.id }))} />
        </Field>
        <Field
          label="思考の深さ"
          style={half}
          hint={model?.reasoning ? "深いほど、答えが出るまで時間がかかります" : "このモデルには思考の設定がありません。プロバイダーの「モデル取得」で更新すると、対応していれば選べるようになります"}
        >
          <Select title="思考の深さ" value={closestLevel(model, thinking)} onChange={(v) => setThinking(v)} disabled={!model?.reasoning} options={thinkingOptions(model)} />
        </Field>
      </View>
      <Field label="システムプロンプト">
        <Textarea rows={10} value={prompt} onChangeText={setPrompt} placeholder="あなたは丁寧なアシスタントです。" />
      </Field>
      <View style={{ flexDirection: "row", gap: 12 }}>
        <Field label="temperature（任意）" hint="空ならモデルの既定値" style={half}>
          <Input keyboardType="decimal-pad" value={temp} onChangeText={setTemp} placeholder="0.7" />
        </Field>
        <Field label="最大出力トークン（任意）" hint="空ならモデルの上限" style={half}>
          <Input keyboardType="number-pad" value={maxTok} onChangeText={setMaxTok} />
        </Field>
      </View>
      <View style={{ flexDirection: "row", gap: 12 }}>
        <Field label="応答の上限（任意）" hint={`1 回の依頼でモデルが応答できる回数。空なら ${DEFAULT_MAX_TURNS} 回`} style={half}>
          <Input keyboardType="number-pad" value={unlimited ? "" : maxTurns} onChangeText={setMaxTurns} placeholder={unlimited ? "制限なし" : String(DEFAULT_MAX_TURNS)} editable={!unlimited} />
        </Field>
        <View style={[half, { paddingTop: 30 }]}>
          <Checkbox label="制限なし" checked={unlimited} onChange={setUnlimited} />
        </View>
      </View>
      {(settings.voice?.enabled || initial?.voice) && (
        <View style={{ gap: 12, borderWidth: 1, borderColor: t.cardBorder, borderRadius: 12, padding: 16 }}>
          <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
            <View style={{ flexShrink: 1 }}>
              <Text style={{ fontSize: 14, lineHeight: 20, fontWeight: "500", color: t.text }}>音声通話の声</Text>
              <Hint small>オフにすると、設定の「音声」で選んだ既定の声を使います</Hint>
            </View>
            <Checkbox label="このエージェント専用の声を使う" checked={customVoice} onChange={setCustomVoice} />
          </View>
          {customVoice && (
            <View style={{ gap: 12, paddingTop: 4 }}>
              {ttsProviders.length > 0 && (
                <View style={{ gap: 12 }}>
                  <Field label="TTS プロバイダー">
                    <Select
                      title="TTS プロバイダー"
                      value={voiceProviderId}
                      onChange={(nextPid) => {
                        setVoiceProviderId(nextPid);
                        const firstModel = nextPid ? modelsForTask(voiceStatus?.availableModels, "tts", nextPid)[0] : undefined;
                        setVoiceModelId(firstModel?.modelId ?? "");
                        setVoiceName(nextPid ? (firstModel?.voices?.[0] ?? "none") : (settings.voice?.tts.voice ?? "none"));
                      }}
                      options={[
                        { value: "", label: "全体設定を使う" },
                        ...ttsProviders.map((p) => ({ value: p.provider.id, label: `${p.provider.name} (${p.provider.kind})` })),
                      ]}
                    />
                  </Field>
                  <Field label="TTS モデル（FT 含む）">
                    <Select
                      title="TTS モデル"
                      value={voiceModelId}
                      disabled={!voiceProviderId}
                      onChange={(nextMid) => {
                        setVoiceModelId(nextMid);
                        const found = ttsModels.find((m) => m.modelId === nextMid);
                        if (found?.voices?.length) setVoiceName(found.voices[0]!);
                      }}
                      options={[
                        { value: "", label: voiceProviderId ? "プロバイダー既定" : "全体設定を使う" },
                        ...ttsModels.map((m) => ({ value: m.modelId, label: m.name })),
                      ]}
                    />
                  </Field>
                </View>
              )}
              <View style={{ flexDirection: "row", gap: 12 }}>
                <Field label="声（voice）" style={half}>
                  <Select
                    title="声（voice）"
                    value={voiceName}
                    onChange={setVoiceName}
                    options={ttsMeta.voices.map((v) => ({
                      value: v,
                      label: v === "none" ? "none（モデル既定／キャプション指定）" : v,
                    }))}
                  />
                </Field>
                <Field label="話す速さ（任意）" hint="空なら全体設定の値" style={half}>
                  <Input keyboardType="decimal-pad" value={voiceSpeed} onChangeText={setVoiceSpeed} placeholder="1.0" />
                </Field>
              </View>
              {(ttsMeta.supportsVoiceCaption || voiceCaption.trim().length > 0) && (
                <Field label="声質の説明（voice_caption・任意）">
                  <Input value={voiceCaption} onChangeText={setVoiceCaption} placeholder="落ち着いた穏やかな声" />
                </Field>
              )}
              {(ttsMeta.supportsInstructions || voiceInstructions.trim().length > 0) && (
                <Field label="話し方の指示（instructions・任意）">
                  <Input value={voiceInstructions} onChangeText={setVoiceInstructions} placeholder="親しみやすい会話調で" />
                </Field>
              )}
              <Button
                size="sm"
                style={{ alignSelf: "flex-start" }}
                icon={Volume2}
                loading={previewingVoice}
                onPress={async () => {
                  setPreviewingVoice(true);
                  try {
                    const blob = await api.previewVoiceTts({
                      text: `こんにちは、${name.trim() || "アシスタント"}です。よろしくお願いします。`,
                      ...(voiceProviderId.trim() ? { providerId: voiceProviderId.trim() } : {}),
                      ...(voiceModelId.trim() ? { modelId: voiceModelId.trim() } : {}),
                      tts: {
                        ...(voiceProviderId.trim() ? { providerId: voiceProviderId.trim() } : {}),
                        ...(voiceModelId.trim() ? { modelId: voiceModelId.trim() } : {}),
                        ...(voiceName.trim() ? { voice: voiceName.trim() } : {}),
                        ...(voiceCaption.trim() ? { voiceCaption: voiceCaption.trim() } : {}),
                        ...(voiceInstructions.trim() ? { instructions: voiceInstructions.trim() } : {}),
                        ...(numOrUndef(voiceSpeed) !== undefined ? { speed: numOrUndef(voiceSpeed) } : {}),
                      },
                    });
                    await playAudio(blob);
                  } catch (e) {
                    report(e);
                  } finally {
                    setPreviewingVoice(false);
                  }
                }}
              >
                試しに聴く
              </Button>
            </View>
          )}
        </View>
      )}
      {toolsBy ? (
        <View style={{ gap: 4 }}>
          <Text style={{ fontSize: 13, lineHeight: 19, fontWeight: "500", color: t.label }}>道具とスキル</Text>
          <Hint>このモデルが使う道具は、Bot ではなくプラグイン「{toolsBy.name}」で決めます。使う道具も権限も、設定の「{toolsBy.name}」で選びます。スキルは使えません。{tools.length > 0 ? "この Bot に選んだ道具は残っていて、ほかのモデルに変えるとまた使えます。" : ""}</Hint>
        </View>
      ) : (
        <>
          <ToolPicker value={tools} onChange={setTools} agentId={initial?.id} secrets={secrets} onSecrets={setSecrets} />
          {(tools.length > 0 || initial?.approvalJudge) && <AgentJudge value={judge} onChange={setJudge} agentModelId={modelId} />}
          <SkillPicker value={skills} onChange={setSkills} canRun={tools.some((b) => b.include.includes("run_command"))} />
        </>
      )}
    </Modal>
  );
}
