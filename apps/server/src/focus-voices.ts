import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import { KarakuriError, notFound, type FocusVoice, type FocusVoicesState, type Stores, type VoiceSessionService } from "@karakuri/core";

/** 画面から登録した声の id の頭。手で --add-voice した声と見分ける */
const ID_PREFIX = "krk-";
const MIN_SECONDS = 0.5;
const MAX_SECONDS = 60;
/** これより小さい音しかなければ、無音とみなす */
const MIN_PEAK = 0.01 * 32768;
const MAX_NAME = 50;

const invalid = (message: string) => new KarakuriError("invalid", message);

/**
 * 16 bit・モノラルの WAV だけを受け付け、長さ（秒）を返す。
 * 読めない WAV や長さの外れた WAV が 1 つでもあると speech.cpp が起動しなくなるので、保存する前に必ず確かめる
 */
export function inspectFocusWav(bytes: Uint8Array): number {
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const tag = (at: number) => String.fromCharCode(...bytes.subarray(at, at + 4));
  if (bytes.byteLength < 44 || tag(0) !== "RIFF" || tag(8) !== "WAVE") throw invalid("WAV ファイルではありません");
  let rate = 0;
  for (let at = 12; at + 8 <= bytes.byteLength; ) {
    const size = v.getUint32(at + 4, true);
    const body = at + 8;
    if (body + size > bytes.byteLength) break;
    if (tag(at) === "fmt " && size >= 16) {
      if (v.getUint16(body, true) !== 1 || v.getUint16(body + 2, true) !== 1 || v.getUint16(body + 14, true) !== 16) {
        throw invalid("16 bit・モノラルの WAV にしてください");
      }
      rate = v.getUint32(body + 4, true);
      if (rate < 8_000 || rate > 96_000) throw invalid("サンプルレートは 8〜96 kHz にしてください");
    } else if (tag(at) === "data") {
      if (!rate) break;
      const samples = size >> 1;
      const seconds = samples / rate;
      if (seconds < MIN_SECONDS || seconds > MAX_SECONDS) throw invalid(`音声は ${MIN_SECONDS}〜${MAX_SECONDS} 秒にしてください（今は ${seconds.toFixed(1)} 秒）`);
      let peak = 0;
      for (let i = 0; i < samples; i++) peak = Math.max(peak, Math.abs(v.getInt16(body + i * 2, true)));
      if (peak < MIN_PEAK) throw invalid("声が入っていません。マイクや音量を確かめてください");
      return seconds;
    }
    at = body + size + (size & 1);
  }
  throw invalid("WAV ファイルが壊れています");
}

/** launchd のジョブとして動く speech.cpp を再起動する */
export function launchdRestart(label: string): () => Promise<void> {
  return async () => {
    await promisify(execFile)("/bin/launchctl", ["kickstart", "-k", `gui/${process.getuid!()}/${label}`], { timeout: 20_000 });
  };
}

/**
 * Focus mode で追う声の登録。WAV はデータの置き場所（既定 ~/.karakuri/focus-voices）に置き、
 * scripts/speech-serve.sh が speech.cpp の起動時に --add-voice で渡す
 */
export class FocusVoiceService {
  private restarting = false;

  constructor(
    private readonly d: {
      dir: string;
      voice: Pick<VoiceSessionService, "status" | "hasActiveSession" | "updateConfig">;
      stores: Pick<Stores, "settings">;
      restart?: () => Promise<void>;
      /** 再起動してから使えるようになるまで待つ時間 */
      restartTimeoutMs?: number;
      pollMs?: number;
    },
  ) {}

  private get manifest() {
    return join(this.d.dir, "voices.json");
  }

  private wav(id: string) {
    return join(this.d.dir, `${id}.wav`);
  }

  private read(): FocusVoice[] {
    if (!existsSync(this.manifest)) return [];
    const list = JSON.parse(readFileSync(this.manifest, "utf8")) as FocusVoice[];
    return list.filter((v) => existsSync(this.wav(v.id)));
  }

