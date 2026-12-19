import { createContext } from "react";

/** サーバーの画面が、会話の画面に頼めること。どれも、送るのはユーザー */
export interface AppHost {
  /** 入力欄に足す */
  insert(text: string): void;
  /** 次の発言に添える。空なら外す */
  attach(id: string, name: string, text: string): void;
  /** 高さが変わった。末尾にいれば追従する */
  resized(): void;
}
export const AppHostContext = createContext<AppHost | undefined>(undefined);

export { withAttached } from "@karakuri/client";
