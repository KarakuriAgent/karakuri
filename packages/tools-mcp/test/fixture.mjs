// テスト用の stdio サーバー。MODE=legacy なら 2025 年の仕様
import { appendFileSync } from "node:fs";
import { McpServer, inputRequired } from "@modelcontextprotocol/server";
import { serveStdio, StdioServerTransport } from "@modelcontextprotocol/server/stdio";

if (process.env.FAIL) {
  console.error(`起動できない key=${process.env.FAIL}`);
  process.exit(1);
}
if (process.env.PIDS) appendFileSync(process.env.PIDS, `${process.pid}\n`);

const text = (v) => ({ content: [{ type: "text", text: typeof v === "string" ? v : JSON.stringify(v) }] });
const make = () => {
  const s = new McpServer({ name: "t", version: "1" });
  s.registerTool("env", { description: "環境" }, async () => text({ ...process.env, cwd: process.cwd(), pid: process.pid }));
  s.registerTool("die", { description: "落ちる" }, async () => process.exit(1));
  s.registerTool("roots", { description: "作業場所" }, async (ctx) => {
    if (process.env.MODE === "legacy") return text(await s.server.listRoots());
    const got = ctx.mcpReq.inputResponses?.where;
    return got ? text(got) : inputRequired({ inputRequests: { where: { method: "roots/list" } } });
  });
  return s;
};
if (process.env.MODE === "legacy") await make().connect(new StdioServerTransport());
else serveStdio(make);
