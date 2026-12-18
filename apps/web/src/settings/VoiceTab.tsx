import { useEffect, useRef, useState } from "react";
import { CheckCircle2, RefreshCw, Volume2, XCircle } from "lucide-react";
import { api, type VoiceSettings, type VoiceStatus } from "../lib/api";
import { useApp } from "../lib/store";
import { Badge, Button, Card, Checkbox, Field, Input, numOrUndef, Select, Textarea } from "../components/ui";

const DEFAULT_BASE_URL = "http://127.0.0.1:8080";
const PREVIEW_DEFAULT_TEXT = "こんにちは、音声通話の準備ができました。";

export function VoiceTab() {
  const { settings, voiceStatus, bots, reloadConfig, reloadVoiceStatus, toast, report } = useApp();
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
  const audioRef = useRef<HTMLAudioElement | null>(null);

  useEffect(() => {
    if (voiceStatus && !probed) setProbed(voiceStatus);
  }, [voiceStatus, probed]);

  useEffect(() => {
    return () => {
      audioRef.current?.pause();
    };
  }, []);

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

  const playPreview = async () => {
    setPreviewing(true);
    try {
      audioRef.current?.pause();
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
      const url = URL.createObjectURL(blob);
      const audio = new Audio(url);
      audioRef.current = audio;
      audio.onended = () => URL.revokeObjectURL(url);
      audio.onerror = () => URL.revokeObjectURL(url);
      await audio.play();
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

  const status = probed ?? voiceStatus;
  const caps = status?.capabilities;
  const voiceChoices = [...new Set([...(status?.voices ?? []), ...(voice ? [voice] : []), "none"])];
  const botNames = bots.map((b) => b.name).filter(Boolean);

  return (
    <div className="space-y-6">
      <Card className="space-y-4 p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="font-medium">リアルタイム音声通話（speech.cpp）</h2>
            <p className="mt-0.5 text-xs text-zinc-500">
              有効にすると、会話画面の右上に通話ボタンが表示され、割り込み対応のハンズフリー音声対話が使えます
            </p>
          </div>
          <Checkbox label="音声対話を有効にする" checked={enabled} onChange={setEnabled} />
        </div>

        <div className="flex flex-col gap-2 sm:flex-row sm:items-end">
          <Field label="speech.cpp サーバー URL" className="flex-1">
            <Input
              value={baseUrl}
              onChange={(e) => setBaseUrl(e.target.value)}
              placeholder={DEFAULT_BASE_URL}
              className="font-mono"
            />
          </Field>
          <Button icon={<RefreshCw className="size-4" />} loading={testing} onClick={() => void runProbe()}>
            接続テスト
          </Button>
        </div>

        {status && (
          <div className="rounded-xl border border-zinc-200 bg-zinc-50/70 p-3.5 text-sm dark:border-zinc-800 dark:bg-zinc-900/60">
            <div className="flex items-center gap-2 font-medium">
              {status.connected ? (
                <>
                  <CheckCircle2 className="size-4 text-emerald-600 dark:text-emerald-400" />
                  <span>接続済み</span>
                </>
              ) : (
                <>
                  <XCircle className="size-4 text-red-600 dark:text-red-400" />
                  <span>未接続{status.error ? `（${status.error}）` : ""}</span>
                </>
              )}
            </div>
            {status.connected && (
              <dl className="mt-2.5 grid grid-cols-[7.5rem_1fr] gap-y-1.5 text-xs">
                <dt className="text-zinc-500">音声合成（TTS）</dt>
                <dd className="flex flex-wrap items-center gap-1.5">
                  {status.models?.tts ? (
                    <>
                      <span className="font-mono">{status.models.tts.name}</span>
                      {status.models.tts.sampleRate && <Badge>{status.models.tts.sampleRate / 1000} kHz</Badge>}
                    </>
                  ) : (
                    <Badge tone="amber">未読み込み</Badge>
                  )}
                </dd>
                <dt className="text-zinc-500">音声認識（ASR）</dt>
                <dd className="flex flex-wrap items-center gap-1.5">
                  {status.models?.asr ? (
                    <span className="font-mono">{status.models.asr.name}</span>
                  ) : (
                    <Badge tone="amber">未読み込み</Badge>
                  )}
                </dd>
                <dt className="text-zinc-500">発話検出（VAD）</dt>
                <dd className="flex flex-wrap items-center gap-1.5">
                  {status.models?.vad ? (
                    <>
                      <span className="font-mono">{status.models.vad.name}</span>
                      <Badge tone="green">自動ターン検出・バージイン対応</Badge>
                    </>
                  ) : (
                    <Badge tone="amber">未読み込み（silero-vad 推奨）</Badge>
                  )}
                </dd>
              </dl>
            )}
          </div>
        )}
      </Card>

      <Card className="space-y-4 p-5">
        <div>
          <h2 className="font-medium">既定の声（音声合成）</h2>
          <p className="mt-0.5 text-xs text-zinc-500">Bot ごとに個別の声を設定することもできます（Bot の編集画面）</p>
        </div>

        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="声（voice）" hint="--add-voice で登録した声、またはモデルの話者名">
            <Select value={voice} onChange={(e) => setVoice(e.target.value)}>
              {voiceChoices.map((v) => (
                <option key={v} value={v}>
                  {v === "none" ? "none（モデル既定／キャプション指定）" : v}
                </option>
              ))}
            </Select>
          </Field>
          {(caps?.speed !== false || speed !== "1") && (
            <Field label="話す速さ（speed）" hint="1.0 が標準（0.5〜2.0）">
              <Input inputMode="decimal" value={speed} onChange={(e) => setSpeed(e.target.value)} placeholder="1.0" />
            </Field>
          )}
        </div>

        {(caps?.voiceCaption || voiceCaption.trim().length > 0) && (
          <Field
            label="声質の説明（voice_caption・任意）"
            hint="Irodori-TTS v5 などで声の雰囲気を文章で指定できます（空ならモデルの既定）"
          >
            <Input
              value={voiceCaption}
              onChange={(e) => setVoiceCaption(e.target.value)}
              placeholder="落ち着いた聞き取りやすい女性の声"
            />
          </Field>
        )}

        {(caps?.instructions || instructions.trim().length > 0) && (
          <Field label="話し方の指示（instructions・任意）" hint="抑揚やトーンの指示">
            <Input
              value={instructions}
              onChange={(e) => setInstructions(e.target.value)}
              placeholder="自然で親しみやすい会話調で"
            />
          </Field>
        )}

        <div className="flex flex-col gap-2 pt-1 sm:flex-row sm:items-end">
          <Field label="試聴テキスト" className="flex-1">
            <Input value={previewText} onChange={(e) => setPreviewText(e.target.value)} />
          </Field>
          <Button icon={<Volume2 className="size-4" />} loading={previewing} onClick={() => void playPreview()}>
            試しに聴く
          </Button>
        </div>
      </Card>

      <Card className="space-y-4 p-5">
        <div>
          <h2 className="font-medium">聞き取りと割り込み（音声認識・VAD）</h2>
          <p className="mt-0.5 text-xs text-zinc-500">
            通話中は AI が話している間もマイクが有効なままで、話し始めると即座に読み上げを止めて聞き取ります
          </p>
        </div>

        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="発話終了とみなす無音時間（ms）" hint="短いほどテンポが速くなり、長いほど考える間を待ちます（既定 500）">
            <Input inputMode="numeric" value={silenceMs} onChange={(e) => setSilenceMs(e.target.value)} placeholder="500" />
          </Field>
          <Field label="発話検出のしきい値（0.1〜0.9）" hint="周囲の雑音で誤反応する場合は 0.6〜0.7 に上げます（既定 0.5）">
            <Input inputMode="decimal" value={threshold} onChange={(e) => setThreshold(e.target.value)} placeholder="0.5" />
          </Field>
        </div>

        {(caps?.transcriptMode || saved?.asr.transcriptMode) && (
          <Field
            label="書き起こしモード（Haas v1.5）"
            hint="「言い直し・フィラー整形」を選ぶと、「えーと」や言い淀みを整えた文を会話に送ります"
          >
            <Select
              value={transcriptMode}
              onChange={(e) => setTranscriptMode(e.target.value as "verbatim" | "intended")}
              className="max-w-md"
            >
              <option value="verbatim">そのまま書き起こす（verbatim・最速）</option>
              <option value="intended">フィラー・言い直しを整える（intended）</option>
            </Select>
          </Field>
        )}

        {(caps?.focusVoice || focusVoice.trim().length > 0) && (
          <Field
            label="注目する声紋（Focus mode・任意）"
            hint="speech.cpp に --add-voice で自分の声を登録している場合、周囲の他人の声を無視して自分の声だけを追いかけます"
          >
            <Input value={focusVoice} onChange={(e) => setFocusVoice(e.target.value)} placeholder="未指定" className="max-w-sm" />
          </Field>
        )}

        {(caps?.keywords !== false || customKeywords.trim().length > 0) && (
          <div className="space-y-3">
            <div>
              <Checkbox
                label="登録済みの Bot 名を自動でカスタム語彙に含める"
                checked={autoBotKeywords}
                onChange={setAutoBotKeywords}
              />
              {autoBotKeywords && botNames.length > 0 && (
                <p className="mt-1 text-xs text-zinc-500">対象: {botNames.join("、")}</p>
              )}
            </div>
            <Field
              label="追加のカスタム語彙（1 行に 1 語・任意）"
              hint="固有名詞や専門用語の認識精度を上げます。Haas では「Karakuri=カラクリ」のように読みも添えられます"
            >
              <Textarea
                rows={4}
                value={customKeywords}
                onChange={(e) => setCustomKeywords(e.target.value)}
                placeholder={"Karakuri=カラクリ\noMLX=オーエムエルエックス"}
              />
            </Field>
          </div>
        )}
      </Card>

      <div className="flex justify-end">
        <Button variant="primary" loading={saving} onClick={() => void save()}>
          保存
        </Button>
      </div>
    </div>
  );
}
