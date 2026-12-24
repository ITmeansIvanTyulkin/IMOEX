package com.moex.cointegration.service;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ArrayNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Service;

import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import java.time.Instant;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * Operator inbox for closed lessons sent by users who allowed the transfer.
 * Incoming rows stay pending until they are approved. Only approved rows
 * are added to the robot lesson books.
 */
@Service
public class LessonInboxService {

    private final ObjectMapper mapper;
    private final boolean desktop;
    private final boolean inboxEnabled;
    private final String inboxToken;
    private final Path dataDir;

    public LessonInboxService(
            ObjectMapper mapper,
            @Value("${trinity.desktop.enabled:false}") boolean desktop,
            @Value("${trinity.lessons.inbox-enabled:false}") boolean inboxEnabled,
            @Value("${trinity.lessons.inbox-token:}") String inboxToken,
            @Value("${imoex.data-dir:data}") String dataDir
    ) {
        this.mapper = mapper;
        this.desktop = desktop;
        this.inboxEnabled = inboxEnabled;
        this.inboxToken = inboxToken == null ? "" : inboxToken.trim();
        this.dataDir = Path.of(dataDir == null || dataDir.isBlank() ? "data" : dataDir).toAbsolutePath().normalize();
    }

    public boolean acceptsUploads() {
        return !desktop && inboxEnabled && !inboxToken.isBlank();
    }

    public boolean tokenMatches(String presented) {
        return acceptsUploads() && inboxToken.equals(presented == null ? "" : presented.trim());
    }

    public synchronized Map<String, Object> receive(Map<String, Object> body) {
        Map<String, Object> out = new LinkedHashMap<>();
        if (!acceptsUploads()) {
            out.put("ok", false);
            out.put("message", "Приём уроков выключен.");
            return out;
        }
        Object books = body == null ? null : body.get("books");
        if (!(books instanceof Map<?, ?> map)) {
            out.put("ok", false);
            out.put("message", "Нет книг уроков.");
            return out;
        }
        ObjectNode inbox = readInbox();
        int accepted = 0;
        int duplicates = 0;
        int rejected = 0;
        for (String book : LessonShareSanitizer.BOOKS) {
            Object rows = map.get(book);
            if (!(rows instanceof List<?> list)) {
                continue;
            }
            ArrayNode pending = array(inbox, book);
            for (Object row : list) {
                if (!(row instanceof Map<?, ?> raw)) {
                    rejected++;
                    continue;
                }
                Map<String, Object> clean = LessonShareSanitizer.closedLesson(book, cast(raw));
                if (clean == null) {
                    rejected++;
                    continue;
                }
                String fingerprint = String.valueOf(clean.get("id"));
                if (known(book, fingerprint, pending)) {
                    duplicates++;
                    continue;
                }
                ObjectNode item = mapper.createObjectNode();
                item.put("fingerprint", fingerprint);
                item.put("status", "pending");
                item.put("receivedAt", Instant.now().toString());
                item.set("trade", mapper.valueToTree(clean));
                pending.add(item);
                accepted++;
            }
        }
        writeInbox(inbox);
        out.put("ok", true);
        out.put("accepted", accepted);
        out.put("duplicates", duplicates);
        out.put("rejected", rejected);
        return out;
    }

    public synchronized Map<String, Object> pending() {
        Map<String, Object> out = new LinkedHashMap<>();
        out.put("inbox", acceptsUploads());
        List<Map<String, Object>> rows = new ArrayList<>();
        if (acceptsUploads()) {
            ObjectNode inbox = readInbox();
            for (String book : LessonShareSanitizer.BOOKS) {
                for (JsonNode item : array(inbox, book)) {
                    if (!"pending".equals(item.path("status").asText())) {
                        continue;
                    }
                    Map<String, Object> row = new LinkedHashMap<>();
                    row.put("book", book);
                    row.put("fingerprint", item.path("fingerprint").asText());
                    row.put("receivedAt", item.path("receivedAt").asText());
                    JsonNode trade = item.path("trade");
                    row.put("instrument", trade.path("instrument").asText());
                    row.put("side", trade.path("side").asText());
                    row.put("openedAt", trade.path("openedAt").asText());
                    row.put("closedAt", trade.path("closedAt").asText());
                    row.put("pnlRub", trade.path("pnlRub").asDouble());
                    row.put("exitReason", trade.path("exitReason").asText());
                    rows.add(row);
                }
            }
        }
        out.put("pending", rows);
        return out;
    }

