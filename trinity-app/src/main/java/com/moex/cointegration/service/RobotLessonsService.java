package com.moex.cointegration.service;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Service;

import java.io.IOException;
import java.io.InputStream;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import java.security.KeyFactory;
import java.security.MessageDigest;
import java.security.PublicKey;
import java.security.Signature;
import java.security.spec.X509EncodedKeySpec;
import java.time.Duration;
import java.time.Instant;
import java.util.Base64;
import java.util.HexFormat;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.zip.ZipEntry;
import java.util.zip.ZipInputStream;

/**
 * First launch of the installed application: the user downloads the robot lesson books
 * or starts a blank history on this computer.
 * Trade journals are not part of the download. Later closes keep appending to the local books.
 */
@Service
public class RobotLessonsService {

    private static final Logger log = LoggerFactory.getLogger(RobotLessonsService.class);
    static final String CHOICE_FILE = "robot-history-choice.json";
    static final List<String> BOOKS = List.of(
            "trend-paper-voided-archive.json",
            "positional-h1-lessons.json",
            "investments-lessons.json"
    );
    private static final long MAX_MANIFEST_BYTES = 64_000L;
    private static final long MAX_PACKAGE_BYTES = 8_000_000L;

    private final ObjectMapper mapper;
    private final boolean desktop;
    private final Path dataDir;
    private final String lessonsUrl;
    private final String publicKeyText;
    private final HttpClient http = HttpClient.newBuilder()
            .connectTimeout(Duration.ofSeconds(8))
            .followRedirects(HttpClient.Redirect.NORMAL)
            .build();

    public RobotLessonsService(
            ObjectMapper mapper,
            @Value("${trinity.desktop.enabled:false}") boolean desktop,
            @Value("${imoex.data-dir:data}") String dataDir,
            @Value("${trinity.desktop.lessons-url:}") String lessonsUrl,
            @Value("${trinity.desktop.update-url:}") String updateUrl,
            @Value("${trinity.desktop.update-public-key:}") String publicKeyText
    ) {
        this.mapper = mapper;
        this.desktop = desktop;
        this.dataDir = Path.of(dataDir == null || dataDir.isBlank() ? "data" : dataDir).toAbsolutePath().normalize();
        this.lessonsUrl = resolveLessonsUrl(lessonsUrl, updateUrl);
        this.publicKeyText = publicKeyText == null || publicKeyText.isBlank() ? readBundledPublicKey() : publicKeyText.trim();
    }

    public synchronized Map<String, Object> status() {
        Map<String, Object> out = new LinkedHashMap<>();
        out.put("desktop", desktop);
        if (!desktop) {
            out.put("offer", false);
            return out;
        }
        String choice = readChoice();
        if (choice == null && hasLocalLessons()) {
            // This computer already has lesson books, from an earlier choice or from its own closes.
            choice = "existing";
            writeChoice(choice);
        }
        out.put("choice", choice);
        out.put("offer", choice == null);
        out.put("canDownload", canDownload());
        return out;
    }

    public synchronized Map<String, Object> download() {
        Map<String, Object> out = new LinkedHashMap<>();
        if (!desktop) {
            out.put("ok", false);
            out.put("message", "Загрузка уроков доступна в установленном приложении.");
            return out;
        }
        if (readChoice() != null || hasLocalLessons()) {
            out.put("ok", false);
            out.put("message", "История на этом компьютере уже выбрана.");
            out.putAll(status());
            return out;
        }
        try {
            if (!lessonsUrl.isBlank()) {
                installRemote();
            } else if (bundledPresent()) {
                installBundled();
            } else {
                out.put("ok", false);
                out.put("message", "Пакет прошлых уроков сейчас недоступен. Можно начать историю с нуля.");
                return out;
            }
            writeChoice("downloaded");
            out.put("ok", true);
            out.put("message", "Прошлые уроки роботов сохранены на этом компьютере.");
            out.putAll(status());
            return out;
        } catch (Exception ex) {
            log.info("robot lessons: download failed ({})", ex.toString());
            out.put("ok", false);
            out.put("message", "Не удалось скачать прошлые уроки. Можно повторить или начать историю с нуля.");
            return out;
        }
    }

