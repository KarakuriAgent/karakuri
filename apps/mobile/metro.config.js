// pnpm のワークスペースのまま動かす。packages/client などは、リポジトリの中のソースをそのまま読む
const path = require("node:path");
const { getDefaultConfig } = require("expo/metro-config");

const projectRoot = __dirname;
const workspaceRoot = path.resolve(projectRoot, "../..");
const config = getDefaultConfig(projectRoot);

config.watchFolders = [workspaceRoot];

// React と React Native は、1 つだけ読み込む。packages/client が Web 用の版を引くと、フックが壊れるため
const SINGLETONS = ["react", "react-dom", "react-native"];
const fromApp = path.join(projectRoot, "package.json");
const upstream = config.resolver.resolveRequest;
config.resolver.resolveRequest = (context, name, platform) => {
  const resolve = upstream ?? context.resolveRequest;
  if (SINGLETONS.some((s) => name === s || name.startsWith(`${s}/`))) {
    return resolve({ ...context, originModulePath: fromApp }, name, platform);
  }
  return resolve(context, name, platform);
};

module.exports = config;