    public synchronized Map<String, Object> decide(String book, String fingerprint, boolean approve) {
        Map<String, Object> out = new LinkedHashMap<>();
        if (!acceptsUploads() || book == null || fingerprint == null || !LessonShareSanitizer.BOOKS.contains(book)) {
            out.put("ok", false);
            out.put("message", "Запись не найдена.");
            return out;
        }
        ObjectNode inbox = readInbox();
        ArrayNode pending = array(inbox, book);
        for (JsonNode item : pending) {
            if (!fingerprint.equals(item.path("fingerprint").asText()) || !"pending".equals(item.path("status").asText())) {
                continue;
            }
            ((ObjectNode) item).put("status", approve ? "approved" : "rejected");
            ((ObjectNode) item).put("decidedAt", Instant.now().toString());
            if (approve) {
                mergeApproved(book, item.path("trade"));
            }
            writeInbox(inbox);
            out.put("ok", true);
            out.put("status", approve ? "approved" : "rejected");
            return out;
        }
        out.put("ok", false);
        out.put("message", "Запись не найдена.");
        return out;
    }

    private void mergeApproved(String book, JsonNode trade) {
        try {
            Path file = dataDir.resolve(book);
            Files.createDirectories(dataDir);
            ObjectNode root;
            if (Files.isRegularFile(file)) {
                JsonNode parsed = mapper.readTree(file.toFile());
                root = parsed != null && parsed.isObject() ? (ObjectNode) parsed : mapper.createObjectNode();
            } else {
                root = mapper.createObjectNode();
                root.put("note", "Robot lesson book. Approved shared lessons are appended after review.");
            }
            ArrayNode trades = root.withArray("trades");
            String fingerprint = trade.path("id").asText();
            for (JsonNode existing : trades) {
                if (fingerprint.equals(LessonShareSanitizer.fingerprint(book, mapper.convertValue(existing, Map.class)))) {
                    return;
                }
            }
            trades.add(trade);
            Path tmp = dataDir.resolve(book + ".tmp");
            mapper.writerWithDefaultPrettyPrinter().writeValue(tmp.toFile(), root);
            Files.move(tmp, file, StandardCopyOption.REPLACE_EXISTING, StandardCopyOption.ATOMIC_MOVE);
        } catch (Exception ex) {
            throw new IllegalStateException("не удалось добавить проверенный урок", ex);
        }
    }

    private boolean known(String book, String fingerprint, ArrayNode pending) {
        for (JsonNode item : pending) {
            if (fingerprint.equals(item.path("fingerprint").asText())) {
                return true;
            }
        }
        Path file = dataDir.resolve(book);
        if (!Files.isRegularFile(file)) {
            return false;
        }
        try {
            JsonNode trades = mapper.readTree(file.toFile()).path("trades");
            for (JsonNode trade : trades) {
                Map<String, Object> row = mapper.convertValue(trade, Map.class);
                if (fingerprint.equals(LessonShareSanitizer.fingerprint(book, row))) {
                    return true;
                }
            }
        } catch (Exception ignored) {
            return false;
        }
        return false;
    }

    private ObjectNode readInbox() {
        Path file = inboxFile();
        if (!Files.isRegularFile(file)) {
            return mapper.createObjectNode();
        }
        try {
            JsonNode parsed = mapper.readTree(file.toFile());
            return parsed != null && parsed.isObject() ? (ObjectNode) parsed : mapper.createObjectNode();
        } catch (Exception ex) {
            return mapper.createObjectNode();
        }
    }

    private void writeInbox(ObjectNode inbox) {
        try {
            Files.createDirectories(inboxFile().getParent());
            Path tmp = inboxFile().resolveSibling("lesson-inbox.json.tmp");
            mapper.writerWithDefaultPrettyPrinter().writeValue(tmp.toFile(), inbox);
            Files.move(tmp, inboxFile(), StandardCopyOption.REPLACE_EXISTING, StandardCopyOption.ATOMIC_MOVE);
        } catch (Exception ex) {
            throw new IllegalStateException("не удалось сохранить входящие уроки", ex);
        }
    }

    private Path inboxFile() {
        return dataDir.resolve("lesson-inbox").resolve("lesson-inbox.json");
    }

    private ArrayNode array(ObjectNode inbox, String book) {
        JsonNode node = inbox.get(book);
        if (node instanceof ArrayNode array) {
            return array;
        }
        return inbox.putArray(book);
    }

    @SuppressWarnings("unchecked")
    private static Map<String, Object> cast(Map<?, ?> raw) {
        return (Map<String, Object>) raw;
    }
}
