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
        MarketMemoryIndex.Query q = new MarketMemoryIndex.Query(90.18, top, bot, "FLAT", 1, "BRF7", "2026-12-21T11:40");
        List<MarketMemoryIndex.Case> cases = List.of(
                cse("2026-12-01T11:00", 90.16, "BOT", "FLAT", bot, top, 90.20),
                cse("2026-12-02T11:00", 90.15, "BOT", "FLAT", bot, top, 90.40),
                cse("2026-12-03T11:00", 90.14, "BOT", "FLAT", bot, top, 90.02),
                cse("2026-12-03T11:10", 90.14, "BOT", "FLAT", bot, top, 90.41),
                cse("2026-12-04T12:00", 90.60, "TOP", "FLAT", bot, top, 90.50),
                cse("2026-12-05T15:00", 90.15, "BOT", "FLAT", bot, top, 90.40),
                cse("2026-12-08T11:30", 90.40, "BOT", "FLAT", bot, top, 90.45),
                cse("2026-12-09T11:00", 90.16, "BOT", "FLAT", bot, top, 90.20),
                cse("2026-12-10T11:00", 90.15, "BOT", "FLAT", bot, top, 90.40),
                cse("2026-12-11T11:00", 90.14, "BOT", "FLAT", bot, top, 90.02),
                cse("2026-12-14T11:00", 90.16, "BOT", "FLAT", bot, top, 90.20),
                cse("2026-12-15T11:00", 90.15, "BOT", "FLAT", bot, top, 90.40),
                cse("2026-12-16T11:00", 90.14, "BOT", "FLAT", bot, top, 90.02)
        );
        Map<String, Object> found = MarketMemoryIndex.search(q, cases);
        assertEquals("BOT", found.get("shelf"));
        assertEquals(9, found.get("n"));
        @SuppressWarnings("unchecked")
        Map<String, Integer> outcomes = (Map<String, Integer>) found.get("outcomes");
        assertEquals(3, outcomes.get("вернулась к полке"));
        assertEquals(3, outcomes.get("ушла выше"));
        assertEquals(3, outcomes.get("прошла полку вниз"));
        assertTrue(String.valueOf(found.get("note")).contains("не прогноз"));
        assertEquals(true, found.get("even"));
        assertTrue(String.valueOf(found.get("verdictRu")).contains("полка не решила"));
        @SuppressWarnings("unchecked")
        List<String> matchedBy = (List<String>) found.get("matchedBy");
        assertTrue(matchedBy.contains("день, 11:00–14:00"));
        assertTrue(matchedBy.contains("цена внутри полосы"));
    }

    @Test
    void sessionPhaseAndDistanceBuckets() {
        assertEquals("DAY", MarketMemoryIndex.sessionPhase("2026-12-21T11:40:00+03:00"));
        assertEquals("EARLY", MarketMemoryIndex.sessionPhase("2026-12-21T09:15"));
        assertEquals("EVENING", MarketMemoryIndex.sessionPhase("2026-12-21T19:10"));
        MarketMemoryIndex.Zone bot = new MarketMemoryIndex.Zone(89.60, 89.75);
        assertEquals("INSIDE", MarketMemoryIndex.distanceBucket(89.70, "BOT", null, bot));
        assertEquals("ABOVE_5", MarketMemoryIndex.distanceBucket(89.80, "BOT", null, bot));
        assertEquals("ABOVE_12", MarketMemoryIndex.distanceBucket(89.84, "BOT", null, bot));
        assertEquals("BELOW_5", MarketMemoryIndex.distanceBucket(89.57, "BOT", null, bot));
    }

    @Test
    void previousTradingDaySkipsWeekendOnlyReading() {
        MarketMemoryIndex.Zone top = new MarketMemoryIndex.Zone(89.56, 89.71);
        MarketMemoryIndex.Zone bot = new MarketMemoryIndex.Zone(89.21, 89.36);
        List<MarketDayReview.Reading> rows = List.of(
                new MarketDayReview.Reading("2026-12-18T11:05", "BRF7", 89.32, "BOT", top, bot,
                        false, false, "ENTER", "LONG", "ONE_SETUP lock active BUY BOUNCE", 89.10, true),
                new MarketDayReview.Reading("2026-12-19T12:00", "BRF7", 89.30, "BOT", top, bot,
                        false, false, "SKIP", "NONE", "session edge: weekend — new setups Mon–Fri only", 89.30, true)
        );
        Map<String, Object> review = MarketDayReview.build("2026-12-21T11:40", rows);
        assertEquals("2026-12-18", review.get("day"));
        @SuppressWarnings("unchecked")
        List<Map<String, Object>> episodes = (List<Map<String, Object>>) review.get("episodes");
        assertEquals(1, episodes.size());
        assertTrue(String.valueOf(episodes.get(0).get("reading")).contains("покупку от отбоя"));
        assertEquals("прошла полку вниз", episodes.get(0).get("outcomeRu"));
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
