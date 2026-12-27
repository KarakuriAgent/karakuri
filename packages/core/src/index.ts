export * from "./domain/types.js";
export * from "./domain/errors.js";
export * from "./domain/outsider.js";
export * from "./domain/schemas.js";
export * from "./ports/index.js";
export * from "./util/async-queue.js";
export * from "./util/external.js";
export * from "./util/loopback.js";
export * from "./util/question-record.js";
export * from "./util/keyed-lock.js";
export * from "./util/stopwatch.js";
export * from "./util/reactions.js";
export * from "./util/ui-parts.js";
export * from "./application/run-registry.js";
export * from "./application/spec-builder.js";
export * from "./application/tool-runner.js";
export * from "./application/tool-service.js";
export * from "./application/tool-policy.js";
export * from "./application/skill-service.js";
export * from "./application/tool-gate.js";
export * from "./application/app-view-service.js";
export * from "./application/approval-service.js";
export * from "./application/approval-judge.js";
export * from "./application/plugin-tool-service.js";
export * from "./application/question-service.js";
export * from "./application/interactions.js";
export * from "./application/one-shot.js";
export * from "./application/subscription-service.js";
export * from "./application/remote-task-service.js";
export * from "./application/schedule-times.js";
export * from "./application/schedule-service.js";
export * from "./application/config-service.js";
export * from "./application/irodori-tags.js";
export * from "./application/message-format.js";
export * from "./application/context-window.js";
export * from "./application/chat-compaction.js";
export * from "./application/memory-dates.js";
export * from "./application/memory-rules.js";
export * from "./application/memory-service.js";
export * from "./application/run-executor.js";
export * from "./application/chat-service.js";
export * from "./application/conversation-search.js";
export * from "./application/bot-service.js";
export * from "./application/event-hub.js";
export * from "./application/notification-service.js";
export * from "./application/local-seeder.js";
export * from "./application/voice-settings.js";
export * from "./application/voice-service.js";

import type { Clock, IdGenerator, Logger } from "./ports/index.js";

export const systemClock: Clock = { now: () => new Date() };

export { randomIds } from "./util/ids.js";

export const consoleLogger = (level: "debug" | "info" | "warn" | "error" = "info"): Logger => {
  const order = ["debug", "info", "warn", "error"] as const;
  const min = order.indexOf(level);
  const log = (l: (typeof order)[number]) => (msg: string, data?: Record<string, unknown>) => {
    if (order.indexOf(l) < min) return;
    const line = `${new Date().toISOString()} ${l.toUpperCase().padEnd(5)} ${msg}${data ? " " + JSON.stringify(data) : ""}`;
    (l === "error" || l === "warn" ? console.error : console.log)(line);
  };
  return { debug: log("debug"), info: log("info"), warn: log("warn"), error: log("error") };
};
