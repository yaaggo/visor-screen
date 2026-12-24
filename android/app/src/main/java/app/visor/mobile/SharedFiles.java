package app.visor.mobile;

import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Context;
import android.content.Intent;
import android.database.Cursor;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.os.StatFs;
import android.provider.MediaStore;
import android.provider.OpenableColumns;
import android.util.Base64;
import androidx.core.content.FileProvider;
import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.atomic.AtomicInteger;
import org.json.JSONArray;
import org.json.JSONObject;

// Arquivos do controle remoto. Do PC: gravados em partes em Downloads/Visor, invisiveis para outros apps ate completar.
// Para o PC: o que chega por "Compartilhar com o Visor", lido em partes sem copiar o arquivo inteiro para a memoria.
class SharedFiles {
    static class Out { Uri uri; File file; OutputStream stream; }
    static class In { Uri uri; File copy; String name; long size; InputStream stream; long at; }

    final Context context;
    final Map<String, Out> outs = new ConcurrentHashMap<>();
    final AtomicInteger next = new AtomicInteger();
    List<In> ins = new ArrayList<>();
    String text = "";
    boolean pending = false;

    SharedFiles(Context context) { this.context = context; }

    // ---------- PC -> celular ----------

    String open(String name, String type, long size) {
        Out out = new Out();
        try {
            if (new StatFs(Environment.getDataDirectory().getPath()).getAvailableBytes() < size + 50_000_000L) return "";
            if (Build.VERSION.SDK_INT >= 29) {
                ContentValues v = new ContentValues();
                v.put(MediaStore.Downloads.DISPLAY_NAME, name);
                v.put(MediaStore.Downloads.MIME_TYPE, type);
                v.put(MediaStore.Downloads.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS + "/Visor");
                v.put(MediaStore.Downloads.IS_PENDING, 1);
                out.uri = context.getContentResolver().insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, v);
                out.stream = context.getContentResolver().openOutputStream(out.uri);
            } else {
                // Antes do Android 10 a pasta publica exigia permissao de armazenamento: fica na pasta do app.
                File dir = context.getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS);
                String safe = name.replaceAll("[/\\\\]", "_");
                out.file = new File(dir, safe);
                for (int n = 2; out.file.exists(); n++) out.file = new File(dir, n + " " + safe);
                out.stream = new FileOutputStream(out.file);
                out.uri = FileProvider.getUriForFile(context, context.getPackageName() + ".fileprovider", out.file);
            }
        } catch (Exception e) {
            discard(out);
            return "";
        }
        String id = "f" + next.incrementAndGet();
        outs.put(id, out);
        return id;
    }

    boolean write(String id, byte[] data) {
        Out out = outs.get(id);
        if (out == null) return false;
        try { out.stream.write(data); return true; } catch (Exception e) { return false; }
    }

    String close(String id) {
        Out out = outs.remove(id);
        if (out == null) return "";
        try {
            out.stream.close();
            if (out.file == null) {
                ContentValues v = new ContentValues();
                v.put(MediaStore.Downloads.IS_PENDING, 0);
                context.getContentResolver().update(out.uri, v, null, null);
            }
            return out.uri.toString();
        } catch (Exception e) {
            discard(out);
            return "";
        }
    }

    void abort(String id) { Out out = outs.remove(id); if (out != null) discard(out); }

    void discard(Out out) {
        try { if (out.stream != null) out.stream.close(); } catch (Exception e) { /* ja fechado */ }
        try {
            if (out.file != null) out.file.delete();
            else if (out.uri != null) context.getContentResolver().delete(out.uri, null, null);
        } catch (Exception e) { /* ja apagado */ }
    }

    // ---------- celular -> PC ("Compartilhar") ----------

    synchronized boolean receive(Intent intent) {
        String action = intent == null ? null : intent.getAction();
        boolean many = Intent.ACTION_SEND_MULTIPLE.equals(action);
        if (!many && !Intent.ACTION_SEND.equals(action)) return false;
        List<Uri> uris = new ArrayList<>();
        try {
            if (many) {
                List<Uri> list = intent.getParcelableArrayListExtra(Intent.EXTRA_STREAM);
                if (list != null) uris.addAll(list);
            } else {
                Uri one = intent.getParcelableExtra(Intent.EXTRA_STREAM);
                if (one != null) uris.add(one);
            }
        } catch (Exception e) { return false; }
        for (In old : ins) closeIn(old);
        ins = new ArrayList<>();
        for (Uri uri : uris) {
            // So content://: um file:// de outro app poderia apontar para os arquivos internos do proprio Visor.
            if (uri == null || !ContentResolver.SCHEME_CONTENT.equals(uri.getScheme())
                || (context.getPackageName() + ".fileprovider").equals(uri.getAuthority())) continue;
            In in = describe(uri);
            if (in != null) ins.add(in);
        }
        CharSequence said = intent.getCharSequenceExtra(Intent.EXTRA_TEXT);
        text = said == null ? "" : said.toString();
        pending = !ins.isEmpty() || !text.isEmpty();
        return pending;
    }

    In describe(Uri uri) {
        In in = new In();
        in.uri = uri; in.name = "arquivo"; in.size = -1;
        try (Cursor c = context.getContentResolver().query(uri, null, null, null, null)) {
            if (c != null && c.moveToFirst()) {
                int n = c.getColumnIndex(OpenableColumns.DISPLAY_NAME), s = c.getColumnIndex(OpenableColumns.SIZE);
                if (n >= 0 && c.getString(n) != null) in.name = c.getString(n);
                if (s >= 0 && !c.isNull(s)) in.size = c.getLong(s);
            }
        } catch (Exception e) { /* o tamanho sai da copia abaixo */ }
        if (in.size >= 0) return in;
        // Origem que nao diz o tamanho (alguns apps de nuvem): copia para o cache e mede.
        try {
            File dir = new File(context.getCacheDir(), "shared");
            dir.mkdirs();
            in.copy = File.createTempFile("in", null, dir);
            in.copy.deleteOnExit();
            try (InputStream from = context.getContentResolver().openInputStream(uri); FileOutputStream to = new FileOutputStream(in.copy)) {
                byte[] buf = new byte[64 * 1024];
                for (int n; (n = from.read(buf)) > 0; ) to.write(buf, 0, n);
            }
            in.size = in.copy.length();
            return in;
        } catch (Exception e) { closeIn(in); return null; }
    }

    synchronized String takeList() {
        if (!pending) return "";
        pending = false;
        try {
            JSONArray list = new JSONArray();
            for (In in : ins) list.put(new JSONObject().put("name", in.name).put("size", in.size));
            return new JSONObject().put("text", text).put("files", list).toString();
        } catch (Exception e) { return ""; }
    }

    // Leitura em sequencia pelo mesmo stream; voltar atras (reconexao) abre de novo.
    synchronized String read(int index, long at, int length) {
        if (index < 0 || index >= ins.size() || length <= 0 || length > 1024 * 1024) return "";
        In in = ins.get(index);
        try {
            if (in.stream == null || in.at > at) {
                if (in.stream != null) in.stream.close();
                in.stream = in.copy != null ? new java.io.FileInputStream(in.copy) : context.getContentResolver().openInputStream(in.uri);
                in.at = 0;
            }
            while (in.at < at) { long n = in.stream.skip(at - in.at); if (n <= 0) return ""; in.at += n; }
            byte[] buf = new byte[length];
            int got = 0;
            for (int n; got < length && (n = in.stream.read(buf, got, length - got)) > 0; ) got += n;
            in.at += got;
            return Base64.encodeToString(buf, 0, got, Base64.NO_WRAP);
        } catch (Exception e) { return ""; }
    }

    void closeIn(In in) {
        try { if (in.stream != null) in.stream.close(); } catch (Exception e) { /* ja fechado */ }
        if (in.copy != null) in.copy.delete();
    }
}
