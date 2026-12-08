package app.visor.mobile;

import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.provider.Settings;
import android.view.WindowManager;
import android.webkit.JavascriptInterface;
import android.webkit.WebView;
import androidx.activity.OnBackPressedCallback;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsCompat;
import androidx.core.view.WindowInsetsControllerCompat;
import androidx.core.content.FileProvider;
import com.getcapacitor.BridgeActivity;
import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.security.MessageDigest;
import java.util.regex.Pattern;

// Visor Android: o app web inteiro (dist/) no WebView do Capacitor.
// window.VisorNative: tela sempre acesa e tela cheia imersiva durante o controle remoto
// (o WebView nao tem Wake Lock nem requestFullscreen confiaveis), e a atualizacao do APK: baixa a versao nova do
// bucket privado do Supabase, confere o SHA-256 e abre o instalador do Android (um toque em Instalar).
public class MainActivity extends BridgeActivity {
    static final String UPDATES = "https://gyqnzjjvugrfpbnfjbrf.supabase.co/storage/v1/object/authenticated/desktop-updates/android/";
    static final Pattern VERSION = Pattern.compile("^\\d{1,6}\\.\\d{1,6}\\.\\d{1,6}$");
    static final Pattern SHA = Pattern.compile("^[a-f0-9]{64}$");
    volatile String downloading = null;

    @Override
    public void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        WebView web = getBridge().getWebView();
        web.addJavascriptInterface(new VisorNative(), "VisorNative");
        // Voltar: a pagina decide primeiro (window.__visorBack fecha painel/teclado ou encerra o controle remoto);
        // senao volta no historico das rotas (#/...) e, no inicio, sai do app.
        getOnBackPressedDispatcher().addCallback(this, new OnBackPressedCallback(true) {
            @Override
            public void handleOnBackPressed() {
                web.evaluateJavascript("(function(){try{return !!(window.__visorBack&&window.__visorBack())}catch(e){return false}})()", handled -> {
                    if ("true".equals(handled)) return;
                    if (web.canGoBack()) web.goBack();
                    else moveTaskToBack(true);
                });
            }
        });
    }

    class VisorNative {
        @JavascriptInterface
        public void keepAwake(boolean on) {
            runOnUiThread(() -> {
                if (on) getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
                else getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
            });
        }

        @JavascriptInterface
        public void immersive(boolean on) {
            runOnUiThread(() -> {
                WindowInsetsControllerCompat c = WindowCompat.getInsetsController(getWindow(), getWindow().getDecorView());
                if (on) {
                    c.setSystemBarsBehavior(WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE);
                    c.hide(WindowInsetsCompat.Type.systemBars());
                } else {
                    c.show(WindowInsetsCompat.Type.systemBars());
                }
            });
        }

        // Versao instalada (versionName = versao do package.json).
        @JavascriptInterface
        public String version() {
            try { return getPackageManager().getPackageInfo(getPackageName(), 0).versionName; }
            catch (Exception e) { return ""; }
        }

        // Baixa Visor-<versao>.apk em segundo plano e avisa a pagina por window.__visorApk(estado, versao).
        // Ja baixado e conferido: avisa 'ready' na hora.
        @JavascriptInterface
        public void downloadUpdate(String ver, String sha256, long size, String key, String token) {
            if (ver == null || !VERSION.matcher(ver).matches() || sha256 == null || !SHA.matcher(sha256).matches()
                || size <= 0 || size > 256L * 1024 * 1024 || ver.equals(downloading)) return;
            File dir = new File(getCacheDir(), "updates");
            File apk = new File(dir, "Visor-" + ver + ".apk");
            if (apk.length() == size && sha256.equals(hash(apk))) { notifyPage("ready", ver); return; }
            downloading = ver;
            new Thread(() -> {
                String state = "error";
                File part = new File(dir, "Visor-" + ver + ".part");
                try {
                    File[] old = dir.listFiles();
                    if (old != null) for (File f : old) f.delete();
                    dir.mkdirs();
                    HttpURLConnection c = (HttpURLConnection) new URL(UPDATES + "Visor-" + ver + ".apk").openConnection();
                    c.setInstanceFollowRedirects(false);
                    c.setConnectTimeout(20000); c.setReadTimeout(60000);
                    c.setRequestProperty("apikey", key);
                    c.setRequestProperty("Authorization", "Bearer " + token);
                    if (c.getResponseCode() != 200) throw new Exception("http " + c.getResponseCode());
                    MessageDigest md = MessageDigest.getInstance("SHA-256");
                    long total = 0;
                    try (InputStream in = c.getInputStream(); FileOutputStream out = new FileOutputStream(part)) {
                        byte[] buf = new byte[64 * 1024];
                        for (int n; (n = in.read(buf)) > 0; ) {
                            total += n;
                            if (total > size) throw new Exception("tamanho");
                            md.update(buf, 0, n); out.write(buf, 0, n);
                        }
                    }
                    if (total != size || !sha256.equals(hex(md.digest())) || !part.renameTo(apk)) throw new Exception("verificacao");
                    state = "ready";
                } catch (Exception e) {
                    part.delete();
                } finally {
                    downloading = null;
                }
                notifyPage(state, ver);
            }).start();
        }

        // Abre o instalador com o APK ja conferido. Sem a permissao "instalar apps desconhecidos", abre essa tela
        // primeiro e devolve 'permission' (ao voltar, um novo toque instala).
        @JavascriptInterface
        public String installUpdate(String ver) {
            if (ver == null || !VERSION.matcher(ver).matches()) return "error";
            File apk = new File(new File(getCacheDir(), "updates"), "Visor-" + ver + ".apk");
            if (!apk.isFile()) return "missing";
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && !getPackageManager().canRequestPackageInstalls()) {
                runOnUiThread(() -> startActivity(new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:" + getPackageName()))));
                return "permission";
            }
            Uri uri = FileProvider.getUriForFile(MainActivity.this, getPackageName() + ".fileprovider", apk);
            Intent i = new Intent(Intent.ACTION_VIEW).setDataAndType(uri, "application/vnd.android.package-archive")
                .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
            runOnUiThread(() -> startActivity(i));
            return "opened";
        }
    }

    void notifyPage(String state, String ver) {
        runOnUiThread(() -> getBridge().getWebView().evaluateJavascript(
            "window.__visorApk&&window.__visorApk('" + state + "','" + ver + "')", null));
    }

    static String hash(File f) {
        try (InputStream in = new java.io.FileInputStream(f)) {
            MessageDigest md = MessageDigest.getInstance("SHA-256");
            byte[] buf = new byte[64 * 1024];
            for (int n; (n = in.read(buf)) > 0; ) md.update(buf, 0, n);
            return hex(md.digest());
        } catch (Exception e) { return ""; }
    }

    static String hex(byte[] b) {
        StringBuilder sb = new StringBuilder();
        for (byte x : b) sb.append(String.format("%02x", x));
        return sb.toString();
    }
}
