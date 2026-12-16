// テスト用：OAuth の認可サーバーと、それに守られた MCP サーバーを 1 つで兼ねる
import { createHash, randomUUID } from "node:crypto";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { createMcpHandler, McpServer } from "@modelcontextprotocol/server";

export async function protectedMcp() {
  const state = {
    dcr: true,
    cimd: false,
    /** トークンの口の返し方 */
    token: "ok" as "ok" | "down" | "refuse",
    forbidden: false,
    tokenDelayMs: 0,
    registered: [] as Record<string, unknown>[],
    grants: [] as Record<string, string>[],
    /** /mcp に届いた Authorization */
    bearers: [] as (string | undefined)[],
    ran: 0,
    access: new Set<string>(),
    refresh: new Set<string>(),
  };
  const codes = new Map<string, URLSearchParams>();
  const mcp = createMcpHandler(
    () => {
      const s = new McpServer({ name: "t", version: "1" });
      s.registerTool("hello", { description: "あいさつ" }, async () => (state.ran++, { content: [{ type: "text", text: "こんにちは" }] }));
      return s;
    },
    { legacy: "reject" },
  );
  let origin = "";
  const json = (v: unknown, status = 200, headers: Record<string, string> = {}) => new Response(JSON.stringify(v), { status, headers: { "content-type": "application/json", ...headers } });
  const issue = () => {
    const t = { access_token: `at-${randomUUID()}`, refresh_token: `rt-${randomUUID()}` };
    state.access.add(t.access_token);
    state.refresh.add(t.refresh_token);
    return json({ ...t, token_type: "Bearer", expires_in: 3600 });
  };

  const handle = async (r: Request): Promise<Response> => {
    const { pathname } = new URL(r.url);
    if (pathname === "/mcp") {
      const h = r.headers.get("authorization") ?? undefined;
      state.bearers.push(h);
      const meta = `resource_metadata="${origin}/.well-known/oauth-protected-resource/mcp"`;
      if (!h || !state.access.has(h.replace("Bearer ", ""))) return json({}, 401, { "www-authenticate": `Bearer ${meta}, scope="read"` });
      if (state.forbidden) return json({}, 403, { "www-authenticate": `Bearer error="insufficient_scope", scope="write", ${meta}` });
      return mcp.fetch(r);
    }
    if (pathname === "/.well-known/oauth-protected-resource/mcp") return json({ resource: `${origin}/mcp`, authorization_servers: [origin] });
    if (pathname === "/.well-known/oauth-authorization-server")
      return json({
        issuer: origin,
        authorization_endpoint: `${origin}/authorize`,
        token_endpoint: `${origin}/token`,
        ...(state.dcr ? { registration_endpoint: `${origin}/register` } : {}),
        ...(state.cimd ? { client_id_metadata_document_supported: true } : {}),
        response_types_supported: ["code"],
        code_challenge_methods_supported: ["S256"],
        token_endpoint_auth_methods_supported: ["none", "client_secret_basic"],
        authorization_response_iss_parameter_supported: true,
      });
    if (pathname === "/register") {
      const b = (await r.json()) as Record<string, unknown>;
      state.registered.push(b);
      return json({ ...b, client_id: `dcr-${state.registered.length}` }, 201);
    }
    if (pathname === "/token") {
      const b = new URLSearchParams(await r.text());
      state.grants.push({ ...Object.fromEntries(b), authorization: r.headers.get("authorization") ?? "" });
      if (state.tokenDelayMs) await new Promise((x) => setTimeout(x, state.tokenDelayMs));
      if (state.token === "down") return new Response("secret details", { status: 503 });
      if (state.token === "refuse") return json({ error: "invalid_grant", error_description: "secret details" }, 400);
      if (b.get("grant_type") === "client_credentials") return issue();
      if (b.get("grant_type") === "refresh_token") return state.refresh.delete(b.get("refresh_token")!) ? issue() : json({ error: "invalid_grant" }, 400);
      const asked = codes.get(b.get("code")!);
      codes.delete(b.get("code")!);
      const ok = asked && asked.get("code_challenge") === createHash("sha256").update(b.get("code_verifier")!).digest("base64url") && asked.get("redirect_uri") === b.get("redirect_uri");
      return ok ? issue() : json({ error: "invalid_grant" }, 400);
    }
    return new Response("", { status: 404 });
  };

  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const body = Buffer.concat(chunks);
    try {
      const r = await handle(new Request(`${origin}${req.url}`, { method: req.method, headers: req.headers as Record<string, string>, ...(body.length ? { body } : {}) }));
      res.writeHead(r.status, Object.fromEntries(r.headers));
      res.end(Buffer.from(await r.arrayBuffer()));
    } catch {
      res.destroy();
    }
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return {
    state,
    origin,
    url: `${origin}/mcp`,
    /** ユーザーが許可した。戻り先に付くパラメーターを返す */
    approve(url: string) {
      const asked = new URL(url).searchParams;
      const code = randomUUID();
      codes.set(code, asked);
      return new URLSearchParams({ code, state: asked.get("state")!, iss: origin });
    },
    expireAccess: () => state.access.clear(),
    stop: () => new Promise<void>((r) => (server.closeAllConnections(), server.close(() => r()))),
  };
}
