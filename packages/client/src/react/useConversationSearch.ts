import { useEffect, useRef, useState } from "react";
import type { ConversationHit } from "../api";
import { useClient } from "./context";

/** 打ち終わってから探し始めるまでの待ち */
const DEBOUNCE_MS = 300;

/** 左メニューの検索。会話の中身を言葉で探す。空なら探さない */
export function useConversationSearch(query: string, nsfw: boolean) {
  const { api } = useClient();
  const [hits, setHits] = useState<ConversationHit[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** 遅れて届いた、前の言葉の結果は捨てる */
  const latest = useRef(0);
  const q = query.trim();

  useEffect(() => {
    const n = ++latest.current;
    if (!q) {
      setHits([]);
      setLoading(false);
      setError(null);
      return;
    }
    setLoading(true);
    const t = setTimeout(() => {
      api
        .search(q, nsfw)
        .then((r) => {
          if (n !== latest.current) return;
          setHits(r.hits);
          setError(null);
        })
        .catch((e: Error) => {
          if (n !== latest.current) return;
          setHits([]);
          setError(e.message);
        })
        .finally(() => n === latest.current && setLoading(false));
    }, DEBOUNCE_MS);
    return () => clearTimeout(t);
  }, [api, q, nsfw]);

  return { hits, loading, error };
}
