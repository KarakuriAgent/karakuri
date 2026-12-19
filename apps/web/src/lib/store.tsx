// 画面全体の状態。中身は @karakuri/client/react で、Web ではトーストの表示を足す
import type { ReactNode } from "react";
import { AppProvider as SharedAppProvider, ClientProvider } from "@karakuri/client/react";
import { webClient } from "../platform";
import { useToasts } from "../platform/toast";

export { useApp, type AppState } from "@karakuri/client/react";

export function AppProvider({ children }: { children: ReactNode }) {
  return (
    <ClientProvider client={webClient}>
      <SharedAppProvider>{children}</SharedAppProvider>
      <Toasts />
    </ClientProvider>
  );
}

function Toasts() {
  const toasts = useToasts();
  return (
    <div className="pointer-events-none fixed inset-x-0 bottom-4 z-50 flex flex-col items-center gap-2 px-4">
      {toasts.map((t) => (
        <div
          key={t.id}
          className={`pointer-events-auto max-w-lg rounded-lg px-4 py-2.5 text-sm shadow-lg ${
            t.kind === "error"
              ? "bg-red-600 text-white"
              : t.kind === "success"
                ? "bg-emerald-600 text-white"
                : "bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-900"
          }`}
        >
          {t.text}
        </div>
      ))}
    </div>
  );
}
