package com.moex.cointegration.service;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import jakarta.annotation.PreDestroy;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.SpringApplication;
import org.springframework.boot.context.event.ApplicationReadyEvent;
import org.springframework.context.ApplicationContext;
import org.springframework.context.event.EventListener;
import org.springframework.stereotype.Service;

import java.io.IOException;
import java.io.InputStream;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.nio.file.FileVisitResult;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.SimpleFileVisitor;
import java.nio.file.StandardCopyOption;
import java.nio.file.attribute.BasicFileAttributes;
import java.security.KeyFactory;
import java.security.MessageDigest;
import java.security.PublicKey;
import java.security.Signature;
import java.security.spec.X509EncodedKeySpec;
import java.time.Duration;
import java.time.LocalDateTime;
import java.time.format.DateTimeFormatter;
import java.util.ArrayList;
import java.util.Base64;
import java.util.HexFormat;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.zip.ZipEntry;
import java.util.zip.ZipInputStream;

/**
 * Update check for the installed desktop application on macOS and Windows.
 * The release manifest is downloaded once, when the application starts.
 * A package is installed only after the user presses «Обновить приложение»,
 * and only if its checksum and Ed25519 signature match the signed manifest.
 */
@Service
public class DesktopUpdateService {

    private static final Logger log = LoggerFactory.getLogger(DesktopUpdateService.class);
    private static final long MAX_PACKAGE_BYTES = 1_500_000_000L;

    private final ObjectMapper mapper;
    private final ApplicationContext context;
    private final boolean desktop;
    private final String currentVersion;
    private final String manifestUrl;
    private final Path installRoot;
    private final Path dataDir;
    private final String publicKeyText;
    private final HttpClient http = HttpClient.newBuilder()
            .connectTimeout(Duration.ofSeconds(8))
            .followRedirects(HttpClient.Redirect.NORMAL)
            .build();
    private final ExecutorService worker = Executors.newSingleThreadExecutor(r -> {
        Thread t = new Thread(r, "desktop-update");
        t.setDaemon(true);
        return t;
    });
    private final AtomicBoolean checked = new AtomicBoolean();
    private final AtomicBoolean installing = new AtomicBoolean();
    private final String launchId = java.util.UUID.randomUUID().toString();

    private volatile Map<String, Object> status = baseStatus("idle", "");
    private volatile Candidate candidate;

    record Candidate(String version, List<String> notes, String url, String sha256, String signature) {
    }

    public DesktopUpdateService(
            ObjectMapper mapper,
            ApplicationContext context,
            @Value("${trinity.desktop.enabled:false}") boolean desktop,
            @Value("${trinity.version:1.0.0}") String currentVersion,
            @Value("${trinity.desktop.update-url:}") String manifestUrl,
            @Value("${trinity.desktop.install-root:}") String installRoot,
            @Value("${trinity.desktop.data-dir:}") String dataDir,
            @Value("${trinity.desktop.update-public-key:}") String publicKeyText
    ) {
        this.mapper = mapper;
        this.context = context;
        this.desktop = desktop;
        this.currentVersion = currentVersion == null || currentVersion.isBlank() ? "1.0.0" : currentVersion.trim();
        this.manifestUrl = manifestUrl == null ? "" : manifestUrl.trim();
        this.installRoot = installRoot == null || installRoot.isBlank() ? null : Path.of(installRoot).toAbsolutePath();
        this.dataDir = dataDir == null || dataDir.isBlank()
                ? Path.of("").toAbsolutePath()
                : Path.of(dataDir).toAbsolutePath();
        this.publicKeyText = publicKeyText == null || publicKeyText.isBlank() ? readBundledPublicKey() : publicKeyText.trim();
    }

    private static String readBundledPublicKey() {
        try (InputStream in = DesktopUpdateService.class.getResourceAsStream("/desktop/update-public-key.txt")) {
            if (in == null) {
                return "";
            }
            return new String(in.readAllBytes(), StandardCharsets.UTF_8).trim();
        } catch (IOException ex) {
            return "";
        }
    }

    /** One remote check per application launch. Later page loads only read this result. */
    @EventListener(ApplicationReadyEvent.class)
    public void checkAtStartup() {
        if (!desktop || !checked.compareAndSet(false, true)) {
            return;
        }
        if (manifestUrl.isBlank() || publicKeyText.isBlank()) {
            status = baseStatus("no-source", "");
            return;
        }
        status = baseStatus("checking", "");
        worker.execute(this::checkNow);
    }

