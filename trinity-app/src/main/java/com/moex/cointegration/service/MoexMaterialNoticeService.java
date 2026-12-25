package com.moex.cointegration.service;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.moex.cointegration.config.ImoexProperties;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Service;
import org.springframework.web.util.UriComponentsBuilder;

import javax.net.ssl.SSLContext;
import javax.net.ssl.TrustManagerFactory;
import java.io.InputStream;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.file.Files;
import java.nio.file.Path;
import java.security.KeyStore;
import java.security.cert.CertificateFactory;
import java.time.Duration;
import java.time.DayOfWeek;
import java.time.LocalDate;
import java.time.LocalDateTime;
import java.time.LocalTime;
import java.time.ZoneId;
import java.time.format.DateTimeFormatter;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;

/**
 * Material MOEX notices for the launch window: schedule, halt, clearing, and live contract facts.
 * Acknowledgement is stored locally so the same notice is not shown again.
 * ISS is served with the Russian Trusted Root CA, which the default Java store does not contain.
 */
@Service
public class MoexMaterialNoticeService {

    private static final Logger log = LoggerFactory.getLogger(MoexMaterialNoticeService.class);
    private static final ZoneId MSK = ZoneId.of("Europe/Moscow");
    private static final DateTimeFormatter MOEX_DT = DateTimeFormatter.ofPattern("yyyy-MM-dd HH:mm:ss");
    private static final DateTimeFormatter DAY = DateTimeFormatter.ISO_LOCAL_DATE;
    private static final int LOOKBACK_DAYS = 21;
    private static final int PAGE_SIZE = 50;
    private static final int MAX_PAGES = 4;
    private static final int MAX_ITEMS = 12;
    private static final int SUMMARY_LIMIT = 700;
    private static final long CACHE_MS = 10 * 60_000L;
    static final String ACK_FILE = "moex-material-notices-ack.json";

    private final ImoexProperties properties;
    private final ObjectMapper mapper;
    private final Path ackFile;
    private final HttpClient http;

    private List<Notice> cache = List.of();
    private long cacheAtMs;

    public MoexMaterialNoticeService(ImoexProperties properties, ObjectMapper mapper) {
        this.properties = properties;
        this.mapper = mapper;
        String dataDir = properties.dataDir() == null || properties.dataDir().isBlank() ? "data" : properties.dataDir();
        this.ackFile = Path.of(dataDir).toAbsolutePath().normalize().resolve(ACK_FILE);
        this.http = HttpClient.newBuilder()
                .sslContext(issSslContext())
                .connectTimeout(Duration.ofSeconds(12))
                .followRedirects(HttpClient.Redirect.NORMAL)
                .build();
    }

    public synchronized Map<String, Object> status() {
        List<Notice> unread = unread(loadNotices());
        Map<String, Object> out = new LinkedHashMap<>();
        out.put("offer", !unread.isEmpty());
        out.put("items", unread.stream().map(Notice::toMap).toList());
        return out;
    }

    public synchronized Map<String, Object> acknowledge(List<String> ids) {
        Set<String> acked = readAck();
        if (ids != null) {
            for (String id : ids) {
                if (id != null && !id.isBlank()) {
                    acked.add(id.trim());
                }
            }
        }
        writeAck(acked);
        Map<String, Object> out = new LinkedHashMap<>();
        out.put("ok", true);
        out.put("offer", false);
        return out;
    }

    private List<Notice> unread(List<Notice> all) {
        Set<String> acked = readAck();
        List<Notice> out = new ArrayList<>();
        for (Notice notice : all) {
            if (!acked.contains(notice.id())) {
                out.add(notice);
            }
        }
        return out;
    }

    private List<Notice> loadNotices() {
        long now = System.currentTimeMillis();
        if (!cache.isEmpty() && now - cacheAtMs < CACHE_MS) {
            return cache;
        }
        List<Notice> items = new ArrayList<>();
        items.addAll(fetchNews());
        items.addAll(fetchTradingFacts());
        items.sort((a, b) -> b.publishedAt().compareTo(a.publishedAt()));
        if (items.size() > MAX_ITEMS) {
            items = new ArrayList<>(items.subList(0, MAX_ITEMS));
        }
        cache = List.copyOf(items);
        cacheAtMs = now;
        return cache;
    }

