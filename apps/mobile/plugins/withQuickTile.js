// クイック設定のタイル。押すとアプリを開き、メインの Bot の入力欄にカーソルを置く（app.karakuri.mobile:///?compose=…）。
// Expo には部品がないので、小さな TileService を Kotlin で足す
const fs = require("fs");
const path = require("path");
const { withAndroidManifest, withDangerousMod } = require("expo/config-plugins");

const SERVICE = ".KarakuriTileService";

const kotlin = (pkg) => `package ${pkg}

import android.annotation.SuppressLint
import android.app.PendingIntent
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.service.quicksettings.Tile
import android.service.quicksettings.TileService

class KarakuriTileService : TileService() {
  override fun onStartListening() {
    super.onStartListening()
    qsTile?.let {
      it.state = Tile.STATE_INACTIVE
      it.updateTile()
    }
  }

  override fun onClick() {
    super.onClick()
    if (isLocked) unlockAndRun { open() } else open()
  }

  @SuppressLint("StartActivityAndCollapseDeprecated")
  private fun open() {
    val uri = Uri.parse("app.karakuri.mobile:///?compose=" + System.currentTimeMillis())
    val intent = Intent(Intent.ACTION_VIEW, uri).apply {
      setPackage(packageName)
      addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)
    }
    if (Build.VERSION.SDK_INT >= 34) {
      val pi = PendingIntent.getActivity(this, 0, intent, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
      startActivityAndCollapse(pi)
    } else {
      @Suppress("DEPRECATION")
      startActivityAndCollapse(intent)
    }
  }
}
`;

// 吹き出しの形の白いアイコン（タイルは単色で描かれる）
const icon = `<vector xmlns:android="http://schemas.android.com/apk/res/android"
    android:width="24dp" android:height="24dp" android:viewportWidth="24" android:viewportHeight="24">
  <path android:fillColor="#FFFFFFFF"
      android:pathData="M4,4h16a2,2 0,0 1,2 2v10a2,2 0,0 1,-2 2H9l-5,4v-4H4a2,2 0,0 1,-2 -2V6a2,2 0,0 1,2 -2z"/>
</vector>
`;

function withTileManifest(config) {
  return withAndroidManifest(config, (c) => {
    const app = c.modResults.manifest.application[0];
    app.service = (app.service ?? []).filter((s) => s.$["android:name"] !== SERVICE);
    app.service.push({
      $: {
        "android:name": SERVICE,
        "android:exported": "true",
        "android:label": "karakuri",
        "android:icon": "@drawable/ic_karakuri_tile",
        "android:permission": "android.permission.BIND_QUICK_SETTINGS_TILE",
      },
      "intent-filter": [{ action: [{ $: { "android:name": "android.service.quicksettings.action.QS_TILE" } }] }],
    });
    return c;
  });
}

function withTileFiles(config) {
  return withDangerousMod(config, [
    "android",
    async (c) => {
      const pkg = c.android?.package;
      if (!pkg) throw new Error("withQuickTile: android.package がありません");
      const main = path.join(c.modRequest.platformProjectRoot, "app", "src", "main");
      const dir = path.join(main, "java", ...pkg.split("."));
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, "KarakuriTileService.kt"), kotlin(pkg));
      const drawable = path.join(main, "res", "drawable");
      fs.mkdirSync(drawable, { recursive: true });
      fs.writeFileSync(path.join(drawable, "ic_karakuri_tile.xml"), icon);
      return c;
    },
  ]);
}

module.exports = function withQuickTile(config) {
  return withTileFiles(withTileManifest(config));
};
