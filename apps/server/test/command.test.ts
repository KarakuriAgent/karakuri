import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fauxAssistantMessage, fauxToolCall, registerFauxProvider, type FauxProviderRegistration } from "@mariozechner/pi-ai";
import type { Stores, ToolPolicy } from "@karakuri/core";
import { createMemoryStores } from "@karakuri/store-memory";
import { commandTools, MxcSandbox, type CommandSandbox } from "@karakuri/tools-command";
import { createContainer } from "../src/container.js";

const silent = { debug() {}, info() {}, warn() {}, error() {} };
const SECRET = "s3cret-value-123";

describe("command execution", () => {
  let root: string;
  let stores: Stores;
  let faux: FauxProviderRegistration;
  let c: ReturnType<typeof createContainer>;
  let prompts: string[];
  let descriptions: string[];
  let sandbox: CommandSandbox | undefined;

  const boot = async (s: CommandSandbox) => {
    sandbox = s;
    stores = createMemoryStores();
    c = createContainer(
      {
        host: "127.0.0.1", port: 0, dataDir: join(root, "data"), dbPath: ":memory:", logLevel: "error", secretKey: Buffer.alloc(32), publicUrls: ["http://karakuri.test"],
        oidc: { issuer: "http://idp.invalid", clientId: "x", scopes: "openid", allowedEmails: ["me@example.com"], sessionTtlMs: 1000, allowInsecure: true },
        webDir: "/nonexistent", localProviders: [],
      },
      { stores, logger: silent, toolDrivers: [commandTools({ sandbox: s, workRoot: join(root, "work"), protectedPaths: [join(root, "data")] })] },
    );
    await stores.providers.upsert({ id: "p", kind: "faux-command", baseUrl: "http://faux.invalid" } as never);
    await stores.models.upsert({ id: "m", providerId: "p", modelId: "faux-1", name: "m", contextWindow: 50_000, maxTokens: 1000, reasoning: false, input: ["text"] } as never);
    await c.tools.registerSystem();
    // macOS のほかでは、自動では登録されない
    if (process.platform !== "darwin") {
      await c.tools.create({ id: "command", kind: "command", name: "コマンドとファイル" });
      await c.tools.refresh("command");
    }
  };
  const bot = (settings: object, action: ToolPolicy["action"]) =>
    c.config.putAgent({ id: "a", name: "a", modelId: "m", systemPrompt: "", skills: [], tools: [{ providerId: "command", include: ["run_command"], settings, policies: { run_command: { action, rules: [] } } }] } as never, { kind: "bot" });
  const say = async (command: string) => {
    const replies: any[] = [fauxAssistantMessage([fauxToolCall("run_command", { command })], { stopReason: "toolUse" })];
    faux.setResponses(Array.from({ length: 10 }, () => (ctx: any) => (prompts.push(ctx.systemPrompt), descriptions.push(ctx.tools?.find((t: any) => t.name === "run_command")?.description ?? ""), replies.shift() ?? fauxAssistantMessage("済み"))) as any);
    await c.bots.send("a", { text: "やって" });
  };
  const messages = async () => {
    await vi.waitFor(async () => expect(await stores.inbox.listOpen()).toEqual([]), 8000);
    return (await c.bots.listMessages("a", { limit: 50 } as never)) as any;
  };
  const fake = (): CommandSandbox & { start: ReturnType<typeof vi.fn> } => ({ check: async () => {}, close: async () => {}, start: vi.fn(async () => ({ done: Promise.resolve({ exitCode: 0, timedOut: false }), kill() {} })) });

  it.runIf(process.platform === "darwin")("is registered at startup, and shows why when the sandbox does not work", async () => {
    await boot(fake());
    expect(await c.tools.list()).toMatchObject([{ id: "command", name: "コマンドとファイル", system: true, enabled: true, tools: ["run_command", "command_output", "command_stop", "read_file", "write_file", "edit_file", "find_files", "search_files"].map((name) => ({ name })) }]);
    await boot({ ...fake(), check: async () => { throw new Error("囲えません"); } });
    expect(await c.tools.list()).toMatchObject([{ id: "command", tools: [], check: { error: expect.stringContaining("囲えません") } }]);
  });

  beforeEach(() => {
    root = realpathSync(mkdtempSync(join(tmpdir(), "karakuri-")));
    prompts = [];
    descriptions = [];
    faux = registerFauxProvider({ api: "faux-command", provider: "p", models: [{ id: "faux-1" }], tokensPerSecond: 100000 });
  });
  afterEach(async () => {
    faux.unregister();
    await sandbox?.close();
    rmSync(root, { recursive: true, force: true });
  });

  it("asks before a dangerous command even when commands are allowed", async () => {
    const s = fake();
    await boot(s);
    await bot({}, "allow");
    await say("git add . && git push");
    const [a] = await vi.waitFor(async () => {
      const l = await stores.approvals.listPending();
      expect(l).toHaveLength(1);
      return l;
    });
    expect(a!.reasons).toEqual(["外に送るコマンド"]);
    expect(s.start).not.toHaveBeenCalled();
    await c.approvals.decide(a!.id, { decision: "deny" } as never);
    await messages();
    expect(s.start).not.toHaveBeenCalled();
    await say("make build");
    await messages();
    expect(s.start).toHaveBeenCalledTimes(1);
  });

  it("does not run anything when the sandbox is unavailable, and the bot still answers", async () => {
    const s = { ...fake(), check: async () => Promise.reject(new Error("囲えません")) };
    await boot(s);
    expect((await stores.toolProviders.get("command"))!.check?.error).toBe("囲えません");
    await bot({}, "allow");
    await say("ls");
    expect(JSON.stringify(await messages())).toContain("済み");
    expect(s.start).not.toHaveBeenCalled();
  });

  it.skipIf(process.platform !== "darwin")("runs inside the real sandbox without leaking secrets", async () => {
    await boot(new MxcSandbox());
    await bot({ env: [{ name: "KEY", secret: true }] }, "allow");
    await c.tools.setAgentSecret("a", "KEY", SECRET);
    await say(`pwd; echo "k=$KEY"; printenv KEY | rev; ls '${homedir()}' || echo blocked`);
    const all = JSON.stringify(await messages());
    expect(all).toContain(join(root, "work/a"));
    expect(all).toContain("k=[秘密: KEY]");
    expect(all).toContain("blocked");
    expect(all).not.toContain(SECRET);
    expect(descriptions[0]).toContain(`作業フォルダ（読み書きできる）: ${join(root, "work/a")}`);
    expect(prompts[0]).not.toContain("作業フォルダ");
    expect([...prompts, ...descriptions].join()).not.toContain(SECRET);
  }, 15_000);
});