    private List<Notice> fetchNews() {
        LocalDateTime cutoff = LocalDate.now(MSK).minusDays(LOOKBACK_DAYS).atStartOfDay();
        List<Notice> items = new ArrayList<>();
        int start = 0;
        for (int page = 0; page < MAX_PAGES; page++) {
            String url = UriComponentsBuilder
                    .fromHttpUrl(baseUrl())
                    .path("/sitenews.json")
                    .queryParam("iss.meta", "off")
                    .queryParam("start", start)
                    .toUriString();
            try {
                JsonNode root = getJson(url);
                if (root == null) {
                    break;
                }
                JsonNode table = root.path("sitenews");
                JsonNode columns = table.path("columns");
                JsonNode data = table.path("data");
                if (!data.isArray() || data.isEmpty()) {
                    break;
                }
                int idIdx = indexOf(columns, "id");
                int titleIdx = indexOf(columns, "title");
                int publishedIdx = indexOf(columns, "published_at");
                boolean reachedCutoff = false;
                for (JsonNode row : data) {
                    LocalDateTime published = parseDateTime(text(row, publishedIdx));
                    if (published.isBefore(cutoff)) {
                        reachedCutoff = true;
                        break;
                    }
                    String title = decode(text(row, titleIdx));
                    String kind = MoexMaterialNoticeClassifier.kind(title);
                    if (kind == null) {
                        continue;
                    }
                    long id = row.get(idIdx).asLong();
                    items.add(new Notice(
                            Long.toString(id),
                            kind,
                            title,
                            published.format(MOEX_DT),
                            fetchSummary(id),
                            "https://www.moex.com/n" + id
                    ));
                }
                if (reachedCutoff || data.size() < PAGE_SIZE) {
                    break;
                }
                start += PAGE_SIZE;
            } catch (Exception ex) {
                log.warn("MOEX sitenews unavailable: {}", ex.getMessage());
                break;
            }
        }
        return items;
    }

    private String fetchSummary(long id) {
        String url = UriComponentsBuilder
                .fromHttpUrl(baseUrl())
                .path("/sitenews/{id}.json")
                .queryParam("iss.meta", "off")
                .buildAndExpand(id)
                .toUriString();
        try {
            JsonNode root = getJson(url);
            if (root == null) {
                return "";
            }
            JsonNode table = root.path("content");
            JsonNode columns = table.path("columns");
            JsonNode data = table.path("data");
            if (!data.isArray() || data.isEmpty()) {
                return "";
            }
            int bodyIdx = indexOf(columns, "body");
            return summarize(text(data.get(0), bodyIdx));
        } catch (Exception ex) {
            log.warn("MOEX news body {} unavailable: {}", id, ex.getMessage());
            return "";
        }
    }

    private List<Notice> fetchTradingFacts() {
        List<Notice> items = new ArrayList<>();
        LocalDate today = LocalDate.now(MSK);
        try {
            String url = UriComponentsBuilder
                    .fromHttpUrl(baseUrl())
                    .path("/engines/futures/markets/forts/securities.json")
                    .queryParam("iss.meta", "off")
                    .queryParam("iss.only", "securities")
                    .queryParam("securities.columns", "SECID,ASSETCODE,SHORTNAME,LASTTRADEDATE")
                    .toUriString();
            JsonNode root = getJson(url);
            if (root == null) {
                return items;
            }
            JsonNode table = root.path("securities");
            JsonNode columns = table.path("columns");
            JsonNode data = table.path("data");
            if (!data.isArray()) {
                return items;
            }
            int secIdx = indexOf(columns, "SECID");
            int assetIdx = indexOf(columns, "ASSETCODE");
            int nameIdx = indexOf(columns, "SHORTNAME");
            int lastIdx = indexOf(columns, "LASTTRADEDATE");
            addFrontFact(items, data, secIdx, assetIdx, nameIdx, lastIdx, "BR", today);
            addFrontFact(items, data, secIdx, assetIdx, nameIdx, lastIdx, "BRM", today);
        } catch (Exception ex) {
            log.warn("MOEX futures facts unavailable: {}", ex.getMessage());
        }
        return items;
    }

    private void addFrontFact(
            List<Notice> items,
            JsonNode data,
            int secIdx,
            int assetIdx,
            int nameIdx,
            int lastIdx,
            String asset,
            LocalDate today
    ) {
        String bestSec = null;
        String bestName = null;
        LocalDate bestLast = null;
        for (JsonNode row : data) {
            if (!asset.equalsIgnoreCase(text(row, assetIdx))) {
                continue;
            }
            LocalDate last = parseDay(text(row, lastIdx));
            if (last == null || last.isBefore(today)) {
                continue;
            }
            if (bestLast == null || last.isBefore(bestLast)) {
                bestLast = last;
                bestSec = text(row, secIdx);
                bestName = text(row, nameIdx);
            }
        }
        if (bestSec == null || bestLast == null) {
            return;
        }
        String label = bestName == null || bestName.isBlank() ? bestSec : bestName + " (" + bestSec + ")";
        if (bestLast.equals(today)) {
            items.add(new Notice(
                    "trade:" + bestSec + ":last-trade:" + bestLast,
                    "Торги",
                    "Сегодня последний торговый день " + label,
                    today.atStartOfDay().format(MOEX_DT),
                    "Новые входы по этому контракту в день экспирации не открываются. Открытая позиция ведётся до выхода.",
                    "https://www.moex.com/ru/contract.aspx?code=" + bestSec
            ));
        }
        String session = sessionDate(bestSec);
        if (session != null && session.compareTo(today.format(DAY)) < 0 && sessionExpected(today)) {
            items.add(new Notice(
                    "trade:" + bestSec + ":session:" + today,
                    "Торги",
                    "По " + label + " сегодня ещё нет торговой сессии",
                    today.atTime(LocalTime.now(MSK)).withNano(0).format(MOEX_DT),
                    "Последняя сессия в данных биржи: " + session + ". Проверьте расписание и сообщения об остановке торгов.",
                    "https://www.moex.com/ru/derivatives/"
            ));
        }
    }

