// キーボードの分だけ、下を空ける。Android は画面の端まで描く（edge-to-edge）ので、
// キーボードが出ても画面は縮まない。自分でキーボードの高さを読み、その分だけ下を詰める
import { useEffect, useState, type ReactNode } from "react";
import { Keyboard, Platform, View, type StyleProp, type ViewStyle } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

/** 画面の下から、キーボードが覆っている高さ。出ていなければ 0 */
export function useKeyboardHeight(): number {
  const insets = useSafeAreaInsets();
  const [height, setHeight] = useState(0);
  useEffect(() => {
    // iOS は出始めに、Android は出たあとに知らせが来る
    const show = Platform.OS === "ios" ? "keyboardWillShow" : "keyboardDidShow";
    const hide = Platform.OS === "ios" ? "keyboardWillHide" : "keyboardDidHide";
    const subs = [Keyboard.addListener(show, (e) => setHeight(e.endCoordinates.height)), Keyboard.addListener(hide, () => setHeight(0))];
    return () => subs.forEach((x) => x.remove());
  }, []);
  // Android が知らせる高さは、下のナビゲーションバーの分を引いたもの。画面は端まであるので、その分を足す
  return height > 0 && Platform.OS === "android" ? height + insets.bottom : height;
}

/** 中身を、キーボードの上までに収める（画面の全体やシートの外側に置く） */
export function KeyboardSpace({ children, style }: { children: ReactNode; style?: StyleProp<ViewStyle> }) {
  const height = useKeyboardHeight();
  return <View style={[{ flex: 1, paddingBottom: height }, style]}>{children}</View>;
}
