import { Image, Text, View } from "react-native";
import { accentOf, type AgentProfile } from "@karakuri/client";

export function Avatar({ agent, size = 32 }: { agent: Pick<AgentProfile, "id" | "name" | "avatar"> | undefined; size?: number }) {
  const color = accentOf(agent);
  if (agent?.avatar?.image) return <Image source={{ uri: agent.avatar.image }} style={{ width: size, height: size, borderRadius: size / 2 }} />;
  return (
    <View style={{ width: size, height: size, borderRadius: size / 2, backgroundColor: color, alignItems: "center", justifyContent: "center" }}>
      <Text style={{ color: "#fff", fontSize: size * 0.45, fontWeight: "600" }}>{agent?.name.slice(0, 1) ?? "?"}</Text>
    </View>
  );
}
