package app.visor.mobile;

import android.Manifest;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ActivityInfo;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.provider.Settings;
import android.util.Base64;
import android.view.WindowManager;
import android.view.inputmethod.InputMethodManager;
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
import java.net.DatagramPacket;
import java.net.DatagramSocket;
import java.net.HttpURLConnection;
import java.net.InetAddress;
import java.net.InterfaceAddress;
import java.net.NetworkInterface;
import java.net.URL;
import java.security.MessageDigest;
import java.util.Collections;
import java.util.HashSet;
import java.util.Set;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.regex.Pattern;

// Visor Android: o app web inteiro (dist/) no WebView do Capacitor.
// window.VisorNative: tela sempre acesa e tela cheia imersiva durante o controle remoto
// (o WebView nao tem Wake Lock nem requestFullscreen confiaveis), e a atualizacao do APK: baixa a versao nova do
// bucket privado do Supabase, confere o SHA-256 e abre o instalador do Android (um toque em Instalar).
// Para o controle remoto tambem: arquivos (SharedFiles), area de transferencia, teclado, girar e ligar o PC pela rede.
public class MainActivity extends BridgeActivity {
    static final String UPDATES = "https://gyqnzjjvugrfpbnfjbrf.supabase.co/storage/v1/object/authenticated/desktop-updates/android/";
    static final Pattern VERSION = Pattern.compile("^\\d{1,6}\\.\\d{1,6}\\.\\d{1,6}$");
    static final Pattern SHA = Pattern.compile("^[a-f0-9]{64}$");
    volatile String downloading = null;
    SharedFiles files;
    boolean askedNotify = false;

    @Override
    public void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        files = new SharedFiles(getApplicationContext());
        // Recriada pelo sistema: o compartilhamento antigo ja foi tratado.
        if (savedInstanceState == null) files.receive(getIntent());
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

    // "Compartilhar > Visor" com o app ja aberto.
    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        if (files == null) return; // o Capacitor chama isto dentro do onCreate; la o intent e tratado logo depois
        if (files.receive(intent)) getBridge().getWebView().evaluateJavascript("window.__visorShared&&window.__visorShared()", null);
    }

    @Override
    public void onDestroy() {
        TransferService.stop(this);
        super.onDestroy();
    }

    class VisorNative {
        // ---------- arquivos (Downloads/Visor); id vazio ou false = falhou ----------
        @JavascriptInterface
        public String fileOpen(String name, String type, double size) { return files.open(name, type, (long) size); }
        @JavascriptInterface
        public boolean fileWrite(String id, String data) { return files.write(id, Base64.decode(data, Base64.DEFAULT)); }
        @JavascriptInterface
        public String fileClose(String id) { return files.close(id); }
        @JavascriptInterface
        public void fileAbort(String id) { files.abort(id); }
        @JavascriptInterface
        public void fileView(String uri, String type) {
            launch(new Intent(Intent.ACTION_VIEW).setDataAndType(Uri.parse(uri), type));
        }
        @JavascriptInterface
        public void fileShare(String uri, String type) {
            Intent i = new Intent(Intent.ACTION_SEND).setType(type).putExtra(Intent.EXTRA_STREAM, Uri.parse(uri));
            i.setClipData(ClipData.newRawUri("", Uri.parse(uri)));
            launch(Intent.createChooser(i.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION), null));
        }
        // O que chegou por "Compartilhar": {"text":"","files":[{"name","size"}]} uma vez so, ou vazio.
        @JavascriptInterface
        public String sharedList() { return files.takeList(); }
        @JavascriptInterface
        public String sharedRead(int index, double at, int length) { return files.read(index, (long) at, length); }

        // Notificacao com o andamento; mantem o app vivo com outro na frente. count 0 = terminou.
        @JavascriptInterface
        public void transfer(int count, int percent) {
            runOnUiThread(() -> {
                if (count <= 0) { TransferService.stop(MainActivity.this); return; }
                if (Build.VERSION.SDK_INT >= 33 && !askedNotify && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
                    askedNotify = true;
                    requestPermissions(new String[] { Manifest.permission.POST_NOTIFICATIONS }, 71);
                }
                TransferService.show(MainActivity.this, count, percent);
            });
        }

        // ---------- area de transferencia, teclado, tela ----------
        @JavascriptInterface
        public String clipboardGet() {
            String[] out = { "" };
            CountDownLatch done = new CountDownLatch(1);
            runOnUiThread(() -> {
                try {
                    ClipData clip = ((ClipboardManager) getSystemService(Context.CLIPBOARD_SERVICE)).getPrimaryClip();
                    if (clip != null && clip.getItemCount() > 0) {
                        CharSequence text = clip.getItemAt(0).coerceToText(MainActivity.this);
                        if (text != null) out[0] = text.toString();
                    }
                } catch (Exception e) { /* sem acesso agora */ }
                done.countDown();
            });
            try { done.await(2, TimeUnit.SECONDS); } catch (InterruptedException e) { /* devolve vazio */ }
            return out[0];
        }
        @JavascriptInterface
        public void clipboardSet(String text) {
            runOnUiThread(() -> ((ClipboardManager) getSystemService(Context.CLIPBOARD_SERVICE)).setPrimaryClip(ClipData.newPlainText("Visor", text)));
        }
        @JavascriptInterface
        public void keyboard() {
            runOnUiThread(() -> {
                WebView web = getBridge().getWebView();
                web.requestFocus();
                ((InputMethodManager) getSystemService(Context.INPUT_METHOD_SERVICE)).showSoftInput(web, 0);
            });
        }
        @JavascriptInterface
        public void landscape(boolean on) {
            runOnUiThread(() -> setRequestedOrientation(on ? ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE : ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED));
        }

        // Liga o PC pela rede local (Wake-on-LAN): "aa:bb:cc:dd:ee:ff,..." por broadcast em todas as redes do celular.
        @JavascriptInterface
        public void wake(String macs) {
            new Thread(() -> {
                try (DatagramSocket socket = new DatagramSocket()) {
                    socket.setBroadcast(true);
                    Set<InetAddress> to = new HashSet<>();
                    to.add(InetAddress.getByName("255.255.255.255"));
                    for (NetworkInterface n : Collections.list(NetworkInterface.getNetworkInterfaces()))
                        for (InterfaceAddress a : n.getInterfaceAddresses()) if (a.getBroadcast() != null) to.add(a.getBroadcast());
                    for (String mac : macs.split(",")) {
                        if (!mac.matches("([0-9a-fA-F]{2}:){5}[0-9a-fA-F]{2}")) continue;
                        byte[] packet = new byte[102];
                        for (int i = 0; i < 6; i++) packet[i] = (byte) 0xFF;
                        String[] hex = mac.split(":");
                        for (int i = 6; i < packet.length; i++) packet[i] = (byte) Integer.parseInt(hex[i % 6], 16);
                        for (int turn = 0; turn < 3; turn++)
                            for (InetAddress a : to)
                                try { socket.send(new DatagramPacket(packet, packet.length, a, 9)); } catch (Exception e) { /* rede sem broadcast */ }
                    }
                } catch (Exception e) { /* sem rede */ }
            }).start();
        }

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

    void launch(Intent intent) {
        runOnUiThread(() -> {
            try { startActivity(intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)); } catch (Exception e) { /* nenhum app abre este tipo */ }
        });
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
