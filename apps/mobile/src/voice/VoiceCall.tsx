// 音声通話。通話は画面をまたいで続くので、アプリ全体で 1 つ持つ（Web の ChatPage と同じ）
import { Mic, MicOff, Phone, PhoneOff, Volume2, VolumeX } from "lucide-react-native";
import { createContext, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { RecordingNotificationManager } from "react-native-audio-api";
import { Pressable, StyleSheet, Text, View } from "react-native";
import type { ModelOverride } from "@karakuri/client";
import { useApp, useVoiceCall, type VoiceCallController, type VoiceCallTarget } from "@karakuri/client/react";
import { mobileVoiceAudio } from "../platform/voice";
import { showToast } from "../platform/toast";
import { useSession } from "../session";
import { Button, Hint, Modal, Txt } from "../ui/kit";
import { useTheme } from "../ui/theme";

const Ctx = createContext<VoiceCallController | null>(null);

export function VoiceProvider({ children }: { children: ReactNode }) {
  const { session } = useSession();
  const { report } = useApp();
  const audio = useMemo(() => mobileVoiceAudio(session?.server ?? "", (): Record<string, string> => (session ? { authorization: `Bearer ${session.token}` } : {})), [session]);
  const voice = useVoiceCall({ audio, onError: report, onToast: (m) => showToast(m, "info") });
  // 通話中の通知のボタン（終了・消音）
  const latest = useRef(voice);
  latest.current = voice;
  useEffect(() => {
    const subs = [
      RecordingNotificationManager.addEventListener("recordingNotificationStop", () => latest.current.stop()),
      RecordingNotificationManager.addEventListener("recordingNotificationPause", () => !latest.current.micMuted && latest.current.toggleMicMute()),
      RecordingNotificationManager.addEventListener("recordingNotificationResume", () => latest.current.micMuted && latest.current.toggleMicMute()),
    ];
    return () => subs.forEach((x) => x.remove());
  }, []);
  return (
    <Ctx.Provider value={voice}>
      {children}
      <VoiceApproval voice={voice} />
    </Ctx.Provider>
  );
}

export function useVoice(): VoiceCallController {
  const v = useContext(Ctx);
  if (!v) throw new Error("VoiceProvider の外です");
  return v;
}

/** 会話の画面に渡す、通話の状態と操作 */
export interface CallProps {
  available: boolean;
  /** この会話で通話しているか */
  here: boolean;
  voice: VoiceCallController;
  start(): void;
  /** 聞き取り中の言葉（もう送られたものは消す） */
  transcript: string;
}

/** 画面ごとの通話の状態。override は送るときの一時的なモデル */
export function useCall(target: VoiceCallTarget | undefined, opts: { available: boolean; start?: () => Promise<VoiceCallTarget | undefined>; override?: ModelOverride; sent?: string[] }): CallProps {
  const voice = useVoice();
  const { voiceStatus } = useApp();
  const here = target ? voice.isForTarget(target) && voice.status !== "idle" : false;
  const live = voice.liveTranscript.trim();
  return {
    available: opts.available && Boolean(voiceStatus?.enabled && voiceStatus.connected),
    here,
    voice,
    transcript: here && live && !(opts.sent ?? []).includes(live) ? voice.liveTranscript : "",
    start: () =>
      void (async () => {
        const to = target ?? (await opts.start?.());
        if (to) await voice.start(to, opts.override);
      })(),
  };
}

function statusText(v: VoiceCallController): string {
  if (v.status === "connecting") return "接続中…";
  if (v.phase === "speaking") return v.speakerMuted ? "話し中（スピーカー消音）" : "話し中";
  if (v.phase === "thinking") return "考えています…";
  if (v.phase === "tool") return v.phaseLabel ? `道具を実行中: ${v.phaseLabel}` : "道具を実行中…";
  if (v.phase === "waiting_approval") return "承認待ち（承認か拒否で答えてください）";
  if (v.micMuted) return "マイク消音中";
  if (v.userSpeaking) return "聞き取り中…";
  return "聴いています";
}

const timer = (s: number) => `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;

/** 見出しの右に出す、通話を始めるボタン */
export function CallButton({ call }: { call: CallProps }) {
  const t = useTheme();
  if (!call.available || call.here) return null;
  return (
    <Pressable onPress={call.start} style={s.round} accessibilityLabel="音声通話を開始">
      <Phone size={19} color={t.text} />
    </Pressable>
  );
}

/** 通話中に見出しの下に出す、状態と操作 */
export function CallBar({ call }: { call: CallProps }) {
  const t = useTheme();
  const v = call.voice;
  if (!call.here) return null;
  const connecting = v.status === "connecting";
  const dot = connecting ? t.warn : v.micMuted ? t.muted : t.success;
  const ring = v.userSpeaking ? t.success : v.phase === "speaking" ? t.unread : t.border;
  const toggle = (on: boolean) => [s.ctrl, on ? { backgroundColor: t.primary } : { backgroundColor: t.surface }];
  return (
    <View style={[s.bar, { borderColor: t.border }]}>
      <View style={s.row}>
        <View style={[s.level, { borderColor: ring, transform: [{ scale: 1 + v.level * 0.5 }] }]}>
          <View style={[s.dot, { backgroundColor: dot }]} />
        </View>
        <Text style={{ flex: 1, fontSize: 13, fontWeight: "500", color: t.label }} numberOfLines={1}>
          {statusText(v)}
          {v.status === "active" ? <Text style={{ color: t.muted }}> · {timer(v.elapsedSeconds)}</Text> : null}
        </Text>
        <Pressable onPress={v.toggleSpeakerMute} style={toggle(v.speakerMuted)} accessibilityLabel={v.speakerMuted ? "スピーカー消音を解除" : "スピーカーを消音"}>
          {v.speakerMuted ? <VolumeX size={17} color={t.onPrimary} /> : <Volume2 size={17} color={t.text} />}
        </Pressable>
        <Pressable onPress={v.toggleMicMute} style={toggle(v.micMuted)} accessibilityLabel={v.micMuted ? "マイク消音を解除" : "マイクを消音"}>
          {v.micMuted ? <MicOff size={17} color={t.onPrimary} /> : <Mic size={17} color={t.text} />}
        </Pressable>
        <Pressable onPress={v.stop} style={[s.ctrl, { backgroundColor: "#ef4444" }]} accessibilityLabel="通話を終了">
          <PhoneOff size={17} color="#ffffff" />
        </Pressable>
      </View>
      {call.transcript ? (
        <Text style={{ fontSize: 13, color: t.muted, fontStyle: "italic" }} numberOfLines={3}>
          {call.transcript}
        </Text>
      ) : null}
    </View>
  );
}

/** 通話の中で聞いている承認。声でも答えられる */
function VoiceApproval({ voice }: { voice: VoiceCallController }) {
  const a = voice.approval;
  const [hidden, setHidden] = useState<string>();
  return (
    <Modal
      open={!!a && hidden !== a.id}
      onClose={() => setHidden(a?.id)}
      title="承認待ち"
      footer={
        a && (
          <>
            <Button onPress={() => voice.decideApproval(a.id, "deny")}>拒否</Button>
            <Button variant="primary" onPress={() => voice.decideApproval(a.id, "approve")}>
              承認
            </Button>
          </>
        )
      }
    >
      {a && (
        <View style={{ gap: 8 }}>
          <Hint>{a.agentName}</Hint>
          <Txt style={{ fontWeight: "600" }}>{a.label ?? a.tool}</Txt>
          {a.detail ? <Txt>{a.detail}</Txt> : null}
          <Hint small>「承認」「はい」か「拒否」「いいえ」と声でも答えられます。</Hint>
        </View>
      )}
    </Modal>
  );
}

const s = StyleSheet.create({
  round: { width: 36, height: 36, alignItems: "center", justifyContent: "center" },
  bar: { paddingHorizontal: 14, paddingVertical: 8, gap: 6, borderBottomWidth: StyleSheet.hairlineWidth },
  row: { flexDirection: "row", alignItems: "center", gap: 10 },
  level: { width: 22, height: 22, borderRadius: 11, borderWidth: 2, alignItems: "center", justifyContent: "center" },
  dot: { width: 8, height: 8, borderRadius: 4 },
  ctrl: { width: 36, height: 36, borderRadius: 18, alignItems: "center", justifyContent: "center" },
});
