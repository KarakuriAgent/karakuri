// live.test.ts が tsx で動かす。本番と同じく tsx の上で、導入済みプラグインが SDK を読めるかを確かめる
import { KarakuriError } from "@karakuri/core";
import { PluginManager } from "../src/index.js";

const [pluginsDir, root] = process.argv.slice(2) as [string, string];
const silent = { debug() {}, info() {}, warn() {}, error() {} };
const pm = new PluginManager({ pluginsDir, configPath: `${root}/plugins.json`, dataDir: `${root}/plugin-data`, logger: silent });
await pm.load();
const [p] = (await pm.list()).plugins;
const hooks = (await pm.hookProviders()[0]?.hooks({} as never)) as { marker?: unknown } | undefined;
console.log(JSON.stringify({ status: p?.status, error: p?.error, same: hooks?.marker instanceof KarakuriError }));