    private String sessionDate(String secid) {
        String url = UriComponentsBuilder
                .fromHttpUrl(baseUrl())
                .path("/engines/futures/markets/forts/securities/{secid}.json")
                .queryParam("iss.meta", "off")
                .queryParam("iss.only", "marketdata")
                .queryParam("marketdata.columns", "SECID,TRADE_SESSION_DATE,SYSTIME")
                .buildAndExpand(secid)
                .toUriString();
        try {
            JsonNode root = getJson(url);
            if (root == null) {
                return null;
            }
            JsonNode table = root.path("marketdata");
            JsonNode data = table.path("data");
            if (!data.isArray() || data.isEmpty()) {
                return null;
            }
            int idx = indexOf(table.path("columns"), "TRADE_SESSION_DATE");
            String raw = text(data.get(0), idx);
            return raw == null || raw.length() < 10 ? null : raw.substring(0, 10);
        } catch (Exception ex) {
            log.warn("MOEX session date {} unavailable: {}", secid, ex.getMessage());
            return null;
        }
    }

    private static boolean sessionExpected(LocalDate today) {
        DayOfWeek day = today.getDayOfWeek();
        if (day == DayOfWeek.SATURDAY || day == DayOfWeek.SUNDAY) {
            return false;
        }
        LocalTime now = LocalTime.now(MSK);
        return !now.isBefore(LocalTime.of(10, 15)) && now.isBefore(LocalTime.of(18, 45));
    }

    static String summarize(String html) {
        if (html == null || html.isBlank()) {
            return "";
        }
        String text = html
                .replaceAll("(?is)<div[^>]*padding-top:25px.*", " ")
                .replaceAll("(?is)<script[^>]*>.*?</script>", " ")
                .replaceAll("(?is)<style[^>]*>.*?</style>", " ")
                .replaceAll("(?i)<br\\s*/?>", "\n")
                .replaceAll("(?i)</p>", "\n")
                .replaceAll("(?s)<[^>]+>", " ");
        text = decodeEntities(text).replace('\u00a0', ' ');
        text = text.replaceAll("[ \\t\\x0B\\f\\r]+", " ").replaceAll("\\n{2,}", "\n").trim();
        int contact = text.indexOf("Контактная информация");
        if (contact > 0) {
            text = text.substring(0, contact).trim();
        }
        if (text.length() > SUMMARY_LIMIT) {
            text = text.substring(0, SUMMARY_LIMIT).trim() + "…";
        }
        return text;
    }

    private JsonNode getJson(String url) throws Exception {
        HttpRequest request = HttpRequest.newBuilder(URI.create(url))
                .timeout(Duration.ofSeconds(20))
                .header("Accept", "application/json")
                .GET()
                .build();
        HttpResponse<String> response = http.send(request, HttpResponse.BodyHandlers.ofString());
        if (response.statusCode() < 200 || response.statusCode() >= 300 || response.body() == null) {
            throw new IllegalStateException("HTTP " + response.statusCode());
        }
        return mapper.readTree(response.body());
    }

    /**
     * Default Java trust plus the Russian Trusted Root CA used by iss.moex.com.
     */
    static SSLContext issSslContext() {
        try {
            KeyStore trust = KeyStore.getInstance(KeyStore.getDefaultType());
            Path cacerts = Path.of(System.getProperty("java.home"), "lib", "security", "cacerts");
            try (InputStream in = Files.newInputStream(cacerts)) {
                trust.load(in, "changeit".toCharArray());
            }
            try (InputStream in = MoexMaterialNoticeService.class.getResourceAsStream("/certs/russian-trusted-root-ca.pem")) {
                if (in == null) {
                    throw new IllegalStateException("Russian Trusted Root CA is missing");
                }
                trust.setCertificateEntry(
                        "russian-trusted-root-ca",
                        CertificateFactory.getInstance("X.509").generateCertificate(in)
                );
            }
            TrustManagerFactory tmf = TrustManagerFactory.getInstance(TrustManagerFactory.getDefaultAlgorithm());
            tmf.init(trust);
            SSLContext ctx = SSLContext.getInstance("TLS");
            ctx.init(null, tmf.getTrustManagers(), null);
            return ctx;
        } catch (Exception ex) {
            throw new IllegalStateException("Could not prepare ISS trust store", ex);
        }
    }