    void checkNow() {
        try {
            byte[] manifest = download(manifestUrl, 2_000_000L);
            byte[] signature = download(manifestUrl + ".sig", 16_000L);
            if (!verifySignature(manifest, new String(signature, StandardCharsets.UTF_8).trim())) {
                log.warn("desktop update: manifest signature rejected");
                status = baseStatus("rejected", "");
                return;
            }
            JsonNode root = mapper.readTree(manifest);
            String version = root.path("version").asText("").trim();
            if (version.isEmpty() || compareVersions(version, currentVersion) <= 0) {
                status = baseStatus("current", "");
                return;
            }
            JsonNode platform = root.path("platforms").path(platformKey());
            String url = platform.path("url").asText("").trim();
            String sha = platform.path("sha256").asText("").trim().toLowerCase(Locale.ROOT);
            String pkgSig = platform.path("signature").asText("").trim();
            if (url.isEmpty() || sha.isEmpty() || pkgSig.isEmpty() || !allowedUrl(url)) {
                status = baseStatus("current", "");
                return;
            }
            List<String> notes = new ArrayList<>();
            for (JsonNode note : root.path("notes")) {
                String text = note.asText("").trim();
                if (!text.isEmpty() && notes.size() < 8) {
                    notes.add(text);
                }
            }
            candidate = new Candidate(version, List.copyOf(notes), url, sha, pkgSig);
            Map<String, Object> next = baseStatus("available", "");
            next.put("available", true);
            next.put("latestVersion", version);
            next.put("notes", notes);
            next.put("canInstall", installRoot != null && Files.isDirectory(installRoot));
            status = next;
        } catch (Exception ex) {
            // No connection to the update server: the installed version keeps running without a message.
            log.info("desktop update: check skipped ({})", ex.toString());
            status = baseStatus("unreachable", "");
        }
    }

    public Map<String, Object> status() {
        Map<String, Object> copy = new LinkedHashMap<>(status);
        copy.put("desktop", desktop);
        copy.put("currentVersion", currentVersion);
        copy.put("installing", installing.get());
        copy.put("launchId", launchId);
        return copy;
    }

    public Map<String, Object> install() {
        Map<String, Object> out = new LinkedHashMap<>();
        Candidate c = candidate;
        if (!desktop || c == null || !Boolean.TRUE.equals(status.get("available"))) {
            out.put("started", false);
            out.put("message", "Доступного обновления сейчас нет.");
            return out;
        }
        if (installRoot == null || !Files.isDirectory(installRoot)) {
            out.put("started", false);
            out.put("message", "Не найдена папка установленного приложения. Обновление не запущено.");
            return out;
        }
        Path parent = installRoot.getParent();
        if (parent == null || !Files.isWritable(parent)) {
            out.put("started", false);
            out.put("message", "Нет прав на замену файлов приложения в папке установки. Обновление не запущено, текущая версия продолжает работать.");
            return out;
        }
        if (!installing.compareAndSet(false, true)) {
            out.put("started", true);
            out.put("message", "Обновление уже загружается.");
            return out;
        }
        Map<String, Object> next = new LinkedHashMap<>(status);
        next.put("phase", "downloading");
        next.put("message", "Загружаем обновление…");
        status = next;
        worker.execute(() -> apply(c));
        out.put("started", true);
        out.put("message", "Загружаем обновление…");
        return out;
    }

    private void apply(Candidate c) {
        Path work = dataDir.resolve("updates").resolve(c.version());
        try {
            deleteTree(work);
            Files.createDirectories(work);
            Path archive = work.resolve("package.zip");
            downloadTo(c.url(), archive);
            byte[] digest = sha256(archive);
            if (!HexFormat.of().formatHex(digest).equalsIgnoreCase(c.sha256())) {
                throw new IOException("контрольная сумма пакета не совпала");
            }
            if (!verifySignature(Files.readAllBytes(archive), c.signature())) {
                throw new IOException("подпись пакета не совпала");
            }
            setPhase("installing", "Проверяем пакет и сохраняем данные…");
            backupData();
            Path unpacked = work.resolve("unpacked");
            Files.createDirectories(unpacked);
            if (isMac()) {
                Process p = new ProcessBuilder("/usr/bin/ditto", "-x", "-k", archive.toString(), unpacked.toString())
                        .redirectErrorStream(true).start();
                if (p.waitFor() != 0) {
                    throw new IOException("не удалось распаковать пакет");
                }
            } else {
                unzip(archive, unpacked);
            }
            Path replacement = findReplacement(unpacked);
            if (replacement == null) {
                throw new IOException("в пакете нет приложения TRINITY");
            }
            Path script = writeReplaceScript(work, replacement);
            startDetached(script);
            setPhase("restarting", "Обновление проверено. Приложение перезапустится в новой версии.");
            Thread shutdown = new Thread(() -> {
                try {
                    Thread.sleep(1500);
                } catch (InterruptedException ignored) {
                    Thread.currentThread().interrupt();
                }
                int code = SpringApplication.exit(context, () -> 0);
                System.exit(code);
            }, "desktop-update-exit");
            shutdown.setDaemon(false);
            shutdown.start();
        } catch (Exception ex) {
            log.warn("desktop update failed: {}", ex.toString());
            installing.set(false);
            Map<String, Object> next = new LinkedHashMap<>(status);
            next.put("phase", "failed");
            next.put("message", "Обновление не установлено: " + ex.getMessage()
                    + ". Текущая версия продолжает работать.");
            status = next;
        }
    }

