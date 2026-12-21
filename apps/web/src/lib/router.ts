import { useEffect, useState } from "react";
import { MESSAGE_PARAM, parseRoute, type Route } from "@karakuri/client";

export { parseRoute };

export type { Route, SettingsTab } from "@karakuri/client";

let lastPlace = "/";
/** 設定から戻る先。最後に見ていた会話 */
export const backToChat = () => navigate(lastPlace);
const remember = () => {
  if (parseRoute(location.pathname).name !== "settings") lastPlace = location.pathname;
};

const EVENT = "karakuri:navigate";

export function navigate(path: string, opts: { replace?: boolean } = {}) {
  if (opts.replace) history.replaceState(null, "", path);
  else history.pushState(null, "", path);
  window.dispatchEvent(new Event(EVENT));
}

export function useRoute(): Route {
  const [route, setRoute] = useState(() => parseRoute(location.pathname));
  useEffect(() => {
    remember();
    const on = () => {
      remember();
      setRoute(parseRoute(location.pathname));
    };
    window.addEventListener("popstate", on);
    window.addEventListener(EVENT, on);
    return () => {
      window.removeEventListener("popstate", on);
      window.removeEventListener(EVENT, on);
    };
  }, []);
  return route;
}

/** URL の ?m=（会話の中の 1 つの発言へ飛ぶ）。clear で URL から外す */
export function useMessageFocus(): { messageId?: string; clear(): void } {
  const read = () => new URLSearchParams(location.search).get(MESSAGE_PARAM) ?? undefined;
  const [messageId, setMessageId] = useState(read);
  useEffect(() => {
    const on = () => setMessageId(read());
    window.addEventListener("popstate", on);
    window.addEventListener(EVENT, on);
    return () => {
      window.removeEventListener("popstate", on);
      window.removeEventListener(EVENT, on);
    };
  }, []);
  return { messageId, clear: () => read() && navigate(location.pathname, { replace: true }) };
}
