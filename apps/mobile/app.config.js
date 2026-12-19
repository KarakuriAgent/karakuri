// app.json に、ビルドごとに変わる値を足す。versionCode は CI の実行番号（下がると上書きで入れられないため）
module.exports = ({ config }) => ({
  ...config,
  android: {
    ...config.android,
    versionCode: Number(process.env.APP_VERSION_CODE ?? 1),
  },
});