    private void setPhase(String phase, String message) {
        Map<String, Object> next = new LinkedHashMap<>(status);
        next.put("phase", phase);
        next.put("message", message);
        status = next;
    }

    /** Copy journals and paper state before the application is replaced. */
    private void backupData() throws IOException {
        String stamp = LocalDateTime.now().format(DateTimeFormatter.ofPattern("yyyyMMdd-HHmmss"));
        Path backup = dataDir.resolve("backups").resolve("before-update-" + stamp);
        for (String name : List.of("data", "research-corpus")) {
            Path src = dataDir.resolve(name);
            if (Files.isDirectory(src)) {
                copyTree(src, backup.resolve(name));
            }
        }
        Path local = dataDir.resolve("application-local.yml");
        if (Files.isRegularFile(local)) {
            Files.createDirectories(backup);
            Files.copy(local, backup.resolve("application-local.yml"), StandardCopyOption.REPLACE_EXISTING);
        }
    }

    private Path findReplacement(Path unpacked) throws IOException {
        String expected = installRoot.getFileName().toString();
        try (var stream = Files.walk(unpacked, 3)) {
            return stream
                    .filter(Files::isDirectory)
                    .filter(p -> p.getFileName().toString().equals(expected))
                    .filter(p -> Files.isDirectory(p.resolve(isMac() ? "Contents" : "app")))
                    .findFirst()
                    .orElse(null);
        }
    }

    private Path writeReplaceScript(Path work, Path replacement) throws IOException {
        long pid = ProcessHandle.current().pid();
        long parentPid = 0;
        try {
            parentPid = Long.parseLong(context.getEnvironment().getProperty("trinity.desktop.parent-pid", "0"));
        } catch (NumberFormatException ignored) {
            parentPid = 0;
        }
        Path old = installRoot.resolveSibling(installRoot.getFileName() + ".previous");
        if (isMac()) {
            Path script = work.resolve("apply-update.sh");
            String body = """
                    #!/bin/bash
                    PID=%d
                    PARENT=%d
                    ROOT=%s
                    NEW=%s
                    OLD=%s
                    export TRINITY_DATA_DIR=%s
                    export TRINITY_DESKTOP_UPDATE_URL=%s
                    while kill -0 "$PID" 2>/dev/null; do sleep 1; done
                    if [ "$PARENT" -gt 0 ]; then
                      for _ in $(seq 1 30); do
                        kill -0 "$PARENT" 2>/dev/null || break
                        sleep 1
                      done
                    fi
                    sleep 2
                    rm -rf "$OLD"
                    if [ -e "$ROOT" ]; then mv "$ROOT" "$OLD" || exit 1; fi
                    if ! /usr/bin/ditto "$NEW" "$ROOT"; then
                      rm -rf "$ROOT"
                      if [ -e "$OLD" ]; then mv "$OLD" "$ROOT"; fi
                      "$ROOT/Contents/MacOS/TRINITY" >/dev/null 2>&1 &
                      exit 1
                    fi
                    xattr -dr com.apple.quarantine "$ROOT" 2>/dev/null || true
                    "$ROOT/Contents/MacOS/TRINITY" >/dev/null 2>&1 &
                    """.formatted(pid, parentPid, q(installRoot), q(replacement), q(old), q(dataDir), qText(manifestUrl));
            Files.writeString(script, body);
            script.toFile().setExecutable(true);
            return script;
        }
        Path script = work.resolve("apply-update.ps1");
        String launcher = installRoot.resolve(installRoot.getFileName() + ".exe").toString();
        String body = """
                $pidToWait = %d
                $parentToWait = %d
                $root = %s
                $new = %s
                $old = %s
                $launcher = %s
                $env:TRINITY_DATA_DIR = %s
                $env:TRINITY_DESKTOP_UPDATE_URL = %s
                while (Get-Process -Id $pidToWait -ErrorAction SilentlyContinue) { Start-Sleep -Seconds 1 }
                if ($parentToWait -gt 0) {
                  for ($i = 0; $i -lt 30; $i++) {
                    if (-not (Get-Process -Id $parentToWait -ErrorAction SilentlyContinue)) { break }
                    Start-Sleep -Seconds 1
                  }
                }
                Start-Sleep -Seconds 2
                if (Test-Path $old) { Remove-Item -Recurse -Force $old }
                if (Test-Path $root) { Move-Item $root $old }
                try {
                  Copy-Item -Recurse -Force $new $root
                } catch {
                  if (Test-Path $root) { Remove-Item -Recurse -Force $root }
                  if (Test-Path $old) { Move-Item $old $root }
                }
                if (Test-Path $launcher) { Start-Process $launcher }
                """.formatted(pid, parentPid, ps(installRoot), ps(replacement), ps(old), ps(Path.of(launcher)), ps(dataDir), psText(manifestUrl));
        Files.writeString(script, body, StandardCharsets.UTF_8);
        return script;
    }

