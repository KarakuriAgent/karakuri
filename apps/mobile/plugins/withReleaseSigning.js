// リリース版の APK を、環境変数の鍵で署名する（GitHub Actions 用）。
// SIGNING_STORE_FILE がなければ、Expo の既定どおりデバッグ用の鍵で署名する
const { withAppBuildGradle } = require("expo/config-plugins");

const MARK = "// karakuri: release signing";

function patch(gradle) {
  if (gradle.includes(MARK)) return gradle;
  const signing = /signingConfigs\s*\{/;
  if (!signing.test(gradle)) throw new Error("withReleaseSigning: signingConfigs が見つかりません");
  gradle = gradle.replace(
    signing,
    `signingConfigs {
        ${MARK}
        release {
            if (System.getenv("SIGNING_STORE_FILE")) {
                storeFile file(System.getenv("SIGNING_STORE_FILE"))
                storePassword System.getenv("SIGNING_STORE_PASSWORD")
                keyAlias System.getenv("SIGNING_KEY_ALIAS")
                keyPassword System.getenv("SIGNING_KEY_PASSWORD")
            }
        }`,
  );
  // buildTypes の release の中の、最初の signingConfig だけを替える
  const types = gradle.indexOf("buildTypes {");
  const release = gradle.indexOf("release {", types);
  const line = gradle.indexOf("signingConfig signingConfigs.debug", release);
  if (types < 0 || release < 0 || line < 0) throw new Error("withReleaseSigning: buildTypes の release が見つかりません");
  return (
    gradle.slice(0, line) +
    'signingConfig System.getenv("SIGNING_STORE_FILE") ? signingConfigs.release : signingConfigs.debug' +
    gradle.slice(line + "signingConfig signingConfigs.debug".length)
  );
}

module.exports = function withReleaseSigning(config) {
  return withAppBuildGradle(config, (c) => {
    c.modResults.contents = patch(c.modResults.contents);
    return c;
  });
};
module.exports.patch = patch;
