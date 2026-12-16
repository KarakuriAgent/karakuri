// 裏で動かしているコマンド。メモリーの中だけで持ち、再起動すると消える
import { randomBytes } from "node:crypto";
import { conflict, notFound, type ToolJob } from "@karakuri/core";
import type { Running } from "./runner.js";

const MAX_RUNNING = 5;
const KEEP_FINISHED = 20;
const KEEP_MS = 60 * 60_000;

export interface Job extends Omit<ToolJob, "output"> {
  agentId: string;
  run?: Running;
  /** Bot が読み終えた位置 */
  readTo: number;
  /** 止めるよう頼まれた。始めている途中でも取りこぼさない */
  stopping: boolean;
  finished: Promise<void>;
}

export class JobStore {
  private readonly jobs = new Map<string, Job>();

  constructor(private readonly now: () => number = () => Date.now()) {}

  async start(agentId: string, info: Pick<ToolJob, "command" | "cwd">, begin: () => Promise<Running>): Promise<Job> {
    this.prune();
    if (this.own(agentId).filter((j) => j.status === "running").length >= MAX_RUNNING) throw conflict(`裏で同時に動かせるのは ${MAX_RUNNING} つまでです。終わるのを待つか、どれかを止めてください`);
    let finish!: () => void;
    const job: Job = {
      ...info,
      id: `job_${randomBytes(5).toString("hex")}`,
      agentId,
      status: "running",
      startedAt: new Date(this.now()).toISOString(),
      readTo: 0,
      stopping: false,
      finished: new Promise((r) => (finish = r)),
    };
    // 同時に呼ばれても上限を超えないよう、始まる前に数に入れる
    this.jobs.set(job.id, job);
    const end = (patch: Partial<Job>) => {
      Object.assign(job, patch, { endedAt: new Date(this.now()).toISOString() });
      finish();
      setTimeout(() => this.prune(), KEEP_MS + 1000).unref();
    };
    try {
      job.run = await begin();
    } catch (e) {
      this.jobs.delete(job.id);
      finish();
      throw e;
    }
    job.run.done.then(
      (r) => end({ status: job.stopping ? "stopped" : r.timedOut ? "timeout" : "exited", exitCode: r.exitCode }),
      () => end({ status: job.stopping ? "stopped" : "failed" }),
    );
    if (job.stopping) job.run.kill();
    return job;
  }

  /** その Bot のもの（新しい順） */
  own(agentId: string): Job[] {
    this.prune();
    return [...this.jobs.values()].filter((j) => j.agentId === agentId).reverse();
  }

  /** ほかの Bot のものは、ないものとして扱う */
  get(agentId: string, id: string): Job {
    this.prune();
    const j = this.jobs.get(id);
    if (!j || j.agentId !== agentId) throw notFound("job", id);
    return j;
  }

  async stop(agentId: string, id: string): Promise<Job> {
    const j = this.get(agentId, id);
    this.kill(j);
    await j.finished;
    return j;
  }

  async stopAll(agentId?: string): Promise<void> {
    const all = [...this.jobs.values()].filter((j) => agentId === undefined || j.agentId === agentId);
    for (const j of all) this.kill(j);
    await Promise.all(all.map((j) => j.finished));
  }

  private kill(j: Job): void {
    if (j.status !== "running") return;
    j.stopping = true;
    j.run?.kill();
  }

  private prune(): void {
    const counts = new Map<string, number>();
    for (const j of [...this.jobs.values()].reverse()) {
      if (j.status === "running") continue;
      const n = (counts.get(j.agentId) ?? 0) + 1;
      counts.set(j.agentId, n);
      if (n > KEEP_FINISHED || this.now() - Date.parse(j.endedAt!) > KEEP_MS) this.jobs.delete(j.id);
    }
  }
}
