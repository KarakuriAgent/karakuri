import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { AlertTriangle, ChevronDown, RotateCcw } from "lucide-react";
import type { AgentProfile, ModelOverride } from "../lib/api";
import { buildModelOverride, resolveEffectiveModel } from "../lib/modelOverride";
import { useApp } from "../lib/store";
import { closestLevel, thinkingLabel, thinkingOptions, type ThinkingLevel } from "../lib/thinking";
import { Button, cx, Field, Modal, Select } from "../components/ui";

const POPOVER_W = 320;
const MIN_ABOVE = 240;

export function ModelOverridePicker({
  agent,
  override,
  scope,
  disabled,
  onChange,
}: {
  agent: AgentProfile;
  override: ModelOverride | undefined;
  /** session: 通常チャット（セッションに保存） / temporary: Bot チャット（画面滞在時のみ） */
  scope: "session" | "temporary";
  disabled?: boolean;
  onChange(next: ModelOverride | undefined): void;
}) {
  const { models, providers } = useApp();
  const [open, setOpen] = useState(false);
  const [mobile, setMobile] = useState(false);
  const [pos, setPos] = useState<{ left: number; top?: number; bottom?: number; maxHeight: number }>();
  const triggerRef = useRef<HTMLButtonElement>(null);

  const effective = useMemo(() => resolveEffectiveModel(agent, models, override), [agent, models, override]);
  const grouped = useMemo(() => {
    const known = new Set<string>();
    const list = providers
      .map((p) => {
        const ms = models.filter((m) => m.providerId === p.id);
        ms.forEach((m) => known.add(m.id));
        return [p.id, ms] as const;
      })
      .filter(([, ms]) => ms.length > 0);
    const rest = models.filter((m) => !known.has(m.id));
    return rest.length ? [...list, ["その他", rest] as const] : list;
  }, [models, providers]);

  const close = useCallback(() => setOpen(false), []);

  const place = useCallback(() => {
    const isMobile = window.matchMedia("(max-width: 639px)").matches;
    setMobile(isMobile);
    if (isMobile) return;
    const el = triggerRef.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    const pad = 12;
    const w = Math.min(POPOVER_W, window.innerWidth - pad * 2);
    const left = Math.max(pad, Math.min(r.left, window.innerWidth - w - pad));
    const spaceAbove = r.top - pad;
    const spaceBelow = window.innerHeight - r.bottom - pad;
    if (spaceAbove >= MIN_ABOVE || spaceAbove >= spaceBelow) {
      setPos({ left, bottom: window.innerHeight - r.top + 8, maxHeight: Math.max(160, spaceAbove - 8) });
    } else {
      setPos({ left, top: r.bottom + 8, maxHeight: Math.max(160, spaceBelow - 8) });
    }
  }, []);

  useLayoutEffect(() => {
    if (!open) return;
    place();
  }, [open, place]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") close();
    };
    const onResize = () => place();
    window.addEventListener("keydown", onKey);
    window.addEventListener("resize", onResize);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("resize", onResize);
    };
  }, [open, close, place]);

  // 無効化されたら閉じる
  useEffect(() => {
    if (disabled) setOpen(false);
  }, [disabled]);

  const activeModelId = effective.model?.id ?? agent.modelId;
  const activeModelLabel = effective.model?.name ?? effective.model?.modelId ?? agent.modelId;
  const canReset = effective.isOverridden || !!effective.missingModelId;

  const pickModel = (modelId: string) => {
    const nextModel = models.find((m) => m.id === modelId);
    const nextThinking = closestLevel(nextModel, effective.thinkingLevel);
    onChange(buildModelOverride(agent, models, { modelId, thinkingLevel: nextThinking }));
  };

  const pickThinking = (thinkingLevel: ThinkingLevel) => {
    onChange(buildModelOverride(agent, models, { modelId: activeModelId, thinkingLevel }));
  };

  const reset = () => {
    onChange(undefined);
  };

  const scopeNote =
    scope === "session"
      ? "このチャットに保存されます。新しいチャットでは既定のモデルが使われます。"
      : "この画面を開いている間だけ有効です。別の画面に移ると既定に戻ります。";

  const form = (
    <div className="space-y-3">
      <p className="text-xs leading-5 text-zinc-500">{scopeNote}</p>
      {effective.missingModelId && (
        <div className="flex items-start gap-2 rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-800 dark:bg-amber-950/60 dark:text-amber-300">
          <AlertTriangle className="mt-0.5 size-3.5 shrink-0" />
          <span className="[overflow-wrap:anywhere]">以前選んでいたモデル（{effective.missingModelId}）は削除されたため、既定のモデルを使います。</span>
        </div>
      )}
      <Field label="モデル">
        <Select value={activeModelId} onChange={(e) => pickModel(e.target.value)} disabled={models.length === 0}>
          {grouped.map(([pid, ms]) => (
            <optgroup key={pid} label={pid}>
              {ms.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.name && m.name !== m.modelId ? `${m.name} (${m.modelId})` : m.modelId}
                </option>
              ))}
            </optgroup>
          ))}
        </Select>
      </Field>
      <Field
        label="思考の深さ"
        hint={effective.model?.reasoning ? undefined : "このモデルには思考の設定がありません"}
      >
        <Select
          value={effective.thinkingLevel}
          onChange={(e) => pickThinking(e.target.value as ThinkingLevel)}
          disabled={!effective.model?.reasoning}
        >
          {thinkingOptions(effective.model).map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </Select>
      </Field>
      {scope === "temporary" && effective.narrowerContext && (
        <p className="text-xs text-zinc-500">既定よりコンテキストが短いモデルです。会話の末尾だけを渡して実行します（元の履歴は縮めません）。</p>
      )}
    </div>
  );

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        disabled={disabled || models.length === 0}
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        aria-haspopup="dialog"
        title={effective.isOverridden ? (scope === "session" ? "このチャットのモデル設定を変更中" : "この画面のみモデル設定を一時変更中") : "モデル設定を変更"}
        className={cx(
          "inline-flex min-h-8 max-w-full items-center gap-1.5 rounded-full px-2.5 py-1 text-xs transition-colors disabled:cursor-not-allowed disabled:opacity-50",
          effective.missingModelId
            ? "bg-amber-50 text-amber-800 hover:bg-amber-100 dark:bg-amber-950/60 dark:text-amber-300 dark:hover:bg-amber-950"
            : effective.isOverridden
              ? "bg-blue-50 text-blue-700 hover:bg-blue-100 dark:bg-blue-950/60 dark:text-blue-300 dark:hover:bg-blue-950"
              : "text-zinc-500 hover:bg-zinc-100 hover:text-zinc-700 dark:text-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-zinc-200",
        )}
      >
        {effective.isOverridden && <span className="size-1.5 shrink-0 rounded-full bg-blue-500" aria-hidden="true" />}
        {effective.missingModelId && <AlertTriangle className="size-3 shrink-0" aria-hidden="true" />}
        <span className="min-w-0 truncate font-medium">{activeModelLabel}</span>
        {effective.model?.reasoning && (
          <span className="shrink-0 opacity-80">· 思考 {thinkingLabel(effective.model, effective.thinkingLevel)}</span>
        )}
        <ChevronDown className={cx("size-3.5 shrink-0 opacity-70 transition-transform", open && "rotate-180")} />
      </button>

      {open && mobile && (
        <Modal
          open
          onClose={close}
          title="モデル設定"
          footer={
            <>
              {canReset && (
                <Button className="mr-auto" variant="ghost" size="sm" icon={<RotateCcw className="size-3.5" />} onClick={reset}>
                  既定に戻す
                </Button>
              )}
              <Button size="sm" variant="primary" onClick={close}>
                完了
              </Button>
            </>
          }
        >
          {form}
        </Modal>
      )}

      {open &&
        !mobile &&
        pos &&
        createPortal(
          <>
            <div className="fixed inset-0 z-30" onMouseDown={close} />
            <div
              role="dialog"
              aria-label="モデル設定"
              style={{ left: pos.left, top: pos.top, bottom: pos.bottom, maxHeight: pos.maxHeight }}
              className="fixed z-40 w-80 max-w-[calc(100vw-1.5rem)] overflow-y-auto rounded-2xl border border-zinc-200 bg-white p-4 shadow-xl dark:border-zinc-700 dark:bg-zinc-900"
            >
              <div className="mb-2 flex items-center justify-between gap-2">
                <span className="text-sm font-semibold">モデル設定</span>
                {canReset && (
                  <button
                    type="button"
                    onClick={reset}
                    className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs text-zinc-600 hover:bg-zinc-100 hover:text-zinc-900 dark:text-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-zinc-100"
                  >
                    <RotateCcw className="size-3" /> 既定に戻す
                  </button>
                )}
              </div>
              {form}
            </div>
          </>,
          document.body,
        )}
    </>
  );
}
