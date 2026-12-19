import { useEffect, useState } from "react";
import { parseRoute, type Route } from "@karakuri/client";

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
