package com.moex.cointegration.service;

import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.HexFormat;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.regex.Pattern;

/**
 * Closed robot lessons prepared for transfer.
 * Login, tokens, account numbers and unknown fields are dropped.
 * Repeats are recognized by the trading situation, not by a local record id.
 */
final class LessonShareSanitizer {

    static final List<String> BOOKS = RobotLessonsService.BOOKS;

    private static final Set<String> TRADE_FIELDS = Set.of(
            "playbookId", "instrument", "side", "mode", "tag", "qty", "plannedQty",
            "entryPrice", "exitPrice", "stopLoss", "tp1", "tp2",
            "openedAt", "closedAt", "exitReason", "slKind", "pnlRub", "notes",
            "autoLesson", "lessonOnly", "lessonReason", "preferArmLesson", "processLesson",
            "softEffect", "voidReason", "voidedAt", "keptOnStatement", "recordedAt"
    );
    private static final Set<String> CONTEXT_FIELDS = Set.of(
            "barTime", "checklist", "clusterPts", "counterTrend", "delta", "dfTrigger", "dfWhy",
            "domAskLots5", "domBidLots5", "domImbalance", "emptyShelf", "exit", "fix", "footprint",
            "footprintBias", "gapDirection", "gapOpen", "gapPoints", "gapPriorClose", "htf", "macro",
            "mode", "moveAfter", "planTs", "playbookId", "priorBias", "regime", "sessionPhase", "shelf",
            "side", "softMatch", "softNeutral", "softOverlap", "softPreferArm", "softProcess",
            "softSizeMult", "ticker", "touchQ", "wrongGate"
    );
    private static final Pattern SECRET_KEY = Pattern.compile(
            "login|email|password|token|account|secret|authorization|cookie|userid|phone|refresh",
            Pattern.CASE_INSENSITIVE);
    private static final Pattern SECRET_VALUE = Pattern.compile(
            "(?i)(bearer\\s+[a-z0-9._\\-]+|eyJ[a-zA-Z0-9_\\-]{20,}\\.[a-zA-Z0-9._\\-]+)");

    private LessonShareSanitizer() {
    }

    static Map<String, Object> closedLesson(String book, Map<String, Object> raw) {
        if (raw == null || !BOOKS.contains(book)) {
            return null;
        }
        String closedAt = text(raw.get("closedAt"));
        String openedAt = text(raw.get("openedAt"));
        String instrument = text(raw.get("instrument"));
        String side = text(raw.get("side"));
        if (closedAt.isEmpty() || openedAt.isEmpty() || instrument.isEmpty() || side.isEmpty()) {
            return null;
        }
        if (!(raw.get("pnlRub") instanceof Number)) {
            return null;
        }
        Map<String, Object> clean = new LinkedHashMap<>();
        for (String field : TRADE_FIELDS) {
            if (!raw.containsKey(field) || SECRET_KEY.matcher(field).find()) {
                continue;
            }
            Object value = cleanValue(raw.get(field));
            if (value != null) {
                clean.put(field, value);
            }
        }
        Object context = raw.get("contextAtEnter");
        if (context instanceof Map<?, ?> map) {
            Map<String, Object> kept = new LinkedHashMap<>();
            for (String field : CONTEXT_FIELDS) {
                if (!map.containsKey(field) || SECRET_KEY.matcher(field).find()) {
                    continue;
                }
                Object value = cleanValue(map.get(field));
                if (value != null) {
                    kept.put(field, value);
                }
            }
            if (!kept.isEmpty()) {
                clean.put("contextAtEnter", kept);
            }
        }
        clean.put("instrument", instrument);
        clean.put("side", side);
        clean.put("openedAt", openedAt);
        clean.put("closedAt", closedAt);
        clean.put("pnlRub", raw.get("pnlRub"));
        clean.put("id", fingerprint(book, clean));
        return clean;
    }

    static String fingerprint(String book, Map<String, Object> trade) {
        String raw = String.join("|",
                book,
                text(trade.get("instrument")),
                text(trade.get("side")).toUpperCase(Locale.ROOT),
                text(trade.get("openedAt")),
                text(trade.get("closedAt")),
                text(trade.get("entryPrice")),
                text(trade.get("exitPrice")),
                text(trade.get("pnlRub")));
        try {
            byte[] digest = MessageDigest.getInstance("SHA-256").digest(raw.getBytes(StandardCharsets.UTF_8));
            return HexFormat.of().formatHex(digest);
        } catch (Exception ex) {
            return raw;
        }
    }

    private static Object cleanValue(Object value) {
        if (value == null) {
            return null;
        }
        if (value instanceof Number || value instanceof Boolean) {
            return value;
        }
        if (value instanceof String text) {
            String trimmed = text.trim();
            if (trimmed.isEmpty() || SECRET_VALUE.matcher(trimmed).find()) {
                return null;
            }
            return trimmed.length() > 2000 ? trimmed.substring(0, 2000) : trimmed;
        }
        return null;
    }

    private static String text(Object value) {
        return value == null ? "" : String.valueOf(value).trim();
    }
}
