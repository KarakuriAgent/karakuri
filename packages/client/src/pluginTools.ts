// プラグインが使う道具（tools:call）の、設定画面で使う見せ方
import type { ModelConfig, PluginInfoView, ProviderConfig, ToolProviderView } from "./api";

export interface PluginToolGroup {
  provider: ToolProviderView;
  tools: ToolProviderView["tools"];
}

/** そのプラグインから呼べる道具。提供元ごと */
export function pluginToolGroups(providers: ToolProviderView[]): PluginToolGroup[] {
  return providers.filter((p) => p.enabled).map((provider) => ({ provider, tools: provider.tools.filter((t) => !t.agentOnly && (!provider.expose || provider.expose.includes(t.name))) })).filter((g) => g.tools.length > 0);
}

/** 道具をプラグインが決めるモデルなら、そのプラグイン。名前が分からなければ ID */
export function toolsByOf(modelId: string, models: ModelConfig[], providers: ProviderConfig[], plugins: PluginInfoView[]): { id: string; name: string } | undefined {
  const id = providers.find((p) => p.id === models.find((m) => m.id === modelId)?.providerId)?.toolsBy;
  return id ? { id, name: plugins.find((p) => p.id === id)?.name ?? id } : undefined;
}

/** 道具をプラグインに任せる・Bot ごとに戻すときに保存する、プロバイダーの設定 */
export function withToolsBy({ id: _id, hasApiKey: _k, toolsBy: _old, ...rest }: ProviderConfig, pluginId: string | undefined): Partial<ProviderConfig> {
  return { ...rest, ...(pluginId ? { toolsBy: pluginId } : {}) };
}
