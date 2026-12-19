// 音声通話。通話は画面をまたいで続くので、アプリ全体で 1 つ持つ（Web の ChatPage と同じ）
import { Mic, MicOff, PhoneOff, Volume2, VolumeX } from "lucide-react-native";
import { createContext, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { RecordingNotificationManager } from "react-native-audio-api";
import { Pressable, StyleSheet, Text, View } from "react-native";
import type { ModelOverride } from "@karakuri/client";
import { useApp, useVoiceCall, type VoiceCallController, type VoiceCallTarget } from "@karakuri/client/react";
import { mobileVoiceAudio } from "../platform/voice";
import { showToast } from "../platform/toast";
import { useSession } from "../session";
import { Button, Hint, Modal, mono, Txt } from "../ui/kit";
import { Frost, Pulse, shadow, useLook } from "../chat/look";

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

/** 通話中に、アイコンの下に出す状態と操作（Web の Conversation の見出しと同じ） */
export function CallControls({ call }: { call: CallProps }) {
  const l = useLook();
  const v = call.voice;
  if (!call.here) return null;
  const connecting = v.status === "connecting";
  const toggle = (on: boolean) => [s.ctrl, on && { backgroundColor: l.solid }];
  return (
    <>
      <View style={s.status}>
        <Pulse on={connecting || !v.micMuted}>
          <View style={[s.dot, { backgroundColor: connecting ? "#f59e0b" : v.micMuted ? "#a1a1aa" : "#10b981" }]} />
        </Pulse>
        <Text numberOfLines={1} style={{ flexShrink: 1, fontSize: 12, lineHeight: 16, fontWeight: "500", color: l.callText }}>
          {statusText(v)}
          {v.status === "active" ? <Text style={{ fontFamily: mono, color: l.muted }}> · {timer(v.elapsedSeconds)}</Text> : null}
        </Text>
      </View>
      {/* bg-white/95 shadow-lg backdrop-blur */}
      <View style={[s.pill, { borderColor: l.callBorder, boxShadow: shadow.lg }]}>
        <Frost color={l.callBg} radius={999} />
        <Pressable onPress={v.toggleSpeakerMute} style={toggle(v.speakerMuted)} accessibilityLabel={v.speakerMuted ? "スピーカー消音を解除" : "スピーカーを消音"}>
          {v.speakerMuted ? <VolumeX size={16} color={l.onSolid} /> : <Volume2 size={16} color={l.callIcon} />}
        </Pressable>
        <Pressable onPress={v.toggleMicMute} style={toggle(v.micMuted)} accessibilityLabel={v.micMuted ? "マイク消音を解除" : "マイクを消音"}>
          {v.micMuted ? <MicOff size={16} color={l.onSolid} /> : <Mic size={16} color={l.callIcon} />}
        </Pressable>
        <Pressable onPress={v.stop} style={({ pressed }) => [s.ctrl, { backgroundColor: pressed ? "#dc2626" : "#ef4444" }]} accessibilityLabel="通話を終了">
          <PhoneOff size={16} color="#ffffff" />
        </Pressable>
      </View>
    </>
  );
}

/** 通話中にアイコンを囲む輪。声の大きさで広がる */
export function CallRing({ call, accent }: { call: CallProps; accent: string }) {
  const v = call.voice;
  if (!call.here) return null;
  // bg-(--accent)/25 ring-(--accent)/60。#rrggbb でなければ、そのまま薄くする
  const hex = /^#[0-9a-f]{6}$/i.test(accent);
  const [fill, ring, width] = v.userSpeaking
    ? ["rgba(16,185,129,0.25)", "rgba(16,185,129,0.6)", 2]
    : v.phase === "speaking"
      ? [hex ? `${accent}40` : accent, hex ? `${accent}99` : accent, 2]
      : ["rgba(161,161,170,0.15)", "rgba(161,161,170,0.35)", 1];
  return <View pointerEvents="none" style={[s.ring, { backgroundColor: fill, borderColor: ring, borderWidth: width, transform: [{ scale: 1 + v.level * 0.24 }] }]} />;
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
  status: { flexDirection: "row", alignItems: "center", gap: 6, marginTop: 4 },
  dot: { width: 8, height: 8, borderRadius: 4 },
  // mt-2 rounded-full border px-2.5 py-1.5 gap-2
  pill: { flexDirection: "row", alignItems: "center", gap: 8, marginTop: 8, borderWidth: 1, borderRadius: 999, paddingHorizontal: 10, paddingVertical: 6 },
  ctrl: { width: 36, height: 36, borderRadius: 18, alignItems: "center", justifyContent: "center" },
  // -inset-1.5 rounded-full
  ring: { position: "absolute", top: -6, left: -6, right: -6, bottom: -6, borderRadius: 999 },
});
