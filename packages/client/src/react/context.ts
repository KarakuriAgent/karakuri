import { createContext, createElement, useContext, type ReactNode } from "react";
import type { Client } from "../client";

const Ctx = createContext<Client | null>(null);

export function ClientProvider({ client, children }: { client: Client; children?: ReactNode }) {
  return createElement(Ctx.Provider, { value: client }, children);
}

export function useClient(): Client {
  const v = useContext(Ctx);
  if (!v) throw new Error("ClientProvider がありません");
  return v;
}
