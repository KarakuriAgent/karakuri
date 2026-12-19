// プラグインの画面のブリッジは packages/client にある。Web では今の画面のオリジンを使う
import { pluginApiUrl as apiUrl, pluginWsUrl as wsUrl } from "@karakuri/client";

export const pluginApiUrl = (pluginId: string, path: unknown, origin: string = window.location.origin) => apiUrl(pluginId, path, origin);
export const pluginWsUrl = (pluginId: string, path: unknown, origin: string = window.location.origin) => wsUrl(pluginId, path, origin);
