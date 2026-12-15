// ローカル開発用の模擬 OIDC プロバイダーを起動する
//   pnpm mock-idp   →   http://127.0.0.1:8699
// karakuri 側は .env で OIDC_ISSUER=http://127.0.0.1:8699 / OIDC_CLIENT_ID=karakuri-dev / OIDC_ALLOW_INSECURE=1
import { serve } from "@hono/node-server";
import { createMockIdp } from "../src/dev/mock-idp.js";

const port = Number(process.env.MOCK_IDP_PORT ?? 8699);
const email = process.env.MOCK_IDP_EMAIL ?? process.env.KARAKURI_ALLOWED_EMAILS?.split(",")[0]?.trim() ?? "dev@example.com";
const idp = await createMockIdp({
  issuer: `http://127.0.0.1:${port}`,
  clientId: process.env.OIDC_CLIENT_ID ?? "karakuri-dev",
  email,
  name: "Dev User",
});
serve({ fetch: idp.app.fetch, hostname: "127.0.0.1", port }, () => console.log(`mock IdP on http://127.0.0.1:${port} (auto-login as ${email})`));
