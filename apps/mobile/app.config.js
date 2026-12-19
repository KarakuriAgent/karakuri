// app.json に、ビルドごとに変わる値を足す。versionCode は CI の実行番号（下がると上書きで入れられないため）
// google-services.json（通知に使う Firebase の設定）は、置いてあるときだけ使う。CI では GOOGLE_SERVICES_JSON から作る
const { existsSync } = require("node:fs");
const { join } = require("node:path");

module.exports = ({ config }) => {
  const firebase = join(__dirname, "google-services.json");
  return {
    ...config,
    android: {
      ...config.android,
      versionCode: Number(process.env.APP_VERSION_CODE ?? 1),
      ...(existsSync(firebase) ? { googleServicesFile: "./google-services.json" } : {}),
    },
  };
};
