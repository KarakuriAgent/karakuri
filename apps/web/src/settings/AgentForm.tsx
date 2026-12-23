import { useRef, useState } from "react";
import { Camera, Trash2, Volume2 } from "lucide-react";
import { Avatar } from "../components/Avatar";
import { readAvatar } from "../lib/avatar";
import { api, MAIN_GROUP_ID, type AgentBody, type AgentProfile } from "../lib/api";
import { navigate } from "../lib/router";
import { useApp } from "../lib/store";
import { cleanCommandSettings, DEFAULT_MAX_TURNS, modelsForTask, providersForTask, resolveTtsSelectionMeta, saveGroupMain, type CommandSettings } from "@karakuri/client";
import { cleanPolicies, toolsByOf } from "@karakuri/client";
import { closestLevel, thinkingOptions } from "@karakuri/client";
import { AgentJudge } from "./JudgeCard";
import { SkillPicker } from "./SkillPicker";
import { ToolPicker } from "./ToolPicker";
import { Button, Checkbox, Field, Input, Modal, numOrUndef, Select, Textarea } from "../components/ui";

/** 名前から ID を作る。ID はほかの Bot への宛先にもなるので、英数字の名前ならそのまま使う */
function makeId(name: string, taken: string[]): string {
  const slug = name.trim().toLowerCase().replace(/\s+/g, "-");
  const base = /^[a-z0-9][a-z0-9._-]*$/.test(slug) ? slug : "bot";
  for (let i = base === "bot" ? 1 : 0; ; i++) {
    const id = i ? `${base}-${i}` : base;
    if (!taken.includes(id)) return id;
  }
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
  const { agents, bots, groups, models, settings, voiceStatus, toolProviders, providers, plugins, reloadConfig, toast, report } = useApp();
  const isBot = kind === "bot";
  const isMain = !!initial && initial.id === settings.mainBotId;
  const leads = (id?: string) => !!initial && groups.find((g) => g.id === id)?.leadBotId === initial.id;
  const [id, setId] = useState(initial?.id ?? "");
  const [avatar, setAvatar] = useState(initial?.avatar);
  const file = useRef<HTMLInputElement>(null);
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
  const [previewingVoice, setPreviewingVoice] = useState(false);
  const ttsProviders = providersForTask(voiceStatus?.providers, "tts");
  // 「全体設定を使う」なら、プロバイダーもモデルも全体のものに従う
  const globalTts = { providerId: settings.voice?.tts.providerId ?? voiceStatus?.ttsProviderId, modelId: settings.voice?.tts.modelId };
  const ttsModels = voiceProviderId ? modelsForTask(voiceStatus?.availableModels, "tts", voiceProviderId) : [];
  const ttsMeta = resolveTtsSelectionMeta(voiceStatus, voiceProviderId || globalTts.providerId, (voiceProviderId ? voiceModelId : globalTts.modelId) || undefined, voiceName);
  const [busy, setBusy] = useState(false);
  const model = models.find((m) => m.id === modelId);

  const peers = bots.filter((b) => b.groupId === groupId && b.id !== initial?.id && b.messaging !== false);
  const newId = id.trim() || (isBot ? makeId(name, agents.map((a) => a.id)) : "");
  const duplicate = !initial && agents.some((a) => a.id === newId);

  const remove = async () => {
    if (!confirm(`「${initial!.name}」を削除しますか？\n会話と記憶も消えます。元に戻せません。`)) return;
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
      if (isBot && !initial) navigate(`/b/${encodeURIComponent(saved.id)}`);
      toast("保存しました", "success");
      onClose();
    } catch (e) {
      report(e);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      open
      wide
      onClose={onClose}
      title={initial ? `${initial.name} を編集` : asMain ? "メインの Bot を作成" : isBot ? "Bot を作成" : "エージェントを作成"}
      footer={
        <>
          {isBot && initial && (
            <Button className="mr-auto" variant="danger" icon={<Trash2 className="size-3.5" />} disabled={busy} onClick={() => void remove()}>
              削除
            </Button>
          )}
          <Button onClick={onClose}>キャンセル</Button>
          <Button variant="primary" loading={busy} disabled={!name.trim() || !modelId || !(initial || newId) || duplicate} onClick={submit}>
            保存
          </Button>
        </>
      }
    >
      <div className="flex items-center gap-4">
        <button type="button" className="relative rounded-full" onClick={() => file.current?.click()} aria-label="アイコンを選ぶ">
          <Avatar agent={{ id: newId || "new", name: name.trim() || "?", avatar }} className="size-16 text-2xl" />
          <span className="absolute -right-1 -bottom-1 rounded-full border-2 border-white bg-zinc-900 p-1 text-white dark:border-zinc-900 dark:bg-zinc-100 dark:text-zinc-900">
            <Camera className="size-3" />
          </span>
        </button>
        <input
          ref={file}
          type="file"
          accept="image/*"
          hidden
          onChange={async (e) => {
            const f = e.target.files?.[0];
            e.target.value = "";
            if (f) await readAvatar(f).then(setAvatar, report);
          }}
        />
        <div className="text-sm">
          <p className="text-zinc-500">アイコンの画像。正方形に切り抜かれます</p>
          {avatar && (
            <button type="button" className="mt-1 text-red-600 hover:underline dark:text-red-400" onClick={() => setAvatar(undefined)}>
              画像を外す
            </button>
          )}
        </div>
      </div>
      <div className="grid grid-cols-2 gap-3">
        <Field label="名前">
          <Input value={name} onChange={(e) => setName(e.target.value)} placeholder={isBot ? "秘書" : "アシスタント"} />
        </Field>
        <Field label="ID" hint={initial ? "作成後は変更できません" : duplicate ? "この ID はもう使われています" : isBot ? "空なら自動で付けます（英数字と . _ -）" : "英数字と . _ : / -"}>
          <Input value={id} onChange={(e) => setId(e.target.value)} disabled={!!initial} placeholder={isBot && name.trim() ? newId : "assistant"} className="font-mono" />
        </Field>
      </div>
      {isBot && (
        <>
          <Field label="役割の説明（任意）" hint="同じグループのほかの Bot が、何を頼めるかを知るために読みます">
            <Input maxLength={1000} value={description} onChange={(e) => setDescription(e.target.value)} placeholder="予定の整理と、調べものの取りまとめ" />
          </Field>
          <Field
            label="グループ"
            hint={isMain ? "メインの Bot はメイングループから移せません。先に別の Bot をメインにしてください" : undefined}
          >
            <Select value={groupId} onChange={(e) => pickGroup(e.target.value)} disabled={isMain || asMain}>
              {groups.map((g) => (
                <option key={g.id} value={g.id}>
                  {g.name}
                </option>
              ))}
            </Select>
          </Field>
          {initial?.groupId && groupId !== initial.groupId && (
            <p className="rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-800 dark:bg-amber-950 dark:text-amber-300">移動すると、今のグループの Bot とはやりとりできなくなります。</p>
          )}
          <div className="flex flex-wrap gap-x-6 gap-y-2">
            <Checkbox label="同じグループの Bot とやりとりする" checked={messaging} onChange={setMessaging} />
            <Checkbox label="メインの Bot にする" checked={!!main} disabled={isMain || asMain} onChange={setMain} />
          </div>
          {messaging && <p className="text-xs text-zinc-500">やりとりできる相手: {peers.map((b) => b.name).join("、") || "まだいません"}</p>}
        </>
      )}
      <div>
        <Checkbox label="端末に通知する" checked={notify} onChange={setNotify} />
        <p className="mt-1 text-xs text-zinc-500">{isBot ? "" : "すべてのチャットに効きます。"}承認待ちは、オフでも通知します。受け取る端末は、設定の「一般」で選びます</p>
      </div>
      <div className="grid grid-cols-2 gap-3">
        <Field label="モデル">
          <Select value={modelId} onChange={(e) => setModelId(e.target.value)}>
            {models.map((m) => (
              <option key={m.id} value={m.id}>
                {m.id}
              </option>
            ))}
          </Select>
        </Field>
        <Field
          label="思考の深さ"
          hint={model?.reasoning ? "深いほど、答えが出るまで時間がかかります" : "このモデルには思考の設定がありません。プロバイダーの「モデル取得」で更新すると、対応していれば選べるようになります"}
        >
          <Select value={closestLevel(model, thinking)} onChange={(e) => setThinking(e.target.value as AgentProfile["thinkingLevel"])} disabled={!model?.reasoning}>
            {thinkingOptions(model).map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </Select>
        </Field>
      </div>
      <Field label="システムプロンプト">
        <Textarea rows={10} value={prompt} onChange={(e) => setPrompt(e.target.value)} placeholder="あなたは丁寧なアシスタントです。" />
      </Field>
      <div className="grid grid-cols-2 gap-3">
        <Field label="temperature（任意）" hint="空ならモデルの既定値">
          <Input inputMode="decimal" value={temp} onChange={(e) => setTemp(e.target.value)} placeholder="0.7" />
        </Field>
        <Field label="最大出力トークン（任意）" hint="空ならモデルの上限">
          <Input inputMode="numeric" value={maxTok} onChange={(e) => setMaxTok(e.target.value)} />
        </Field>
      </div>
      <div className="grid grid-cols-2 gap-3">
        <Field label="応答の上限（任意）" hint={`1 回の依頼でモデルが応答できる回数。空なら ${DEFAULT_MAX_TURNS} 回`}>
          <Input inputMode="numeric" value={unlimited ? "" : maxTurns} onChange={(e) => setMaxTurns(e.target.value)} placeholder={unlimited ? "制限なし" : String(DEFAULT_MAX_TURNS)} disabled={unlimited} />
        </Field>
        <div className="pt-8">
          <Checkbox label="制限なし" checked={unlimited} onChange={setUnlimited} />
        </div>
      </div>
      {(settings.voice?.enabled || initial?.voice) && (
        <div className="space-y-3 rounded-xl border border-zinc-200 p-4 dark:border-zinc-800">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <p className="text-sm font-medium">音声通話の声</p>
              <p className="text-xs text-zinc-500">オフにすると、設定の「音声」で選んだ既定の声を使います</p>
            </div>
            <Checkbox label="このエージェント専用の声を使う" checked={customVoice} onChange={setCustomVoice} />
          </div>
          {customVoice && (
            <div className="space-y-3 pt-1">
              {ttsProviders.length > 0 && (
                <div className="grid grid-cols-2 gap-3">
                  <Field label="TTS プロバイダー">
                    <Select
                      value={voiceProviderId}
                      onChange={(e) => {
                        const nextPid = e.target.value;
                        setVoiceProviderId(nextPid);
                        const firstModel = nextPid ? modelsForTask(voiceStatus?.availableModels, "tts", nextPid)[0] : undefined;
                        setVoiceModelId(firstModel?.modelId ?? "");
                        setVoiceName(nextPid ? (firstModel?.voices?.[0] ?? "none") : (settings.voice?.tts.voice ?? "none"));
                      }}
                    >
                      <option value="">全体設定を使う</option>
                      {ttsProviders.map((p) => (
                        <option key={p.provider.id} value={p.provider.id}>
                          {p.provider.name} ({p.provider.kind})
                        </option>
                      ))}
                    </Select>
                  </Field>
                  <Field label="TTS モデル（FT 含む）">
                    <Select
                      value={voiceModelId}
                      disabled={!voiceProviderId}
                      onChange={(e) => {
                        const nextMid = e.target.value;
                        setVoiceModelId(nextMid);
                        const found = ttsModels.find((m) => m.modelId === nextMid);
                        if (found?.voices?.length) setVoiceName(found.voices[0]!);
                      }}
                    >
                      <option value="">{voiceProviderId ? "プロバイダー既定" : "全体設定を使う"}</option>
                      {ttsModels.map((m) => (
                        <option key={m.id} value={m.modelId}>
                          {m.name}
                        </option>
                      ))}
                    </Select>
                  </Field>
                </div>
              )}
              <div className="grid grid-cols-2 gap-3">
                <Field label="声（voice）">
                  <Select value={voiceName} onChange={(e) => setVoiceName(e.target.value)}>
                    {ttsMeta.voices.map((v) => (
                      <option key={v} value={v}>
                        {v === "none" ? "none（モデル既定／キャプション指定）" : v}
                      </option>
                    ))}
                  </Select>
                </Field>
                <Field label="話す速さ（任意）" hint="空なら全体設定の値">
                  <Input inputMode="decimal" value={voiceSpeed} onChange={(e) => setVoiceSpeed(e.target.value)} placeholder="1.0" />
                </Field>
              </div>
              {(ttsMeta.supportsVoiceCaption || voiceCaption.trim().length > 0) && (
                <Field label="声質の説明（voice_caption・任意）">
                  <Input value={voiceCaption} onChange={(e) => setVoiceCaption(e.target.value)} placeholder="落ち着いた穏やかな声" />
                </Field>
              )}
              {(ttsMeta.supportsInstructions || voiceInstructions.trim().length > 0) && (
                <Field label="話し方の指示（instructions・任意）">
                  <Input value={voiceInstructions} onChange={(e) => setVoiceInstructions(e.target.value)} placeholder="親しみやすい会話調で" />
                </Field>
              )}
              <div>
                <Button
                  size="sm"
                  icon={<Volume2 className="size-3.5" />}
                  loading={previewingVoice}
                  onClick={async () => {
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
                      const url = URL.createObjectURL(blob);
                      const audio = new Audio(url);
                      audio.onended = () => URL.revokeObjectURL(url);
                      await audio.play();
                    } catch (e) {
                      report(e);
                    } finally {
                      setPreviewingVoice(false);
                    }
                  }}
                >
                  試しに聴く
                </Button>
              </div>
            </div>
          )}
        </div>
      )}
      {toolsBy ? (
        <section className="space-y-1">
          <h3 className="text-[13px] font-medium text-zinc-700 dark:text-zinc-300">道具とスキル</h3>
          <p className="text-sm text-zinc-500">このモデルが使う道具は、Bot ではなくプラグイン「{toolsBy.name}」で決めます。使う道具も権限も、設定の「{toolsBy.name}」で選びます。スキルは使えません。{tools.length > 0 && "この Bot に選んだ道具は残っていて、ほかのモデルに変えるとまた使えます。"}</p>
        </section>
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
