// 会話の画面の色と動き。Web の Tailwind（zinc の色、animate-pulse / spin / bounce）をそのまま移したもの
import { createContext, useContext, useEffect, useRef, useState, type ComponentRef, type ReactNode, type RefObject } from "react";
import { AccessibilityInfo, Animated, Easing, StyleSheet, useColorScheme, View, type StyleProp, type ViewStyle } from "react-native";
import { BlurView } from "expo-blur";
import Svg, { Defs, LinearGradient, Rect, Stop } from "react-native-svg";
import { Loader2 } from "lucide-react-native";

const light = {
  bg: "#ffffff",
  text: "#18181b", // zinc-900
  /** 浮かせた丸いボタン（bg-zinc-200/80） */
  round: "rgba(228,228,231,0.8)",
  /** 名前の札（bg-zinc-200/90） */
  pill: "rgba(228,228,231,0.9)",
  /** Bot の吹き出し */
  bubble: "#f4f4f5",
  composer: "#f4f4f5",
  muted: "#71717a", // zinc-500
  faint: "#a1a1aa", // zinc-400
  sub: "#52525b", // zinc-600 / dark:zinc-400
  line: "#e4e4e7", // zinc-200 / dark:zinc-800
  dashed: "#d4d4d8", // zinc-300 / dark:zinc-700
  link: "#2563eb",
  amberBorder: "#fbbf24",
  amberIcon: "#d97706",
  amberMark: "#b45309",
  amberBox: "#fffbeb",
  amberText: "#92400e",
  amberBanner: "#fffbeb",
  green: "#059669",
  red: "#dc2626",
  redBox: "#fef2f2",
  redText: "#b91c1c",
  pre: "#fafafa",
  solid: "#18181b",
  onSolid: "#ffffff",
  sheet: "#ffffff",
  sheetBorder: "#e4e4e7",
  hover: "#f4f4f5",
  chip: "#e4e4e7",
  codeInline: "rgba(0,0,0,0.06)",
  codeBlock: "#18181b",
  th: "rgba(0,0,0,0.04)",
  rule: "#d4d4d8",
  quote: "#52525b",
  marker: "#fafafa",
  callText: "#52525b",
  callBorder: "rgba(228,228,231,0.9)",
  callBg: "rgba(255,255,255,0.95)",
  callIcon: "#3f3f46",
  sendOff: "#a1a1aa",
};

export type Look = typeof light;

const dark: Look = {
  bg: "#191919",
  text: "#f4f4f5",
  round: "rgba(52,56,60,0.8)",
  pill: "rgba(52,56,60,0.9)",
  bubble: "#252525",
  composer: "#303030",
  muted: "#71717a",
  faint: "#a1a1aa",
  sub: "#a1a1aa",
  line: "#27272a",
  dashed: "#3f3f46",
  link: "#60a5fa",
  amberBorder: "#d97706",
  amberIcon: "#fbbf24",
  amberMark: "#fbbf24",
  amberBox: "rgba(69,26,3,0.4)",
  amberText: "#fcd34d",
  amberBanner: "rgba(69,26,3,0.6)",
  green: "#34d399",
  red: "#f87171",
  redBox: "rgba(69,10,10,0.5)",
  redText: "#fca5a5",
  pre: "#18181b",
  solid: "#f4f4f5",
  onSolid: "#18181b",
  sheet: "#18181b",
  sheetBorder: "#3f3f46",
  hover: "#27272a",
  chip: "#3f3f46",
  codeInline: "rgba(255,255,255,0.1)",
  codeBlock: "rgba(0,0,0,0.6)",
  th: "rgba(255,255,255,0.05)",
  rule: "#3f3f46",
  quote: "#a1a1aa",
  marker: "rgba(24,24,27,0.7)",
  callText: "#d4d4d8",
  callBorder: "rgba(63,63,70,0.8)",
  callBg: "rgba(42,45,48,0.95)",
  callIcon: "#e4e4e7",
  sendOff: "#71717a",
};

export const useLook = (): Look => (useColorScheme() === "dark" ? dark : light);

/** Tailwind の shadow-sm / md / lg / xl */
export const shadow = {
  sm: "0px 1px 3px 0px rgba(0,0,0,0.1), 0px 1px 2px -1px rgba(0,0,0,0.1)",
  md: "0px 4px 6px -1px rgba(0,0,0,0.1), 0px 2px 4px -2px rgba(0,0,0,0.1)",
  lg: "0px 10px 15px -3px rgba(0,0,0,0.1), 0px 4px 6px -4px rgba(0,0,0,0.1)",
  xl: "0px 20px 25px -5px rgba(0,0,0,0.1), 0px 8px 10px -6px rgba(0,0,0,0.1)",
} as const;

