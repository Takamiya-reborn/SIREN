package io.github.siren.viewer;

import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Build;

import androidx.core.content.FileProvider;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;

/**
 * 应用自更新插件：版本读取与 Release APK 下载在主进程完成，安装分流到
 * ShizukuFile.installUpdate（shell uid 静默）或 installSystem（系统安装器确认）。
 * 下载走原生层而非 WebView fetch：Release 资产重定向到 objects.githubusercontent.com，
 * CORS 不保证，且流式落盘顺带解决大文件内存与进度上报。
 */
@CapacitorPlugin(name = "SirenUpdate")
public class SirenUpdatePlugin extends Plugin {

    /** 进度上报步长：字节流每前进这么多通知一次 JS（APK 十几 MB，约几十次） */
    private static final int PROGRESS_STEP = 256 * 1024;

    @PluginMethod
    public void getVersion(PluginCall call) {
        try {
            PackageInfo pi = getContext().getPackageManager()
                .getPackageInfo(getContext().getPackageName(), 0);
            JSObject out = new JSObject();
            out.put("versionName", pi.versionName);
            out.put("versionCode", pi.versionCode);
            call.resolve(out);
        } catch (PackageManager.NameNotFoundException e) {
            call.reject("package-not-found");
        }
    }

    /** 流式下载更新 APK 到应用专属外部目录（shell uid 可读，供静默安装），progress 事件报进度 */
    @PluginMethod
    public void download(final PluginCall call) {
        String url = call.getString("url");
        if (url == null) {
            call.reject("missing-url");
            return;
        }
        // JS number 经桥反序列化是 Double/Long 不定，opt + Number 收窄（ShizukuFilePlugin 同款写法）
        Object sizeObj = call.getData().opt("expectedSize");
        final long expectedSize = sizeObj instanceof Number ? ((Number) sizeObj).longValue() : -1;
        new Thread(() -> {
            File dir = getContext().getExternalFilesDir("update");
            if (dir == null) {
                call.reject("external-storage-unavailable");
                return;
            }
            File target = new File(dir, "SIREN-update.apk");
            if (target.exists() && !target.delete()) {
                call.reject("stale-apk-locked");
                return;
            }
            try {
                HttpURLConnection conn = (HttpURLConnection) new URL(url).openConnection();
                conn.setInstanceFollowRedirects(true);
                conn.setConnectTimeout(15000);
                conn.setReadTimeout(30000);
                int status = conn.getResponseCode();
                if (status != 200) {
                    conn.disconnect();
                    call.reject("http-" + status);
                    return;
                }
                long total = conn.getContentLength();
                try (InputStream is = conn.getInputStream();
                     FileOutputStream fos = new FileOutputStream(target)) {
                    byte[] buf = new byte[16384];
                    long received = 0;
                    long lastNotified = 0;
                    for (int n; (n = is.read(buf)) > 0; ) {
                        fos.write(buf, 0, n);
                        received += n;
                        if (received - lastNotified >= PROGRESS_STEP) {
                            lastNotified = received;
                            notifyProgress(received, total);
                        }
                    }
                }
                conn.disconnect();
                if (expectedSize > 0 && target.length() != expectedSize) {
                    target.delete();
                    call.reject("size-mismatch");
                    return;
                }
                JSObject out = new JSObject();
                out.put("path", target.getAbsolutePath());
                out.put("size", target.length());
                call.resolve(out);
            } catch (IOException e) {
                target.delete();
                call.reject("download-failed", e.getMessage(), e);
            }
        }, "siren-update-download").start();
    }

    private void notifyProgress(long received, long total) {
        JSObject data = new JSObject();
        data.put("received", received);
        data.put("total", total);
        data.put("percent", total > 0 ? (int) (received * 100 / total) : null);
        notifyListeners("progress", data);
    }

    /** 系统安装器兜底：未授予「安装未知应用」时跳系统设置页，已授权拉起安装确认 */
    @PluginMethod
    public void installSystem(PluginCall call) {
        String path = call.getString("path");
        if (path == null) {
            call.reject("missing-path");
            return;
        }
        File apk = new File(path);
        if (!apk.exists()) {
            call.reject("apk-not-found");
            return;
        }
        // canRequestPackageInstalls 与对应设置页是 API 26 引入；minSdk 24 上低版本设备
        // 不存在未知来源 per-app 授权，直接拉起安装 intent
        if (Build.VERSION.SDK_INT >= 26
            && !getContext().getPackageManager().canRequestPackageInstalls()) {
            try {
                Intent settings = new Intent(
                    android.provider.Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                    Uri.parse("package:" + getContext().getPackageName()));
                settings.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                getContext().startActivity(settings);
            } catch (ActivityNotFoundException ignored) {
                // 个别 ROM 裁掉了该设置页，落回安装 intent 让系统自行报错
            }
            JSObject out = new JSObject();
            out.put("granted", false);
            call.resolve(out);
            return;
        }
        Uri uri = FileProvider.getUriForFile(getContext(),
            getContext().getPackageName() + ".fileprovider", apk);
        Intent intent = new Intent(Intent.ACTION_VIEW);
        intent.setDataAndType(uri, "application/vnd.android.package-archive");
        intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION
            | Intent.FLAG_ACTIVITY_NEW_TASK);
        try {
            getContext().startActivity(intent);
        } catch (ActivityNotFoundException e) {
            call.reject("no-installer");
            return;
        }
        JSObject out = new JSObject();
        out.put("granted", true);
        call.resolve(out);
    }
}
