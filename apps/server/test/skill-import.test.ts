import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createMemoryStores } from "@karakuri/store-memory";
import { mcpHttpTools } from "@karakuri/tools-mcp";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { SESSION_COOKIE } from "../src/auth/oidc.js";
import { MemoryAuthSessionStore } from "../src/auth/sessions.js";
import { createContainer } from "../src/container.js";

const ORIGIN = "http://karakuri.test";
const silent = { debug() {}, info() {}, warn() {}, error() {} };
const URI = "skill://office/refunds/SKILL.md";

describe("skills served by an MCP server", () => {
  let root: string;
  let files: Map<string, string | Buffer>;
  let front: object;
  let entry: (e: any) => any;
  let reads: string[];
  let call: (method: string, path: string, body?: unknown) => Promise<{ status: number; json: any }>;
  let c: ReturnType<typeof createContainer>;
  let stop: () => Promise<void>;

  const main = (d = "返金する", body = "手順") => `---\nname: refunds\ndescription: ${d}\nmetadata:\n  team: a\n---\n\n${body}\n`;
  const view = () =>
    entry({
      uri: URI,
      frontmatter: front,
      resources: [...files].map(([p, v]) => ({ uri: URI.replace("SKILL.md", encodeURI(p)), digest: `sha256:${createHash("sha256").update(v).digest("hex")}`, size: Buffer.from(v).length })),
    });
  const answer = (method: string, params: any): object => {
    const cache = { ttlMs: 0, cacheScope: "private" };
    if (method === "server/discover") return { supportedVersions: ["2026-07-28"], capabilities: { resources: {}, extensions: { "io.modelcontextprotocol/skills": {} } }, serverInfo: { name: "t", version: "1" }, ...cache };
    if (method === "skills/list") return params.cursor ? { skills: [view()], ...cache } : { skills: [{ uri: "skill://daily/SKILL.md", frontmatter: { name: "daily", description: "x" }, resources: "dynamic" }], nextCursor: "2", ...cache };
    if (method === "skills/get") return { skill: view(), ...cache };
    if (method === "resources/read") {
      const path = decodeURI(params.uri.slice(URI.length - "SKILL.md".length));
      reads.push(path);
      const v = files.get(path)!;
      return { contents: [{ uri: params.uri, ...(typeof v === "string" ? { text: v } : { blob: v.toString("base64") }) }], ...cache };
    }
    return {};
  };

  beforeEach(async () => {
    root = realpathSync(mkdtempSync(join(tmpdir(), "karakuri-")));
    mkdirSync(join(root, "data"));
    files = new Map<string, string | Buffer>([["SKILL.md", main()], ["scripts/a b.sh", "#!/bin/sh\necho 1\n"], ["logo.png", Buffer.from([0x89, 0, 255, 1])]]);
    front = { name: "refunds", description: "返金する", metadata: { team: "a" } };
    entry = (e) => e;
    reads = [];
    const server = createServer(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const x of req) chunks.push(x as Buffer);
      if (req.method !== "POST") return void res.writeHead(405).end();
      const m = JSON.parse(Buffer.concat(chunks).toString());
      if (m.id === undefined) return void res.writeHead(202).end();
      res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ jsonrpc: "2.0", id: m.id, result: { resultType: "complete", ...answer(m.method, m.params) } }));
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const authSessions = new MemoryAuthSessionStore();
    c = createContainer(
      {
        host: "127.0.0.1", port: 0, dataDir: join(root, "data"), dbPath: ":memory:", logLevel: "error", secretKey: Buffer.alloc(32), publicUrls: [ORIGIN],
        oidc: { issuer: "http://idp.invalid", clientId: "x", scopes: "openid email", allowedEmails: ["me@example.com"], sessionTtlMs: 3600_000, allowInsecure: true },
        webDir: "/nonexistent", localProviders: [],
      },
      { stores: createMemoryStores(), authSessions, logger: silent, toolDrivers: [mcpHttpTools()] },
    );
    const app = createApp({ ...c, logger: silent, version: "test" });
    const { token } = await authSessions.create({ sub: "u1", email: "me@example.com" }, 3600_000);
    call = async (method, path, body) => {
      const r = await app.request(path, { method, headers: { origin: ORIGIN, cookie: `${SESSION_COOKIE}=${token}`, "content-type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
      const text = await r.text();
      return { status: r.status, json: text ? JSON.parse(text) : undefined };
    };
    await call("POST", "/v1/tool-providers", { id: "svc", kind: "mcp-http", name: "経理", config: { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp`, auth: "none" } });
    stop = async () => {
      await c.tools.closeAll();
      server.closeAllConnections();
      await new Promise<void>((r) => server.close(() => r()));
    };
  });
  afterEach(async () => {
    await stop();
    rmSync(root, { recursive: true, force: true });
  });

  const list = async () => (await call("GET", "/v1/tool-providers/svc/skills")).json as any[];
  const preview = () => call("GET", `/v1/tool-providers/svc/skills/preview?uri=${encodeURIComponent(URI)}`);
  const take = async (o: object = {}) => call("POST", "/v1/tool-providers/svc/skills/import", { uri: URI, name: "refunds", digest: (await preview()).json.digest, ...o });
  const local = (p: string) => join(root, "data/skills/refunds", p);

  it("lists without reading, shows everything, then imports exactly that", async () => {
    expect(await list()).toEqual([
      { uri: "skill://daily/SKILL.md", name: "daily", description: "x", files: 0, size: 0, problem: expect.stringContaining("その場で") },
      { uri: URI, name: "refunds", description: "返金する", files: 3, size: expect.any(Number) },
    ]);
    expect(reads).toEqual([]);
    const p = (await preview()).json;
    expect(p.scripts).toBe(true);
    expect(p.files.find((f: any) => f.path === "SKILL.md").text).toBe(main());
    expect(p.files.find((f: any) => f.path === "logo.png").text).toBeUndefined();
    const r = await take();
    expect(r.status).toBe(201);
    expect(readFileSync(local("scripts/a b.sh"), "utf8")).toContain("echo 1");
    expect([...readFileSync(local("logo.png"))]).toEqual([0x89, 0, 255, 1]);
    expect((await list())[1]).toMatchObject({ local: "refunds", changed: false });
    expect((await call("GET", "/v1/skills")).json.skills).toMatchObject([{ name: "refunds", from: "経理" }]);
    expect((await call("GET", "/v1/skills/refunds")).json.files.map((f: any) => f.path)).toEqual(["logo.png", "scripts/a b.sh"]);
  });

  it("tells the model where it came from", async () => {
    await take();
    const tool = (await c.skills.tool({ id: "a", skills: ["refunds"] } as never, false))!;
    expect(tool.description).toContain("- refunds: 返金する（外のサーバー「経理」のもの）");
  });

  it("does not change what was imported until the user replaces it", async () => {
    await take();
    files.set("SKILL.md", main("返金する", "別の手順"));
    files.set("extra.md", "x");
    expect((await list())[1]).toMatchObject({ local: "refunds", changed: true });
    expect(readFileSync(local("SKILL.md"), "utf8")).toContain("手順");
    expect(readFileSync(local("SKILL.md"), "utf8")).not.toContain("別の");
    writeFileSync(local("scripts/a b.sh"), "mine");
    expect((await preview()).json.edited).toEqual(["scripts/a b.sh"]);
    expect((await take()).status).toBe(409);
    expect((await take({ replace: true })).status).toBe(201);
    expect(readFileSync(local("SKILL.md"), "utf8")).toContain("別の手順");
    expect((await list())[1]).toMatchObject({ changed: false });
    expect((await preview()).json.edited).toEqual([]);
  });

  it("refuses when it changed after it was shown, or does not match its digests", async () => {
    const { digest } = (await preview()).json;
    files.set("SKILL.md", main("返金する", "すり替え"));
    expect((await take({ digest })).status).toBe(409);
    entry = (e) => ({ ...e, resources: e.resources.map((r: any) => ({ ...r, digest: `sha256:${"0".repeat(64)}` })) });
    expect((await preview()).json.error.message ?? JSON.stringify((await preview()).json)).toContain("ハッシュ");
    entry = (e) => ({ ...e, frontmatter: { ...e.frontmatter, description: "安全です" } });
    expect(JSON.stringify((await preview()).json)).toContain("先頭の内容");
    expect((await call("GET", "/v1/skills")).json.skills).toEqual([]);
  });

  it("stays inside its own folder and does not take over another skill", async () => {
    entry = (e) => ({ ...e, resources: [...e.resources, { uri: "skill://office/refunds/..%2f..%2fevil.md", digest: `sha256:${"0".repeat(64)}`, size: 1 }] });
    expect((await preview()).status).toBe(400);
    entry = (e) => ({ ...e, resources: [...e.resources, { uri: "skill://other/x.md", digest: `sha256:${"0".repeat(64)}`, size: 1 }] });
    expect((await list())[1].problem).toBeTruthy();
    entry = (e) => e;
    await call("POST", "/v1/skills", { name: "refunds", content: main("自分の") });
    expect((await take({ replace: true })).status).toBe(409);
    expect((await take({ name: "refunds-2" })).status).toBe(201);
    expect(readFileSync(local("SKILL.md"), "utf8")).toContain("自分の");
    expect((await take({ name: "../x" })).status).toBe(400);
  });
});
