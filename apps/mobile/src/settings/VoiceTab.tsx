// Web の settings/VoiceTab.tsx を移したもの
import { useEffect, useState, type ReactNode } from "react";
import { Text, View } from "react-native";
import { CheckCircle2, RefreshCw, Volume2, XCircle } from "lucide-react-native";
import type { VoiceSettings, VoiceStatus } from "@karakuri/client";
import { useApp, useClient } from "@karakuri/client/react";
import { Badge, Button, Card, Checkbox, Field, H2, Hint, Input, mono, numOrUndef, Select, Textarea, Txt } from "../ui/kit";
import { useTheme } from "../ui/theme";
import { playAudio, stopAudio } from "../platform/audio";

const DEFAULT_BASE_URL = "http://127.0.0.1:8080";
const PREVIEW_DEFAULT_TEXT = "こんにちは、音声通話の準備ができました。";

/** 状態の表の 1 行（Web の dt / dd） */
function Row({ label, children }: { label: string; children: ReactNode }) {
  const t = useTheme();
  return (
    <View style={{ flexDirection: "row", alignItems: "flex-start" }}>
      <Text style={{ width: 120, fontSize: 12, lineHeight: 16, color: t.subtle }}>{label}</Text>
      <View style={{ flex: 1, flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 6 }}>{children}</View>
    </View>
  );
}

