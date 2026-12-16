import type { AgentProfile } from "../lib/api";
import { accentOf } from "../lib/avatar";
import { cx } from "./ui";

/** エージェントのアイコン。画像がなければ、色と名前の頭文字。working の間は動く */
export function Avatar({ agent, working, className }: { agent: Pick<AgentProfile, "id" | "name" | "avatar">; working?: boolean; className?: string }) {
  const color = accentOf(agent);
  return (
    <span className={cx("relative inline-flex shrink-0", className)} aria-hidden>
      {working && <span className="avatar-ring absolute inset-0 rounded-full" style={{ background: color }} />}
      <span className={cx("relative flex size-full items-center justify-center overflow-hidden rounded-full font-semibold text-white", working && "avatar-work")} style={{ background: color }}>
        {agent.avatar ? <img src={agent.avatar.image} alt="" className="size-full object-cover" /> : [...agent.name][0]?.toUpperCase()}
      </span>
    </span>
  );
}