/** 後ろをぼかす元（BlurTargetView）。会話の画面が、見出しの下に潜る中身を包んで渡す */
export const BlurTarget = createContext<RefObject<ComponentRef<typeof View> | null> | null>(null);

/**
 * backdrop-blur（blur 8px）と、その上の半透明の色。親の角に合わせて radius を渡す。
 * Android は Android 12 以上でぼかし、それより古いものは色だけ
 */
export function Frost({ color, radius }: { color: string; radius: number }) {
  const target = useContext(BlurTarget);
  const dark = useColorScheme() === "dark";
  return (
    <>
      {target ? (
        // intensity ÷ blurReductionFactor がぼかしの半径。tint の色は intensity に比例するので、小さくしてほぼ消す
        <BlurView
          pointerEvents="none"
          blurTarget={target}
          blurMethod="dimezisBlurViewSdk31Plus"
          intensity={8}
          blurReductionFactor={1}
          tint={dark ? "dark" : "light"}
          style={[StyleSheet.absoluteFill, { borderRadius: radius }]}
        />
      ) : null}
      <View pointerEvents="none" style={[StyleSheet.absoluteFill, { borderRadius: radius, backgroundColor: color }]} />
    </>
  );
}

/** 動きを減らす設定か */
export function useReduceMotion() {
  const [reduce, setReduce] = useState(false);
  useEffect(() => {
    let gone = false;
    void AccessibilityInfo.isReduceMotionEnabled().then((r) => !gone && setReduce(r));
    const sub = AccessibilityInfo.addEventListener("reduceMotionChanged", setReduce);
    return () => {
      gone = true;
      sub.remove();
    };
  }, []);
  return reduce;
}

function useLoop(make: (v: Animated.Value) => Animated.CompositeAnimation, on = true) {
  const v = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    if (!on) return;
    const a = Animated.loop(make(v));
    a.start();
    return () => {
      a.stop();
      v.setValue(0);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [on]);
  return v;
}

/** animate-pulse（2 秒で 1 → 0.5 → 1） */
export function Pulse({ children, on = true, style }: { children: ReactNode; on?: boolean; style?: StyleProp<ViewStyle> }) {
  const v = useLoop((x) => Animated.timing(x, { toValue: 1, duration: 2000, easing: Easing.bezier(0.4, 0, 0.6, 1), useNativeDriver: true }), on);
  const opacity = v.interpolate({ inputRange: [0, 0.5, 1], outputRange: [1, 0.5, 1] });
  return <Animated.View style={[style, on && { opacity }]}>{children}</Animated.View>;
}

/** Loader2 の animate-spin */
export function Spinner({ size, color }: { size: number; color: string }) {
  const v = useLoop((x) => Animated.timing(x, { toValue: 1, duration: 1000, easing: Easing.linear, useNativeDriver: true }));
  const rotate = v.interpolate({ inputRange: [0, 1], outputRange: ["0deg", "360deg"] });
  return (
    <Animated.View style={{ transform: [{ rotate }] }}>
      <Loader2 size={size} color={color} />
    </Animated.View>
  );
}

/** 返事を待つ間の「…」（animate-bounce を 120ms ずつずらす） */
export function Dots({ color }: { color: string }) {
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
      {[0, 1, 2].map((i) => (
        <BounceDot key={i} delay={i * 120} color={color} />
      ))}
    </View>
  );
}

function BounceDot({ delay, color }: { delay: number; color: string }) {
  const v = useLoop((x) =>
    Animated.sequence([
      Animated.delay(delay),
      Animated.timing(x, { toValue: 1, duration: 500, easing: Easing.bezier(0, 0, 0.2, 1), useNativeDriver: true }),
      Animated.timing(x, { toValue: 0, duration: 500 - delay, easing: Easing.bezier(0.8, 0, 1, 1), useNativeDriver: true }),
    ]),
  );
  // 上で始まり、真ん中で下に着く（translateY -25% → 0）
  const translateY = v.interpolate({ inputRange: [0, 1], outputRange: [-1.5, 0] });
  return <Animated.View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: color, transform: [{ translateY }] }} />;
}

/** 上から下へ、色を薄れさせる。stops は [位置, 濃さ] */
export function Fade({ color, stops, style }: { color: string; stops: [number, number][]; style?: StyleProp<ViewStyle> }) {
  return (
    <View pointerEvents="none" style={[StyleSheet.absoluteFill, style]}>
      <Svg width="100%" height="100%">
        <Defs>
          <LinearGradient id="fade" x1="0" y1="0" x2="0" y2="1">
            {stops.map(([offset, opacity], i) => (
              <Stop key={i} offset={offset} stopColor={color} stopOpacity={opacity} />
            ))}
          </LinearGradient>
        </Defs>
        <Rect x="0" y="0" width="100%" height="100%" fill="url(#fade)" />
      </Svg>
    </View>
  );
}