export function VoiceTab() {
  const { api } = useClient();
  const { settings, voiceStatus, bots, reloadConfig, reloadVoiceStatus, toast, report } = useApp();
  const t = useTheme();
  const saved = settings.voice;

  const [enabled, setEnabled] = useState(saved?.enabled ?? false);
  const [baseUrl, setBaseUrl] = useState(saved?.baseUrl ?? voiceStatus?.baseUrl ?? DEFAULT_BASE_URL);
  const [voice, setVoice] = useState(saved?.tts.voice ?? voiceStatus?.voices[0] ?? "none");
  const [voiceCaption, setVoiceCaption] = useState(saved?.tts.voiceCaption ?? "");
  const [instructions, setInstructions] = useState(saved?.tts.instructions ?? "");
  const [speed, setSpeed] = useState(String(saved?.tts.speed ?? 1));
  const [silenceMs, setSilenceMs] = useState(String(saved?.asr.silenceDurationMs ?? 500));
  const [threshold, setThreshold] = useState(String(saved?.asr.threshold ?? 0.5));
  const [transcriptMode, setTranscriptMode] = useState<"verbatim" | "intended">(saved?.asr.transcriptMode ?? "verbatim");
  const [focusVoice, setFocusVoice] = useState(saved?.asr.focusVoice ?? "");
  const [autoBotKeywords, setAutoBotKeywords] = useState(saved?.asr.autoBotKeywords ?? true);
  const [customKeywords, setCustomKeywords] = useState((saved?.asr.customKeywords ?? []).join("\n"));

  const [probed, setProbed] = useState<VoiceStatus | undefined>(voiceStatus);
  const [testing, setTesting] = useState(false);
  const [saving, setSaving] = useState(false);
  const [previewText, setPreviewText] = useState(PREVIEW_DEFAULT_TEXT);
  const [previewing, setPreviewing] = useState(false);

  useEffect(() => {
    if (voiceStatus && !probed) setProbed(voiceStatus);
  }, [voiceStatus, probed]);

  // 画面を離れたら止める
  useEffect(() => stopAudio, []);

  const runProbe = async () => {
    setTesting(true);
    try {
      const res = await api.testVoice(baseUrl.trim() || DEFAULT_BASE_URL);
      setProbed(res);
      if (res.connected) {
        if (res.voices.length > 0 && !res.voices.includes(voice)) {
          setVoice(res.voices[0]!);
        }
        toast("speech.cpp に接続できました", "success");
      } else {
        toast(res.error ?? "speech.cpp に接続できませんでした", "error");
      }
    } catch (e) {
      report(e);
    } finally {
      setTesting(false);
    }
  };

  const status = probed ?? voiceStatus;
  const caps = status?.capabilities;

  const playPreview = async () => {
    setPreviewing(true);
    try {
      stopAudio();
      const blob = await api.previewVoiceTts({
        text: previewText.trim() || PREVIEW_DEFAULT_TEXT,
        baseUrl: baseUrl.trim() || DEFAULT_BASE_URL,
        tts: {
          voice: voice.trim() || "none",
          ...(voiceCaption.trim() ? { voiceCaption: voiceCaption.trim() } : {}),
          ...(instructions.trim() ? { instructions: instructions.trim() } : {}),
          ...(numOrUndef(speed) !== undefined ? { speed: numOrUndef(speed) } : {}),
        },
      });
      await playAudio(blob);
    } catch (e) {
      report(e);
    } finally {
      setPreviewing(false);
    }
  };

  const save = async () => {
    setSaving(true);
    try {
      const keywords = customKeywords
        .split("\n")
        .map((s) => s.trim())
        .filter(Boolean);
      const payload: VoiceSettings = {
        enabled,
        kind: "speech.cpp",
        baseUrl: baseUrl.trim() || DEFAULT_BASE_URL,
        asr: {
          silenceDurationMs: numOrUndef(silenceMs) ?? 500,
          threshold: numOrUndef(threshold) ?? 0.5,
          ...(caps?.transcriptMode || saved?.asr.transcriptMode ? { transcriptMode } : {}),
          ...(focusVoice.trim() ? { focusVoice: focusVoice.trim() } : {}),
          autoBotKeywords,
          ...(keywords.length > 0 ? { customKeywords: keywords } : {}),
        },
        tts: {
          voice: voice.trim() || "none",
          ...(voiceCaption.trim() ? { voiceCaption: voiceCaption.trim() } : {}),
          ...(instructions.trim() ? { instructions: instructions.trim() } : {}),
          speed: numOrUndef(speed) ?? 1,
        },
      };
      await api.updateSettings({ voice: payload });
      await Promise.all([reloadConfig(), reloadVoiceStatus()]);
      toast("音声設定を保存しました", "success");
    } catch (e) {
      report(e);
    } finally {
      setSaving(false);
    }
  };

  const voiceChoices = [...new Set([...(status?.voices ?? []), ...(voice ? [voice] : []), "none"])];
  const botNames = bots.map((b) => b.name).filter(Boolean);
  const monoText = { fontFamily: mono, fontSize: 12, lineHeight: 16, color: t.text };

  return (
    <View style={{ gap: 24 }}>
      <Card>
        <View style={{ gap: 12 }}>
          <View style={{ gap: 2 }}>
            <H2>リアルタイム音声通話（speech.cpp）</H2>
            <Hint small>有効にすると、会話画面の右上に通話ボタンが表示され、割り込み対応のハンズフリー音声対話が使えます</Hint>
          </View>
          <Checkbox label="音声対話を有効にする" checked={enabled} onChange={setEnabled} />
        </View>

        <View style={{ gap: 8 }}>
          <Field label="speech.cpp サーバー URL">
            <Input
              value={baseUrl}
              onChangeText={setBaseUrl}
              placeholder={DEFAULT_BASE_URL}
              autoCapitalize="none"
              autoCorrect={false}
              keyboardType="url"
              style={{ fontFamily: mono }}
            />
          </Field>
          <Button icon={RefreshCw} loading={testing} onPress={() => void runProbe()}>
            接続テスト
          </Button>
        </View>

        {status && (
          <View style={{ borderWidth: 1, borderColor: t.cardBorder, backgroundColor: t.side, borderRadius: 12, padding: 14, gap: 10 }}>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
              {status.connected ? (
                <>
                  <CheckCircle2 size={16} color={t.success} />
                  <Txt style={{ fontWeight: "500" }}>接続済み</Txt>
                </>
              ) : (
                <>
                  <XCircle size={16} color={t.danger} />
                  <Txt style={{ flex: 1, fontWeight: "500" }}>未接続{status.error ? `（${status.error}）` : ""}</Txt>
                </>
              )}
            </View>
            {status.connected && (
              <View style={{ gap: 6 }}>
                <Row label="音声合成（TTS）">
                  {status.models?.tts ? (
                    <>
                      <Text style={monoText}>{status.models.tts.name}</Text>
                      {status.models.tts.sampleRate && <Badge>{status.models.tts.sampleRate / 1000} kHz</Badge>}
                    </>
                  ) : (
                    <Badge tone="amber">未読み込み</Badge>
                  )}
                </Row>
                <Row label="音声認識（ASR）">{status.models?.asr ? <Text style={monoText}>{status.models.asr.name}</Text> : <Badge tone="amber">未読み込み</Badge>}</Row>
                <Row label="発話検出（VAD）">
                  {status.models?.vad ? (
                    <>
                      <Text style={monoText}>{status.models.vad.name}</Text>
                      <Badge tone="green">自動ターン検出・バージイン対応</Badge>
                    </>
                  ) : (
                    <Badge tone="amber">未読み込み（silero-vad 推奨）</Badge>
                  )}
                </Row>
              </View>
            )}
          </View>
        )}
      </Card>

      <Card>
        <View style={{ gap: 2 }}>
          <H2>既定の声（音声合成）</H2>
          <Hint small>Bot ごとに個別の声を設定することもできます（Bot の編集画面）</Hint>
        </View>

        {/* grid gap-3（スマホの幅では 1 列） */}
        <View style={{ gap: 12 }}>
        <Field label="声（voice）" hint="--add-voice で登録した声、またはモデルの話者名">
          <Select
            title="声（voice）"
            value={voice}
            options={voiceChoices.map((v) => ({ value: v, label: v === "none" ? "none（モデル既定／キャプション指定）" : v }))}
            onChange={setVoice}
          />
        </Field>
        {(caps?.speed !== false || speed !== "1") && (
          <Field label="話す速さ（speed）" hint="1.0 が標準（0.5〜2.0）">
            <Input keyboardType="decimal-pad" value={speed} onChangeText={setSpeed} placeholder="1.0" />
          </Field>
        )}
        </View>

        {(caps?.voiceCaption || voiceCaption.trim().length > 0) && (
          <Field label="声質の説明（voice_caption・任意）" hint="Irodori-TTS v5 などで声の雰囲気を文章で指定できます（空ならモデルの既定）">
            <Input value={voiceCaption} onChangeText={setVoiceCaption} placeholder="落ち着いた聞き取りやすい女性の声" />
          </Field>
        )}

        {(caps?.instructions || instructions.trim().length > 0) && (
          <Field label="話し方の指示（instructions・任意）" hint="抑揚やトーンの指示">
            <Input value={instructions} onChangeText={setInstructions} placeholder="自然で親しみやすい会話調で" />
          </Field>
        )}

        <View style={{ gap: 8, paddingTop: 4 }}>
          <Field label="試聴テキスト">
            <Input value={previewText} onChangeText={setPreviewText} />
          </Field>
          <Button style={{ alignSelf: "flex-start" }} icon={Volume2} loading={previewing} onPress={() => void playPreview()}>
            試しに聴く
          </Button>
        </View>
      </Card>

      <Card>
        <View style={{ gap: 2 }}>
          <H2>聞き取りと割り込み（音声認識・VAD）</H2>
          <Hint small>通話中は AI が話している間もマイクが有効なままで、話し始めると即座に読み上げを止めて聞き取ります</Hint>
        </View>

        <View style={{ gap: 12 }}>
        <Field label="発話終了とみなす無音時間（ms）" hint="短いほどテンポが速くなり、長いほど考える間を待ちます（既定 500）">
          <Input keyboardType="number-pad" value={silenceMs} onChangeText={setSilenceMs} placeholder="500" />
        </Field>
        <Field label="発話検出のしきい値（0.1〜0.9）" hint="周囲の雑音で誤反応する場合は 0.6〜0.7 に上げます（既定 0.5）">
          <Input keyboardType="decimal-pad" value={threshold} onChangeText={setThreshold} placeholder="0.5" />
        </Field>
        </View>

        {(caps?.transcriptMode || saved?.asr.transcriptMode) && (
          <Field label="書き起こしモード（Haas v1.5）" hint="「言い直し・フィラー整形」を選ぶと、「えーと」や言い淀みを整えた文を会話に送ります">
            <Select<"verbatim" | "intended">
              title="書き起こしモード"
              value={transcriptMode}
              options={[
                { value: "verbatim", label: "そのまま書き起こす（verbatim・最速）" },
                { value: "intended", label: "フィラー・言い直しを整える（intended）" },
              ]}
              onChange={setTranscriptMode}
            />
          </Field>
        )}

        {(caps?.focusVoice || focusVoice.trim().length > 0) && (
          <Field label="注目する声紋（Focus mode・任意）" hint="speech.cpp に --add-voice で自分の声を登録している場合、周囲の他人の声を無視して自分の声だけを追いかけます">
            <Input value={focusVoice} onChangeText={setFocusVoice} placeholder="未指定" autoCapitalize="none" autoCorrect={false} />
          </Field>
        )}

        {(caps?.keywords !== false || customKeywords.trim().length > 0) && (
          <View style={{ gap: 12 }}>
            <View>
              <Checkbox label="登録済みの Bot 名を自動でカスタム語彙に含める" checked={autoBotKeywords} onChange={setAutoBotKeywords} />
              {autoBotKeywords && botNames.length > 0 && <Hint small style={{ marginTop: 4 }}>対象: {botNames.join("、")}</Hint>}
            </View>
            <Field label="追加のカスタム語彙（1 行に 1 語・任意）" hint="固有名詞や専門用語の認識精度を上げます。Haas では「Karakuri=カラクリ」のように読みも添えられます">
              <Textarea
                rows={4}
                value={customKeywords}
                onChangeText={setCustomKeywords}
                placeholder={"Karakuri=カラクリ\noMLX=オーエムエルエックス"}
                autoCapitalize="none"
                autoCorrect={false}
              />
            </Field>
          </View>
        )}
      </Card>

      <View style={{ alignItems: "flex-end" }}>
        <Button variant="primary" loading={saving} onPress={() => void save()}>
          保存
        </Button>
      </View>
    </View>
  );
}
