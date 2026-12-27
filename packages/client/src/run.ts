// 実行中の会話の様子。チャットと Bot で共通
import type { ChatMessage, RunEvent } from "./api";

export interface Draft {
  id: string;
  text: string;
  thinking: string;
}

export interface ToolActivity {
  callId: string;
  name: string;
  done: boolean;
  isError?: boolean;
  /** 途中経過か結果 */
  content?: ChatMessage["parts"];
  approval?: Extract<RunEvent, { type: "tool.completed" }>["approval"];
  asked?: Extract<RunEvent, { type: "tool.completed" }>["asked"];
}