    private void startDetached(Path script) throws IOException {
        ProcessBuilder pb;
        if (isMac()) {
            pb = new ProcessBuilder("/bin/bash", script.toString());
        } else {
            pb = new ProcessBuilder("powershell", "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", script.toString());
        }
        pb.directory(script.getParent().toFile());
        pb.redirectOutput(script.getParent().resolve("apply-update.log").toFile());
        pb.redirectErrorStream(true);
        pb.start();
    }

    private static String q(Path p) {
        return "'" + p.toString().replace("'", "'\\''") + "'";
    }

    private static String ps(Path p) {
        return psText(p.toString());
    }

    private static String qText(String text) {
        return "'" + (text == null ? "" : text).replace("'", "'\\''") + "'";
    }

    private static String psText(String text) {
        return "'" + (text == null ? "" : text).replace("'", "''") + "'";
    }

    static String platformKey() {
        String os = System.getProperty("os.name", "").toLowerCase(Locale.ROOT);
        String arch = System.getProperty("os.arch", "").toLowerCase(Locale.ROOT);
        String cpu = arch.contains("aarch64") || arch.contains("arm64") ? "aarch64" : "x86_64";
        if (os.contains("mac")) {
            return "macos-" + cpu;
        }
        if (os.contains("win")) {
            return "windows-" + cpu;
        }
        return "other-" + cpu;
    }

    static boolean isMac() {
        return System.getProperty("os.name", "").toLowerCase(Locale.ROOT).contains("mac");
    }

    static int compareVersions(String a, String b) {
        String[] left = a.replaceAll("[^0-9.].*$", "").split("\\.");
        String[] right = b.replaceAll("[^0-9.].*$", "").split("\\.");
        int n = Math.max(left.length, right.length);
        for (int i = 0; i < n; i++) {
            int x = i < left.length ? parse(left[i]) : 0;
            int y = i < right.length ? parse(right[i]) : 0;
            if (x != y) {
                return Integer.compare(x, y);
            }
        }
        return 0;
    }

    private static int parse(String s) {
        try {
            return s.isBlank() ? 0 : Integer.parseInt(s);
        } catch (NumberFormatException ex) {
            return 0;
        }
    }

    private boolean allowedUrl(String url) {
        try {
            URI uri = URI.create(url);
            String scheme = uri.getScheme() == null ? "" : uri.getScheme().toLowerCase(Locale.ROOT);
            if ("https".equals(scheme)) {
                return true;
            }
            String host = uri.getHost() == null ? "" : uri.getHost();
            return "http".equals(scheme) && ("127.0.0.1".equals(host) || "localhost".equals(host));
        } catch (Exception ex) {
            return false;
        }
    }

