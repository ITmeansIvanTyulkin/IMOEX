package com.moex.cointegration.service;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Service;

import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import java.time.Duration;
import java.time.Instant;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;

/**
 * Installed application: separate permission to send closed robot lessons.
 * Nothing is sent until the user allows it. Sent fingerprints are remembered
 * so the same closed lesson is not uploaded again.
 */
@Service
public class LessonShareService {

    private static final Logger log = LoggerFactory.getLogger(LessonShareService.class);
    static final String CONSENT_FILE = "lesson-share-consent.json";
    static final String SENT_FILE = "lesson-share-sent.json";

    private final ObjectMapper mapper;
    private final boolean desktop;
    private final Path dataDir;
    private final String uploadUrl;
    private final String uploadToken;
    private final HttpClient http = HttpClient.newBuilder()
            .connectTimeout(Duration.ofSeconds(8))
            .followRedirects(HttpClient.Redirect.NORMAL)
            .build();

    public LessonShareService(
            ObjectMapper mapper,
            @Value("${trinity.desktop.enabled:false}") boolean desktop,
            @Value("${imoex.data-dir:data}") String dataDir,
            @Value("${trinity.desktop.lessons-upload-url:}") String uploadUrl,
            @Value("${trinity.desktop.lessons-upload-token:}") String uploadToken
    ) {
        this.mapper = mapper;
        this.desktop = desktop;
        this.dataDir = Path.of(dataDir == null || dataDir.isBlank() ? "data" : dataDir).toAbsolutePath().normalize();
        this.uploadUrl = uploadUrl == null ? "" : uploadUrl.trim();
        this.uploadToken = uploadToken == null ? "" : uploadToken.trim();
    }

    public synchronized Map<String, Object> status() {
        Map<String, Object> out = new LinkedHashMap<>();
        out.put("desktop", desktop);
        Boolean allowed = readConsent();
        out.put("offer", desktop && historyChosen() && allowed == null);
        out.put("allowed", Boolean.TRUE.equals(allowed));
        return out;
    }

    public synchronized Map<String, Object> decide(boolean allow) {
        Map<String, Object> out = new LinkedHashMap<>();
        if (!desktop) {
            out.put("ok", false);
            out.put("message", "Разрешение на передачу доступно в установленном приложении.");
            return out;
        }
        writeConsent(allow);
        out.put("ok", true);
        out.put("allowed", allow);
        if (allow) {
            out.putAll(uploadNew());
        }
        return out;
    }

    @Scheduled(fixedDelay = 300_000, initialDelay = 60_000)
    public void uploadIfAllowed() {
        if (!desktop || !Boolean.TRUE.equals(readConsent())) {
            return;
        }
        uploadNew();
    }

    synchronized Map<String, Object> uploadNew() {
        Map<String, Object> out = new LinkedHashMap<>();
        if (uploadUrl.isBlank() || uploadToken.isBlank() || !allowedUrl(uploadUrl)) {
            out.put("uploaded", 0);
            out.put("message", "Адрес приёма уроков пока не задан. Разрешение сохранено.");
            return out;
        }
        try {
            Set<String> sent = readSent();
            Map<String, Object> books = new LinkedHashMap<>();
            List<String> fresh = new ArrayList<>();
            for (String book : LessonShareSanitizer.BOOKS) {
                List<Map<String, Object>> rows = new ArrayList<>();
                for (Map<String, Object> trade : readTrades(book)) {
                    Map<String, Object> clean = LessonShareSanitizer.closedLesson(book, trade);
                    if (clean == null) {
                        continue;
                    }
                    String fingerprint = String.valueOf(clean.get("id"));
                    if (sent.contains(fingerprint)) {
                        continue;
                    }
                    rows.add(clean);
                    fresh.add(fingerprint);
                }
                if (!rows.isEmpty()) {
                    books.put(book, rows);
                }
            }
            if (fresh.isEmpty()) {
                out.put("uploaded", 0);
                return out;
            }
            Map<String, Object> payload = new LinkedHashMap<>();
            payload.put("books", books);
            byte[] body = mapper.writeValueAsBytes(payload);
            HttpRequest request = HttpRequest.newBuilder(URI.create(uploadUrl))
                    .timeout(Duration.ofSeconds(30))
                    .header("Content-Type", "application/json")
                    .header("X-Trinity-Lessons-Token", uploadToken)
                    .POST(HttpRequest.BodyPublishers.ofByteArray(body))
                    .build();
            HttpResponse<String> response = http.send(request, HttpResponse.BodyHandlers.ofString(StandardCharsets.UTF_8));
            if (response.statusCode() != 200) {
                out.put("uploaded", 0);
                out.put("message", "Передача уроков не удалась.");
                return out;
            }
            sent.addAll(fresh);
            writeSent(sent);
            out.put("uploaded", fresh.size());
            return out;
        } catch (Exception ex) {
            log.info("lesson share: upload skipped ({})", ex.toString());
            out.put("uploaded", 0);
            out.put("message", "Передача уроков не удалась.");
            return out;
        }
    }

    private boolean historyChosen() {
        return Files.isRegularFile(dataDir.resolve(RobotLessonsService.CHOICE_FILE));
    }

    private Boolean readConsent() {
        Path file = dataDir.resolve(CONSENT_FILE);
        if (!Files.isRegularFile(file)) {
            return null;
        }
        try {
            JsonNode node = mapper.readTree(file.toFile()).get("allowed");
            return node == null || !node.isBoolean() ? null : node.booleanValue();
        } catch (Exception ex) {
            return null;
        }
    }

    private void writeConsent(boolean allow) {
        try {
            Files.createDirectories(dataDir);
            Map<String, Object> body = new LinkedHashMap<>();
            body.put("allowed", allow);
            body.put("decidedAt", Instant.now().toString());
            writeJson(dataDir.resolve(CONSENT_FILE), body);
        } catch (Exception ex) {
            throw new IllegalStateException("не удалось сохранить разрешение", ex);
        }
    }

    private List<Map<String, Object>> readTrades(String book) {
        Path file = dataDir.resolve(book);
        if (!Files.isRegularFile(file)) {
            return List.of();
        }
        try {
            JsonNode trades = mapper.readTree(file.toFile()).path("trades");
            List<Map<String, Object>> rows = new ArrayList<>();
            for (JsonNode trade : trades) {
                rows.add(mapper.convertValue(trade, Map.class));
            }
            return rows;
        } catch (Exception ex) {
            return List.of();
        }
    }

    private Set<String> readSent() {
        Path file = dataDir.resolve(SENT_FILE);
        Set<String> sent = new LinkedHashSet<>();
        if (!Files.isRegularFile(file)) {
            return sent;
        }
        try {
            for (JsonNode item : mapper.readTree(file.toFile()).path("fingerprints")) {
                sent.add(item.asText());
            }
        } catch (Exception ignored) {
            return sent;
        }
        return sent;
    }

    private void writeSent(Set<String> sent) throws Exception {
        Map<String, Object> body = new LinkedHashMap<>();
        body.put("fingerprints", sent);
        writeJson(dataDir.resolve(SENT_FILE), body);
    }

    private void writeJson(Path file, Object body) throws Exception {
        Path tmp = file.resolveSibling(file.getFileName() + ".tmp");
        mapper.writerWithDefaultPrettyPrinter().writeValue(tmp.toFile(), body);
        Files.move(tmp, file, StandardCopyOption.REPLACE_EXISTING, StandardCopyOption.ATOMIC_MOVE);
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
}
