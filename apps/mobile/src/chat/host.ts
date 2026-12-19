// 会話の画面が、中のカードや画面に渡すもの（Web の appContext と ToolCard の AskContext）
import { createContext } from "react";
import type { ToolApproval } from "@karakuri/client";

/** サーバーの画面（MCP Apps）が、会話の画面に頼めること。どれも、送るのはユーザー */
export interface AppHost {
  /** 入力欄に足す */
  insert(text: string): void;
  /** 次の発言に添える。空なら外す */
  attach(id: string, name: string, text: string): void;
}
export const AppHostContext = createContext<AppHost | undefined>(undefined);

/** 承認のカードで「AI に質問」を押したとき。入力欄を質問用に切り替える */
export const AskContext = createContext<((approval: ToolApproval) => void) | undefined>(undefined);
