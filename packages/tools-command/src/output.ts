// 出力の処理：秘密の値の置き換えと、長い出力の間引き（純粋な処理のみ）

/** これより短い値は、無関係な文字まで消えるので置き換えない */
export const MIN_SECRET_CHARS = 8;

export interface Secret {
  name: string;
  value: string;
}

const label = (s: Secret) => `[秘密: ${s.name}]`;

/** 区切れて届いた値も見つけるため、値の途中かもしれない末尾は次が来るまで渡さない */
export class SecretMasker {
  private readonly secrets: Secret[];
  private buf = "";

  constructor(secrets: Secret[]) {
    // 前後の空白や改行は、使うときに落とされることが多い。長いものから先に当てはめる
    this.secrets = secrets
      .map((s) => ({ name: s.name, value: s.value.trim() }))
      .filter((s) => s.value.length >= MIN_SECRET_CHARS)
      .sort((a, b) => b.value.length - a.value.length);
  }

  push(chunk: string): string {
    if (!this.secrets.length) return chunk;
    this.buf += chunk;
    return this.drain(false);
  }

  flush(): string {
    return this.drain(true);
  }

  private drain(end: boolean): string {
    let out = "";
    for (;;) {
      const hold = end ? this.buf.length : this.partialAt();
      let at = -1;
      let hit: Secret | undefined;
      for (const s of this.secrets) {
        const i = this.buf.indexOf(s.value);
        if (i >= 0 && (at < 0 || i < at)) [at, hit] = [i, s];
      }
      // 途中かもしれないものが先に始まっていれば、続きを待つ
      const found = hit && at < hold;
      out += this.buf.slice(0, found ? at : hold) + (found ? label(hit!) : "");
      this.buf = this.buf.slice(found ? at + hit!.value.length : hold);
      if (!found) return out;
    }
  }

  /** 末尾が、いずれかの値の途中になっている最初の位置 */
  private partialAt(): number {
    let first = this.buf.length;
    for (const { value } of this.secrets) {
      for (let i = Math.max(0, this.buf.length - value.length + 1); i < first; i++) {
        if (this.buf[i] === value[0] && value.startsWith(this.buf.slice(i))) first = i;
      }
    }
    return first;
  }
}

const HEAD_CHARS = 200_000;
/** 先頭と合わせて、保存できる全文の上限（100 万字）に収める */
const TAIL_CHARS = 790_000;

/** 先頭と末尾だけを残す */
export class OutputCapture {
  private head = "";
  private tail = "";
  total = 0;

  push(text: string): void {
    this.total += text.length;
    const room = HEAD_CHARS - this.head.length;
    if (room > 0) {
      this.head += text.slice(0, room);
      text = text.slice(room);
    }
    this.tail += text;
    if (this.tail.length > TAIL_CHARS * 1.5) this.tail = this.tail.slice(-TAIL_CHARS);
  }

  /** 画面に流す途中経過用 */
  last(chars: number): string {
    return (this.tail.length >= chars ? this.tail : this.head + this.tail).slice(-chars);
  }

  /** from 文字目からの、ひと続きの部分と、その始まりの位置。もう残していない部分は飛ばす */
  since(from: number): { text: string; at: number } {
    const tailAt = this.total - this.tail.length;
    if (from < this.head.length) return { text: this.head.slice(from) + (tailAt === this.head.length ? this.tail : ""), at: from };
    const at = Math.max(from, tailAt);
    return { text: this.tail.slice(at - tailAt), at };
  }

  text(): string {
    const tail = this.tail.slice(-TAIL_CHARS);
    const cut = this.total - this.head.length - tail.length;
    return cut > 0 ? `${this.head}\n[… 長すぎるため、途中の ${cut.toLocaleString("en-US")} 文字は残していません …]\n${tail}` : this.head + tail;
  }
}
