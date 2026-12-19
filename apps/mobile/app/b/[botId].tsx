import { useLocalSearchParams } from "expo-router";
import { BotScreen } from "../../src/screens/BotScreen";

export default function Bot() {
  const { botId } = useLocalSearchParams<{ botId: string }>();
  return <BotScreen key={botId} botId={botId} />;
}
