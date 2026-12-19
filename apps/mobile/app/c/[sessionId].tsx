import { useLocalSearchParams } from "expo-router";
import { ChatScreen } from "../../src/screens/ChatScreen";

export default function Chat() {
  const { sessionId } = useLocalSearchParams<{ sessionId: string }>();
  return <ChatScreen key={sessionId} sessionId={sessionId} />;
}
