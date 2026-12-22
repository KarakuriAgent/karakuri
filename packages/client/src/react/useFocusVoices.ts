import { useCallback, useEffect, useRef, useState } from "react";
import type { FocusVoice, FocusVoicesState } from "../api";
import { concatFloats, encodeMonoWav, FOCUS_VOICE_RECORD_SECONDS, focusVoiceLengthProblem, mixToMono } from "../focusVoice";
import { useApp } from "./AppProvider";
import { useClient } from "./context";
import type { VoiceAudio } from "./useVoiceCall";

/** 登録する前の音声。聴いて確かめてから登録する */
export interface FocusVoiceDraft {
  wav: Uint8Array<ArrayBuffer>;
  seconds: number;
}

/**
 * Focus mode で追う声の一覧・録音・登録。画面は Web とアプリでそれぞれ描く。
 * toFile は、WAV を FormData で送れる形（Web は Blob、アプリはファイル）にする
 */
export function useFocusVoices({ audio, toFile }: { audio: Pick<VoiceAudio, "unavailable" | "requestMic" | "createContext" | "openMic">; toFile(wav: Uint8Array<ArrayBuffer>): Blob }) {
  const { api } = useClient();
  const { toast, report, reloadConfig, reloadVoiceStatus } = useApp();
  const [state, setState] = useState<FocusVoicesState>();
  const [draft, setDraft] = useState<FocusVoiceDraft>();
  /** 録音中なら、録った秒数 */
  const [recording, setRecording] = useState<number>();
  const [busy, setBusy] = useState<"open" | "add" | "restart">();
  const stopRef = useRef<((keep: boolean) => void) | undefined>(undefined);
  const alive = useRef(true);

  const reload = useCallback(async () => {
    try {
      const s = await api.focusVoices();
      if (alive.current) setState(s);
    } catch (e) {
      report(e);
    }
  }, [api, report]);

  useEffect(() => {
    alive.current = true;
    void reload();
    return () => {
      alive.current = false;
      stopRef.current?.(false);
    };
    // 開いたときに 1 度だけ読む
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const accept = (samples: Float32Array, rate: number) => {
    const seconds = samples.length / rate;
    const problem = focusVoiceLengthProblem(seconds);
    if (problem) toast(problem, "error");
    else setDraft({ wav: encodeMonoWav(samples, rate), seconds });
  };

  const startRecording = async () => {
    const why = audio.unavailable?.();
    if (why) return toast(why, "error");
    setBusy("open");
    setDraft(undefined);
    let ctx: Awaited<ReturnType<typeof audio.createContext>> | undefined;
    try {
      await audio.requestMic?.();
      ctx = await audio.createContext();
      const chunks: Float32Array[] = [];
      let length = 0;
      let rate = 0;
      let shown = -1;
      const mic = await audio.openMic(ctx, (floats, r) => {
        rate = r;
        // 渡された領域は使い回されることがあるので写す
        chunks.push(Float32Array.from(floats));
        length += floats.length;
        const sec = Math.floor(length / r);
        if (sec !== shown && stopRef.current) setRecording((shown = sec));
        if (length / r >= FOCUS_VOICE_RECORD_SECONDS) stopRef.current?.(true);
      });
      const opened = ctx;
      const stop = (keep: boolean) => {
        if (stopRef.current !== stop) return;
        stopRef.current = undefined;
        mic.stop();
        opened.close();
        if (!alive.current) return;
        setRecording(undefined);
        if (keep) accept(concatFloats(chunks), rate || 1);
      };
      stopRef.current = stop;
      // マイクの許可を待つ間に画面を離れた
      if (!alive.current) return stop(false);
      setRecording(0);
    } catch (e) {
      ctx?.close();
      report(e);
    } finally {
      setBusy(undefined);
    }
  };

  /** 選んだファイルを読む。decode は端末側で音声をほどく */
  const openFile = async (decode: () => Promise<{ channels: Float32Array[]; sampleRate: number }>) => {
    setBusy("open");
    try {
      const { channels, sampleRate } = await decode().catch(() => {
        throw new Error("この音声ファイルは読み込めませんでした。WAV・MP3・M4A などを選んでください");
      });
      accept(mixToMono(channels), sampleRate);
    } catch (e) {
      report(e);
    } finally {
      setBusy(undefined);
    }
  };

  /** 登録できたら、その声を返す */
  const register = async (name: string): Promise<FocusVoice | undefined> => {
    if (!draft) return undefined;
    setBusy("add");
    try {
      const v = await api.addFocusVoice(name.trim(), toFile(draft.wav));
      setDraft(undefined);
      await reload();
      toast(`「${v.name}」を登録しました`, "success");
      return v;
    } catch (e) {
      report(e);
      return undefined;
    } finally {
      setBusy(undefined);
    }
  };

  const remove = async (v: FocusVoice): Promise<boolean> => {
    try {
      await api.deleteFocusVoice(v.id);
      // 選んでいた声なら、サーバーが設定からも外している
      await Promise.all([reload(), reloadConfig()]);
      toast(`「${v.name}」を削除しました`, "success");
      return true;
    } catch (e) {
      report(e);
      return false;
    }
  };

  const restart = async () => {
    setBusy("restart");
    try {
      setState(await api.restartSpeech());
      toast("speech.cpp を再起動し、声を反映しました", "success");
    } catch (e) {
      report(e);
      await reload();
    } finally {
      void reloadVoiceStatus();
      setBusy(undefined);
    }
  };

  return {
    state,
    draft,
    recording,
    busy,
    startRecording,
    stopRecording: () => stopRef.current?.(true),
    openFile,
    discard: () => setDraft(undefined),
    register,
    remove,
    restart,
  };
}
