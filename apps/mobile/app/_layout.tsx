import { useMemo } from "react";
import { ActivityIndicator, View } from "react-native";
import { Stack } from "expo-router";
import { StatusBar } from "expo-status-bar";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { AppProvider, ClientProvider } from "@karakuri/client/react";
import { MenuProvider } from "../src/menu/SideMenu";
import { PushHooks } from "../src/push/PushHooks";
import { ShareWatcher } from "../src/push/ShareWatcher";
import { ShareIntentProvider } from "expo-share-intent";
import { createMobileClient } from "../src/platform";
import { touched } from "../src/platform/presence";
import { SessionProvider, useSession } from "../src/session";
import { Toasts } from "../src/ui/Toasts";
import { useTheme } from "../src/ui/theme";
import { VoiceProvider } from "../src/voice/VoiceCall";
import { KeyboardSpace } from "../src/ui/keyboard";
import { WidgetSync } from "../src/widget/WidgetSync";

function Gate() {
  const t = useTheme();
  const { loaded, session, forget } = useSession();
  const client = useMemo(() => (session ? createMobileClient(session, () => void forget()) : undefined), [session, forget]);
  if (!loaded) return <ActivityIndicator style={{ flex: 1, backgroundColor: t.bg }} />;

  const stack = (
    // Web と同じく、画面は切り替えるだけで、横から滑らせたりしない
    <Stack screenOptions={{ headerShown: false, animation: "none", contentStyle: { backgroundColor: t.bg } }}>
      <Stack.Protected guard={!!session}>
        <Stack.Screen name="index" />
        <Stack.Screen name="b/[botId]" />
        <Stack.Screen name="c/[sessionId]" />
        <Stack.Screen name="new" />
        <Stack.Screen name="settings/index" />
        <Stack.Screen name="settings/[tab]" />
        <Stack.Screen name="share" />
        <Stack.Screen name="p/[pluginId]/[pageId]" />
        <Stack.Screen name="settings/plugin/[pluginId]" />
      </Stack.Protected>
      <Stack.Protected guard={!session}>
        <Stack.Screen name="login" />
      </Stack.Protected>
    </Stack>
  );
  if (!client) return stack;
  return (
    <ClientProvider client={client}>
      <AppProvider>
        <VoiceProvider>
          <MenuProvider>
            {stack}
            <PushHooks />
            <ShareWatcher />
            <WidgetSync />
          </MenuProvider>
        </VoiceProvider>
      </AppProvider>
    </ClientProvider>
  );
}

export default function RootLayout() {
  const t = useTheme();
  return (
    <ShareIntentProvider>
      <SafeAreaProvider>
        <SessionProvider>
          <View style={{ flex: 1, backgroundColor: t.bg }} onTouchStart={touched}>
            <KeyboardSpace>
              <Gate />
            </KeyboardSpace>
            <Toasts />
          </View>
          <StatusBar style="auto" />
        </SessionProvider>
      </SafeAreaProvider>
    </ShareIntentProvider>
  );
}
