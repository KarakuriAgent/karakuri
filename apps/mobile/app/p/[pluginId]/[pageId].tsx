// プラグインの画面（メニューの「拡張」から）。Web の /p/<プラグイン>/<画面> と同じ URL。部品で作る画面はアプリの部品で、HTML は WebView で出す
import { View } from "react-native";
import { useLocalSearchParams } from "expo-router";
import { useApp } from "@karakuri/client/react";
import { PartsView } from "../../../src/plugins/PartsView";
import { PluginFrame } from "../../../src/plugins/PluginFrame";
import { Page } from "../../../src/settings/Page";
import { Hint } from "../../../src/ui/kit";

export default function PluginPage() {
  const { pluginId, pageId } = useLocalSearchParams<{ pluginId: string; pageId: string }>();
  const { plugins } = useApp();
  const p = plugins.plugins.find((x) => x.id === pluginId);
  const page = p?.ui?.pages?.find((x) => x.id === pageId);
  const entry = page ? p?.uiEntries?.pages?.[page.id] : undefined;
  if (p && page?.kind === "parts")
    return (
      <Page title={page.label} sub={p.name} fallback="/" scroll={false}>
        <PartsView key={`${p.id}:${page.id}`} pluginId={p.id} pageId={page.id} />
      </Page>
    );
  if (!p || !page || !entry)
    return (
      <Page title={page?.label ?? "プラグイン画面"} sub={p?.name} fallback="/" scroll={false}>
        {/* Web と同じく、真ん中に小さく出す */}
        <View style={{ flex: 1, alignItems: "center", justifyContent: "center", padding: 32 }}>
          <Hint style={{ textAlign: "center" }}>この画面は見つかりません。プラグインが止まっているか、消された可能性があります。</Hint>
        </View>
      </Page>
    );
  return (
    <Page title={page.label} sub={p.name} fallback="/" scroll={false}>
      <PluginFrame pluginId={p.id} entryPath={entry} title={page.label} placement="sidebar" pageId={page.id} />
    </Page>
  );
}
