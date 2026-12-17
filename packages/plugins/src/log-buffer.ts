import type { Logger } from "@karakuri/core";
import type { PluginLogLine } from "@karakuri/plugin-sdk";

const MAX_LINES = 200;

export class PluginLogBuffer {
  private readonly lines: PluginLogLine[] = [];

  constructor(
    private readonly pluginId: string,
    private readonly parent: Logger,
    private readonly now: () => string = () => new Date().toISOString(),
  ) {}

  logger(): Logger {
    const push = (level: PluginLogLine["level"]) => (message: string, data?: Record<string, unknown>) => {
      this.lines.push({ at: this.now(), level, message, ...(data ? { data } : {}) });
      if (this.lines.length > MAX_LINES) this.lines.splice(0, this.lines.length - MAX_LINES);
      this.parent[level](`[plugin:${this.pluginId}] ${message}`, { pluginId: this.pluginId, ...data });
    };
    return {
      debug: push("debug"),
      info: push("info"),
      warn: push("warn"),
      error: push("error"),
    };
  }

  list(): PluginLogLine[] {
    return this.lines.map((l) => ({ ...l }));
  }
}
