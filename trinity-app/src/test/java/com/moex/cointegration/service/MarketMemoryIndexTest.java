package com.moex.cointegration.service;

import org.junit.jupiter.api.Test;

import java.util.List;
import java.util.Map;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;

class MarketMemoryIndexTest {

    @Test
    void botShelfCountsReturnAwayAndBreak() {
        MarketMemoryIndex.Zone top = new MarketMemoryIndex.Zone(90.55, 90.70);
        MarketMemoryIndex.Zone bot = new MarketMemoryIndex.Zone(90.08, 90.23);
        MarketMemoryIndex.Query q = new MarketMemoryIndex.Query(90.18, top, bot, "FLAT", 1, "BRF7");
        List<MarketMemoryIndex.Case> cases = List.of(
                cse("2026-12-01T11:00", 90.16, "BOT", "FLAT", bot, top, 90.20),
                cse("2026-12-02T11:00", 90.15, "BOT", "FLAT", bot, top, 90.40),
                cse("2026-12-03T11:00", 90.14, "BOT", "FLAT", bot, top, 90.02),
                cse("2026-12-03T11:10", 90.14, "BOT", "FLAT", bot, top, 90.41),
                cse("2026-12-04T12:00", 90.60, "TOP", "FLAT", bot, top, 90.50)
        );
        Map<String, Object> found = MarketMemoryIndex.search(q, cases);
        assertEquals("BOT", found.get("shelf"));
        assertEquals(3, found.get("n"));
        @SuppressWarnings("unchecked")
        Map<String, Integer> outcomes = (Map<String, Integer>) found.get("outcomes");
        assertEquals(1, outcomes.get("вернулась к полке"));
        assertEquals(1, outcomes.get("ушла выше"));
        assertEquals(1, outcomes.get("прошла полку вниз"));
        assertTrue(String.valueOf(found.get("note")).contains("не прогноз"));
    }

    private static MarketMemoryIndex.Case cse(
            String t, double close, String shelf, String htf,
            MarketMemoryIndex.Zone bot, MarketMemoryIndex.Zone top, double after
    ) {
        return new MarketMemoryIndex.Case(
                t, "BRF7", close, shelf, htf, 0, top, bot, after,
                MarketMemoryIndex.movePts(close, after));
    }
}