  private write(list: FocusVoice[]) {
    const tmp = `${this.manifest}.tmp`;
    writeFileSync(tmp, JSON.stringify(list, null, 2) + "\n", { mode: 0o600 });
    renameSync(tmp, this.manifest);
  }

  private find(id: string): FocusVoice {
    const v = this.read().find((x) => x.id === id);
    if (!v) throw notFound("focus_voice", id);
    return v;
  }

  async state(): Promise<FocusVoicesState> {
    const status = await this.d.voice.status();
    const asr = status.availableModels?.find((m) => m.task === "asr" && m.providerId === status.asrProviderId && m.modelId === status.models?.asr?.id);
    const connected = Boolean(status.asrConnected);
    const loaded = new Set(asr?.voices ?? []);
    const voices = this.read().map((v) => ({ ...v, loaded: loaded.has(v.id) }));
    const ids = new Set(voices.map((v) => v.id));
    const removed = [...loaded].some((n) => n.startsWith(ID_PREFIX) && !ids.has(n));
    return {
      voices,
      otherVoices: [...loaded].filter((n) => !n.startsWith(ID_PREFIX)),
      connected,
      restartRequired: connected && (removed || voices.some((v) => !v.loaded)),
      canRestart: Boolean(this.d.restart),
    };
  }

  async add(rawName: string, bytes: Uint8Array): Promise<FocusVoice> {
    const name = rawName.trim();
    if (!name || name.length > MAX_NAME) throw invalid(`名前は 1〜${MAX_NAME} 文字にしてください`);
    const seconds = inspectFocusWav(bytes);
    const list = this.read();
    if (list.some((v) => v.name === name)) throw new KarakuriError("conflict", `「${name}」はすでに登録されています`);
    const v: FocusVoice = {
      id: ID_PREFIX + randomBytes(6).toString("hex"),
      name,
      durationSeconds: Math.round(seconds * 10) / 10,
      createdAt: new Date().toISOString(),
    };
    mkdirSync(this.d.dir, { recursive: true, mode: 0o700 });
    // 書きかけの WAV を speech.cpp が読まないよう、別名で書いてから置く
    const tmp = `${this.wav(v.id)}.tmp`;
    writeFileSync(tmp, bytes, { mode: 0o600 });
    renameSync(tmp, this.wav(v.id));
    this.write([...list, v]);
    return v;
  }

  audio(id: string): Uint8Array {
    return readFileSync(this.wav(this.find(id).id));
  }

  /** 選ばれている声を消したら、選択も外す */
  async remove(id: string): Promise<void> {
    this.find(id);
    if ((await this.d.stores.settings.get()).voice?.asr.focusVoice === id) await this.d.voice.updateConfig({ asr: { focusVoice: null } });
    rmSync(this.wav(id), { force: true });
    this.write(this.read().filter((v) => v.id !== id));
  }

  /** speech.cpp を再起動し、登録した声が読み込まれるまで待つ */
  async restart(): Promise<FocusVoicesState> {
    if (!this.d.restart) throw invalid("speech.cpp の再起動は設定されていません（KARAKURI_SPEECH_LAUNCHD_LABEL）");
    if (this.d.voice.hasActiveSession()) throw new KarakuriError("conflict", "通話中は再起動できません。通話を終えてからやり直してください");
    if (this.restarting) throw new KarakuriError("conflict", "speech.cpp を再起動しているところです");
    this.restarting = true;
    try {
      try {
        await this.d.restart();
      } catch (e) {
        throw invalid(`speech.cpp を再起動できませんでした: ${e instanceof Error ? e.message : String(e)}`);
      }
      const until = Date.now() + (this.d.restartTimeoutMs ?? 30_000);
      for (;;) {
        const s = await this.state();
        if (s.connected && !s.restartRequired) return s;
        if (Date.now() >= until) {
          throw invalid(
            s.connected
              ? "speech.cpp は起動しましたが、登録した声が読み込まれていません。scripts/speech-serve.sh から起動しているか確かめてください"
              : "speech.cpp が起動しませんでした。speech.cpp のログを確かめてください",
          );
        }
        await new Promise((r) => setTimeout(r, this.d.pollMs ?? 500));
      }
    } finally {
      this.restarting = false;
    }
  }
}
