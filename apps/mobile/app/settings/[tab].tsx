// 設定の各画面。中身は src/settings/ の、Web と同じ名前の部品
import { useLocalSearchParams } from "expo-router";
import { Page } from "../../src/settings/Page";
import { TABS, type Tab } from "../../src/settings/tabs";
import { TAB_VIEWS } from "../../src/settings";
import { Hint } from "../../src/ui/kit";

export default function SettingsTabScreen() {
  const { tab } = useLocalSearchParams<{ tab: string }>();
  const current = TABS.find((x) => x.id === tab);
  if (!current)
    return (
      <Page title="設定">
        <Hint>この設定は見つかりません。</Hint>
      </Page>
    );
  const Body = TAB_VIEWS[current.id as Tab];
  return (
    <Page title={current.label} desc={current.desc}>
      {Body ? <Body /> : <Hint>この画面は、まだアプリにありません。Web の設定で変えてください。</Hint>}
    </Page>
  );
}