    private String baseUrl() {
        String base = properties.baseUrl();
        return base == null || base.isBlank() ? "https://iss.moex.com/iss" : base;
    }

    private Set<String> readAck() {
        Set<String> ids = new LinkedHashSet<>();
        try {
            if (!Files.isRegularFile(ackFile)) {
                return ids;
            }
            JsonNode root = mapper.readTree(ackFile.toFile());
            JsonNode arr = root.path("acked");
            if (arr.isArray()) {
                for (JsonNode n : arr) {
                    if (n != null && !n.asText("").isBlank()) {
                        ids.add(n.asText());
                    }
                }
            }
        } catch (Exception ex) {
            log.warn("Could not read notice acknowledgements {}: {}", ackFile, ex.getMessage());
        }
        return ids;
    }

    private void writeAck(Set<String> ids) {
        try {
            Files.createDirectories(ackFile.getParent());
            Map<String, Object> body = new LinkedHashMap<>();
            body.put("acked", List.copyOf(ids));
            mapper.writerWithDefaultPrettyPrinter().writeValue(ackFile.toFile(), body);
        } catch (Exception ex) {
            log.warn("Could not save notice acknowledgements {}: {}", ackFile, ex.getMessage());
        }
    }

    private static LocalDateTime parseDateTime(String raw) {
        String value = raw == null ? "" : raw.trim();
        if (value.length() >= 19) {
            return LocalDateTime.parse(value.substring(0, 19), MOEX_DT);
        }
        if (value.length() >= 10) {
            return LocalDate.parse(value.substring(0, 10)).atStartOfDay();
        }
        return LocalDateTime.MIN;
    }

    private static LocalDate parseDay(String raw) {
        if (raw == null || raw.length() < 10) {
            return null;
        }
        try {
            return LocalDate.parse(raw.substring(0, 10));
        } catch (Exception ex) {
            return null;
        }
    }

    private static String decode(String title) {
        if (title == null) {
            return "";
        }
        return decodeEntities(title).replace('\u00a0', ' ').trim();
    }

    static String decodeEntities(String text) {
        if (text == null || text.isEmpty()) {
            return "";
        }
        String out = text
                .replace("&nbsp;", " ")
                .replace("&quot;", "\"")
                .replace("&laquo;", "«")
                .replace("&raquo;", "»")
                .replace("&ndash;", "–")
                .replace("&mdash;", "—")
                .replace("&shy;", "")
                .replace("&#173;", "");
        out = replaceNumericEntities(out);
        return out.replace("&amp;", "&");
    }

    private static String replaceNumericEntities(String text) {
        StringBuilder out = new StringBuilder(text.length());
        int i = 0;
        while (i < text.length()) {
            int amp = text.indexOf("&#", i);
            if (amp < 0) {
                out.append(text, i, text.length());
                break;
            }
            out.append(text, i, amp);
            int end = text.indexOf(';', amp + 2);
            if (end < 0 || end - amp > 10) {
                out.append(text.charAt(amp));
                i = amp + 1;
                continue;
            }
            String body = text.substring(amp + 2, end);
            try {
                int code = body.startsWith("x") || body.startsWith("X")
                        ? Integer.parseInt(body.substring(1), 16)
                        : Integer.parseInt(body, 10);
                if (code == 0xAD) {
                    // soft hyphen
                } else if (Character.isValidCodePoint(code)) {
                    out.appendCodePoint(code);
                } else {
                    out.append(text, amp, end + 1);
                }
            } catch (NumberFormatException ex) {
                out.append(text, amp, end + 1);
            }
            i = end + 1;
        }
        return out.toString();
    }

    private static String text(JsonNode row, int idx) {
        if (row == null || idx < 0 || idx >= row.size() || row.get(idx).isNull()) {
            return "";
        }
        return row.get(idx).asText("");
    }

    private static int indexOf(JsonNode columns, String name) {
        for (int i = 0; i < columns.size(); i++) {
            if (name.equalsIgnoreCase(columns.get(i).asText())) {
                return i;
            }
        }
        return -1;
    }

    record Notice(String id, String kind, String title, String publishedAt, String summary, String url) {
        Map<String, Object> toMap() {
            Map<String, Object> m = new LinkedHashMap<>();
            m.put("id", id);
            m.put("kind", kind);
            m.put("title", title);
            m.put("publishedAt", publishedAt);
            m.put("summary", summary);
            m.put("url", url);
            return m;
        }
    }
}