    boolean verifySignature(byte[] content, String signatureBase64) {
        try {
            if (publicKeyText.isBlank() || signatureBase64 == null || signatureBase64.isBlank()) {
                return false;
            }
            byte[] keyBytes = Base64.getDecoder().decode(publicKeyText.replaceAll("-----[^-]+-----", "").replaceAll("\\s", ""));
            PublicKey key = KeyFactory.getInstance("Ed25519").generatePublic(new X509EncodedKeySpec(keyBytes));
            Signature sig = Signature.getInstance("Ed25519");
            sig.initVerify(key);
            sig.update(content);
            return sig.verify(Base64.getDecoder().decode(signatureBase64.trim()));
        } catch (Exception ex) {
            return false;
        }
    }

    private byte[] download(String url, long max) throws IOException, InterruptedException {
        if (!allowedUrl(url)) {
            throw new IOException("адрес обновления должен использовать https");
        }
        HttpRequest req = HttpRequest.newBuilder(URI.create(url)).timeout(Duration.ofSeconds(15)).GET().build();
        HttpResponse<byte[]> res = http.send(req, HttpResponse.BodyHandlers.ofByteArray());
        if (res.statusCode() != 200) {
            throw new IOException("HTTP " + res.statusCode());
        }
        if (res.body().length > max) {
            throw new IOException("ответ слишком большой");
        }
        return res.body();
    }

    private void downloadTo(String url, Path target) throws IOException, InterruptedException {
        if (!allowedUrl(url)) {
            throw new IOException("адрес пакета должен использовать https");
        }
        HttpRequest req = HttpRequest.newBuilder(URI.create(url)).timeout(Duration.ofMinutes(20)).GET().build();
        HttpResponse<Path> res = http.send(req, HttpResponse.BodyHandlers.ofFile(target));
        if (res.statusCode() != 200) {
            throw new IOException("загрузка пакета: HTTP " + res.statusCode());
        }
        if (Files.size(target) > MAX_PACKAGE_BYTES) {
            throw new IOException("пакет слишком большой");
        }
    }

    private static byte[] sha256(Path file) throws Exception {
        MessageDigest md = MessageDigest.getInstance("SHA-256");
        try (InputStream in = Files.newInputStream(file)) {
            byte[] buf = new byte[1 << 16];
            int n;
            while ((n = in.read(buf)) > 0) {
                md.update(buf, 0, n);
            }
        }
        return md.digest();
    }

    private static void unzip(Path archive, Path dest) throws IOException {
        Path root = dest.toAbsolutePath().normalize();
        try (ZipInputStream zin = new ZipInputStream(Files.newInputStream(archive))) {
            ZipEntry entry;
            while ((entry = zin.getNextEntry()) != null) {
                Path out = root.resolve(entry.getName()).normalize();
                if (!out.startsWith(root)) {
                    throw new IOException("пакет содержит недопустимый путь");
                }
                if (entry.isDirectory()) {
                    Files.createDirectories(out);
                } else {
                    Files.createDirectories(out.getParent());
                    Files.copy(zin, out, StandardCopyOption.REPLACE_EXISTING);
                }
            }
        }
    }

    private static void copyTree(Path src, Path dst) throws IOException {
        Files.walkFileTree(src, new SimpleFileVisitor<>() {
            @Override
            public FileVisitResult preVisitDirectory(Path dir, BasicFileAttributes attrs) throws IOException {
                Files.createDirectories(dst.resolve(src.relativize(dir).toString()));
                return FileVisitResult.CONTINUE;
            }

            @Override
            public FileVisitResult visitFile(Path file, BasicFileAttributes attrs) throws IOException {
                if (attrs.isRegularFile()) {
                    Files.copy(file, dst.resolve(src.relativize(file).toString()), StandardCopyOption.REPLACE_EXISTING);
                }
                return FileVisitResult.CONTINUE;
            }
        });
    }

    private static void deleteTree(Path dir) throws IOException {
        if (!Files.exists(dir)) {
            return;
        }
        Files.walkFileTree(dir, new SimpleFileVisitor<>() {
            @Override
            public FileVisitResult visitFile(Path file, BasicFileAttributes attrs) throws IOException {
                Files.deleteIfExists(file);
                return FileVisitResult.CONTINUE;
            }

            @Override
            public FileVisitResult postVisitDirectory(Path d, IOException exc) throws IOException {
                Files.deleteIfExists(d);
                return FileVisitResult.CONTINUE;
            }
        });
    }

    private Map<String, Object> baseStatus(String phase, String message) {
        Map<String, Object> out = new LinkedHashMap<>();
        out.put("phase", phase);
        out.put("available", false);
        out.put("message", message);
        return out;
    }

    @PreDestroy
    void stop() {
        worker.shutdownNow();
    }
}
