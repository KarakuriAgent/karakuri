// Web から使う API。中身は @karakuri/client で、Web の通信と認証（Cookie）を渡して作る
import { createApi } from "@karakuri/client";
import { webAuth, webHttp } from "../platform/http";

export * from "@karakuri/client/api";
export { redirectToLogin } from "../platform/http";

export const api = createApi({ http: webHttp, auth: webAuth });
