package com.moex.cointegration.service;

import com.fasterxml.jackson.databind.ObjectMapper;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import java.nio.file.Files;
import java.nio.file.Path;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

class LessonShareSanitizerTest {

    @TempDir
    Path data;

    @Test
    void closedLessonDropsSecretsAndOpenTrades() {
        Map<String, Object> open = new LinkedHashMap<>();
        open.put("instrument", "BRF7");
        open.put("side", "SELL");
        open.put("openedAt", "2026-12-24T15:45+03:00");
        open.put("pnlRub", -10);
        assertNull(LessonShareSanitizer.closedLesson("trend-paper-voided-archive.json", open));

        Map<String, Object> closed = new LinkedHashMap<>(open);
        closed.put("closedAt", "2026-12-24T16:00+03:00");
        closed.put("accountId", "12345");
        closed.put("token", "secret");
        closed.put("email", "user@example.com");
        closed.put("notes", "Bearer abc.def");
        Map<String, Object> clean = LessonShareSanitizer.closedLesson("trend-paper-voided-archive.json", closed);
        assertFalse(clean.containsKey("accountId"));
        assertFalse(clean.containsKey("token"));
        assertFalse(clean.containsKey("email"));
        assertFalse(clean.containsKey("notes"));
        assertEquals("BRF7", clean.get("instrument"));
    }

    @Test
    void inboxKeepsRepeatsOutAndAddsOnlyApprovedLessons() throws Exception {
        LessonInboxService inbox = new LessonInboxService(new ObjectMapper(), false, true, "inbox-token", data.toString());
        Map<String, Object> trade = new LinkedHashMap<>();
        trade.put("instrument", "BRF7");
        trade.put("side", "SELL");
        trade.put("openedAt", "2026-12-24T15:45+03:00");
        trade.put("closedAt", "2026-12-24T16:00+03:00");
        trade.put("entryPrice", 90.27);
        trade.put("exitPrice", 90.45);
        trade.put("pnlRub", -120.75);
        trade.put("accountId", "999");
        Map<String, Object> body = Map.of("books", Map.of(
                "trend-paper-voided-archive.json", List.of(trade, trade)
        ));
        Map<String, Object> first = inbox.receive(body);
        assertEquals(1, first.get("accepted"));
        assertEquals(1, first.get("duplicates"));
        assertFalse(Files.exists(data.resolve("trend-paper-voided-archive.json")));

        Map<String, Object> again = inbox.receive(body);
        assertEquals(0, again.get("accepted"));
        assertEquals(2, again.get("duplicates"));

        @SuppressWarnings("unchecked")
        List<Map<String, Object>> pending = (List<Map<String, Object>>) inbox.pending().get("pending");
        assertEquals(1, pending.size());
        String fingerprint = String.valueOf(pending.get(0).get("fingerprint"));
        Map<String, Object> approved = inbox.decide("trend-paper-voided-archive.json", fingerprint, true);
        assertEquals(true, approved.get("ok"));
        String book = Files.readString(data.resolve("trend-paper-voided-archive.json"));
        assertTrue(book.contains("BRF7"));
        assertFalse(book.contains("999"));
        assertFalse(book.contains("accountId"));
    }
}