    public synchronized Map<String, Object> startFresh() {
        Map<String, Object> out = new LinkedHashMap<>();
        if (!desktop) {
            out.put("ok", false);
            out.put("message", "Выбор истории доступен в установленном приложении.");
            return out;
        }
        if (readChoice() == null) {
            writeChoice("fresh");
        }
        out.put("ok", true);
        out.put("message", "История начнётся с нуля на этом компьютере.");
        out.putAll(status());
        return out;
    }

    private boolean canDownload() {
        return !lessonsUrl.isBlank() || bundledPresent();
    }

    private void installRemote() throws Exception {
        if (publicKeyText.isBlank()) {
            throw new IOException("нет ключа проверки пакета уроков");
        }
        byte[] manifest = downloadBytes(lessonsUrl, MAX_MANIFEST_BYTES);
        byte[] signature = downloadBytes(lessonsUrl + ".sig", 16_000L);
        if (!verifySignature(manifest, new String(signature, StandardCharsets.UTF_8).trim())) {
            throw new IOException("подпись пакета уроков не совпала");
        }
        JsonNode root = mapper.readTree(manifest);
        String url = root.path("url").asText("").trim();
        String sha = root.path("sha256").asText("").trim().toLowerCase(Locale.ROOT);
        String pkgSig = root.path("signature").asText("").trim();
        if (url.isEmpty() || sha.isEmpty() || pkgSig.isEmpty()) {
            throw new IOException("манифест уроков неполный");
        }
        Path zip = Files.createTempFile("trinity-lessons-", ".zip");
        try {
            downloadFile(url, zip);
            if (!sha.equals(sha256(zip))) {
                throw new IOException("контрольная сумма пакета уроков не совпала");
            }
            if (!verifySignature(Files.readAllBytes(zip), pkgSig)) {
                throw new IOException("подпись файла уроков не совпала");
            }
            installZip(zip);
        } finally {
            Files.deleteIfExists(zip);
        }
    }

    private void installBundled() throws IOException {
        Files.createDirectories(dataDir);
        for (String name : BOOKS) {
            try (InputStream in = RobotLessonsService.class.getResourceAsStream("/desktop/lessons/" + name)) {
                if (in == null) {
                    throw new IOException("в приложении нет файла " + name);
                }
                Path target = dataDir.resolve(name);
                Path tmp = dataDir.resolve(name + ".tmp");
                Files.copy(in, tmp, StandardCopyOption.REPLACE_EXISTING);
                Files.move(tmp, target, StandardCopyOption.REPLACE_EXISTING, StandardCopyOption.ATOMIC_MOVE);
            }
        }
    }

    private void installZip(Path zip) throws IOException {
        Files.createDirectories(dataDir);
        Map<String, byte[]> found = new LinkedHashMap<>();
        try (ZipInputStream in = new ZipInputStream(Files.newInputStream(zip))) {
            ZipEntry entry;
            while ((entry = in.getNextEntry()) != null) {
                String name = Path.of(entry.getName()).getFileName().toString();
                if (entry.isDirectory() || !BOOKS.contains(name) || !name.equals(entry.getName())) {
                    continue;
                }
                found.put(name, in.readAllBytes());
            }
        }
        if (found.size() != BOOKS.size()) {
            throw new IOException("в пакете нет всех книг уроков");
        }
        for (String name : BOOKS) {
            Path target = dataDir.resolve(name);
            Path tmp = dataDir.resolve(name + ".tmp");
            Files.write(tmp, found.get(name));
            Files.move(tmp, target, StandardCopyOption.REPLACE_EXISTING, StandardCopyOption.ATOMIC_MOVE);
        }
    }

    private boolean bundledPresent() {
        for (String name : BOOKS) {
            if (RobotLessonsService.class.getResource("/desktop/lessons/" + name) == null) {
                return false;
            }
        }
        return true;
    }

