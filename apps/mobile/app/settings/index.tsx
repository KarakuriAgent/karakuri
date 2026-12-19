// 設定。Web の /settings と同じく「一般」を開く
import { SettingsScreen } from "../../src/settings/SettingsScreen";

export default function SettingsIndex() {
  return <SettingsScreen tab="general" />;
}
