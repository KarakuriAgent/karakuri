// エージェントのアイコン。画像がなければ、色と名前の頭文字。working の間は動く（Web の Avatar と同じ）
import { useEffect, useRef } from "react";
import { AccessibilityInfo, Animated, Easing, Image, StyleSheet, Text, View } from "react-native";
import { accentOf, type AgentProfile } from "@karakuri/client";

/** Web の size-5 / size-14 / size-20 に合わせた頭文字の大きさ（text-[10px] / text-2xl / text-3xl） */
const fontFor = (size: number) => (size <= 24 ? size / 2 : size <= 60 ? size * 0.43 : size * 0.375);

export function Avatar({ agent, size = 32, working }: { agent: Pick<AgentProfile, "id" | "name" | "avatar"> | undefined; size?: number; working?: boolean }) {
  const color = accentOf(agent);
  const face = agent?.avatar?.image ? (
    <Image source={{ uri: agent.avatar.image }} style={{ width: size, height: size }} />
  ) : (
    <Text style={{ color: "#fff", fontSize: fontFor(size), fontWeight: "600" }}>{[...(agent?.name ?? "?")][0]?.toUpperCase()}</Text>
  );
  const circle = { width: size, height: size, borderRadius: size / 2, backgroundColor: color };
  if (!working) return <View style={[circle, s.face]}>{face}</View>;
  return <Working circle={circle}>{face}</Working>;
}

/** avatar-ring（広がって消える輪）と avatar-work（左右に揺れる）。1.4 秒ごと */
function Working({ circle, children }: { circle: { width: number; height: number; borderRadius: number; backgroundColor: string }; children: React.ReactNode }) {
  const v = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    let a: Animated.CompositeAnimation | undefined;
    let gone = false;
    void AccessibilityInfo.isReduceMotionEnabled().then((reduce) => {
      if (gone) return;
      if (reduce) return v.setValue(0.3);
      a = Animated.loop(Animated.timing(v, { toValue: 1, duration: 1400, easing: Easing.linear, useNativeDriver: true }));
      a.start();
    });
    return () => {
      gone = true;
      a?.stop();
    };
  }, [v]);
  const ringScale = v.interpolate({ inputRange: [0, 1], outputRange: [1, 1.45] });
  const ringOpacity = v.interpolate({ inputRange: [0, 1], outputRange: [0.55, 0] });
  const translateY = v.interpolate({ inputRange: [0, 0.25, 0.5, 0.75, 1], outputRange: [0, -3, 0, -3, 0] });
  const rotate = v.interpolate({ inputRange: [0, 0.25, 0.5, 0.75, 1], outputRange: ["0deg", "-5deg", "0deg", "5deg", "0deg"] });
  return (
    <View style={{ width: circle.width, height: circle.height }}>
      <Animated.View style={[StyleSheet.absoluteFill, { borderRadius: circle.borderRadius, backgroundColor: circle.backgroundColor, opacity: ringOpacity, transform: [{ scale: ringScale }] }]} />
      <Animated.View style={[circle, s.face, { transform: [{ translateY }, { rotate }] }]}>{children}</Animated.View>
    </View>
  );
}

const s = StyleSheet.create({
  face: { alignItems: "center", justifyContent: "center", overflow: "hidden" },
});