    private boolean hasLocalLessons() {
        for (String name : BOOKS) {
            if (Files.isRegularFile(dataDir.resolve(name))) {
                return true;
            }
        }
        return false;
    }

    private String readChoice() {
        Path file = dataDir.resolve(CHOICE_FILE);
        if (!Files.isRegularFile(file)) {
            return null;
        }
        try {
            String choice = mapper.readTree(file.toFile()).path("choice").asText("").trim();
            return choice.isEmpty() ? null : choice;
        } catch (Exception ex) {
            return null;
        }
    }

    private void writeChoice(String choice) {
        try {
            Files.createDirectories(dataDir);
            Map<String, Object> body = new LinkedHashMap<>();
            body.put("choice", choice);
            body.put("chosenAt", Instant.now().toString());
            Path file = dataDir.resolve(CHOICE_FILE);
            Path tmp = dataDir.resolve(CHOICE_FILE + ".tmp");
            mapper.writerWithDefaultPrettyPrinter().writeValue(tmp.toFile(), body);
            Files.move(tmp, file, StandardCopyOption.REPLACE_EXISTING, StandardCopyOption.ATOMIC_MOVE);
        } catch (IOException ex) {
            throw new IllegalStateException("не удалось сохранить выбор истории", ex);
        }
    }

    static String resolveLessonsUrl(String lessonsUrl, String updateUrl) {
        if (lessonsUrl != null && !lessonsUrl.isBlank()) {
            return lessonsUrl.trim();
        }
        if (updateUrl == null || updateUrl.isBlank()) {
            return "";
        }
        String base = updateUrl.trim();
        int slash = base.lastIndexOf('/');
        if (slash < 0) {
            return "";
        }
        return base.substring(0, slash + 1) + "lessons.json";
    }

    private static String readBundledPublicKey() {
        try (InputStream in = RobotLessonsService.class.getResourceAsStream("/desktop/update-public-key.txt")) {
            if (in == null) {
                return "";
            }
            return new String(in.readAllBytes(), StandardCharsets.UTF_8).trim();
        } catch (IOException ex) {
            return "";
        }
    }

    private boolean verifySignature(byte[] content, String signatureBase64) {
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

    private byte[] downloadBytes(String url, long max) throws IOException, InterruptedException {
        if (!allowedUrl(url)) {
            throw new IOException("адрес уроков должен использовать https");
        }
        HttpRequest req = HttpRequest.newBuilder(URI.create(url)).timeout(Duration.ofSeconds(20)).GET().build();
        HttpResponse<byte[]> res = http.send(req, HttpResponse.BodyHandlers.ofByteArray());
        if (res.statusCode() != 200) {
            throw new IOException("HTTP " + res.statusCode());
        }
        if (res.body().length > max) {
            throw new IOException("ответ слишком большой");
        }
        return res.body();
    }

    private void downloadFile(String url, Path target) throws IOException, InterruptedException {
        if (!allowedUrl(url)) {
            throw new IOException("адрес пакета уроков должен использовать https");
        }
        HttpRequest req = HttpRequest.newBuilder(URI.create(url)).timeout(Duration.ofMinutes(2)).GET().build();
        HttpResponse<Path> res = http.send(req, HttpResponse.BodyHandlers.ofFile(target));
        if (res.statusCode() != 200) {
            throw new IOException("загрузка уроков: HTTP " + res.statusCode());
        }
        if (Files.size(target) > MAX_PACKAGE_BYTES) {
            throw new IOException("пакет уроков слишком большой");
        }
    }

    private static boolean allowedUrl(String url) {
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

    private static String sha256(Path file) throws Exception {
        MessageDigest md = MessageDigest.getInstance("SHA-256");
        try (InputStream in = Files.newInputStream(file)) {
            byte[] buf = new byte[8192];
            int n;
            while ((n = in.read(buf)) > 0) {
                md.update(buf, 0, n);
            }
        }
        return HexFormat.of().formatHex(md.digest());
    }
}
