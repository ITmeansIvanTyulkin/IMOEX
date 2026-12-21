package com.moex.cointegration.service;

import java.time.LocalDateTime;
import java.time.format.DateTimeFormatter;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;

/**
 * Analog search over labeled Exclusive / BRM decisions.
 * Counts what price did after similar shelf situations. Not a forecast and not a robot gate.
 */
public final class MarketMemoryIndex {

    public static final int HORIZON_BARS = 8;
    public static final int WEAK_BELOW = 8;
    public static final int SHOW_CASES = 5;
    private static final int DEDUP_MINUTES = 30;
    private static final double POINT = 0.01;
    private static final double NEAR = 0.12;

    private MarketMemoryIndex() {
    }

    public record Zone(double low, double high) {
        boolean finite() {
            return Double.isFinite(low) && Double.isFinite(high) && high >= low;
        }
    }

    public record Case(
            String barTime,
            String instrument,
            double close,
            String shelf,
            String htf,
            int domSign,
            Zone top,
            Zone bot,
            double closeAfter,
            int movePts
    ) {
    }

    public record Query(
            double close,
            Zone top,
            Zone bot,
            String htf,
            int domSign,
            String instrument,
            String barTime
    ) {
        public Query(double close, Zone top, Zone bot, String htf, int domSign, String instrument) {
            this(close, top, bot, htf, domSign, instrument, "");
        }
    }

    public static String shelfOf(double close, Zone top, Zone bot) {
        boolean nearBot = bot != null && bot.finite() && close <= bot.high() + NEAR;
        boolean nearTop = top != null && top.finite() && close >= top.low() - NEAR;
        if (nearBot && nearTop) {
            double dBot = Math.abs(close - mid(bot));
            double dTop = Math.abs(close - mid(top));
            return dBot <= dTop ? "BOT" : "TOP";
        }
        if (nearBot) {
            return "BOT";
        }
        if (nearTop) {
            return "TOP";
        }
        return "MID";
    }

    public static String shelfRu(String shelf) {
        return switch (shelf == null ? "" : shelf) {
            case "BOT" -> "нижняя полка";
            case "TOP" -> "верхняя полка";
            default -> "между полками";
        };
    }

    public static String outcomeRu(Case c) {
        if (c == null) {
            return "";
        }
        double after = c.closeAfter();
        if ("BOT".equals(c.shelf()) && c.bot() != null && c.bot().finite()) {
            if (after < c.bot().low() - 0.02) {
                return "прошла полку вниз";
            }
            if (after <= c.bot().high() + NEAR) {
                return "вернулась к полке";
            }
            return "ушла выше";
        }
        if ("TOP".equals(c.shelf()) && c.top() != null && c.top().finite()) {
            if (after > c.top().high() + 0.02) {
                return "прошла полку вверх";
            }
            if (after >= c.top().low() - NEAR) {
                return "вернулась к полке";
            }
            return "ушла ниже";
        }
        if (c.movePts() >= 6) {
            return "ушла выше";
        }
        if (c.movePts() <= -6) {
            return "ушла ниже";
        }
        return "осталась рядом";
    }

    public static Map<String, Object> search(Query query, List<Case> cases) {
        Map<String, Object> out = new LinkedHashMap<>();
        String shelf = shelfOf(query.close(), query.top(), query.bot());
        String htf = normHtf(query.htf());
        String phase = sessionPhase(query.barTime());
        String distance = distanceBucket(query.close(), shelf, query.top(), query.bot());
        List<Case> pool = new ArrayList<>();
        if (cases != null) {
            for (Case c : cases) {
                if (c == null || !shelf.equals(c.shelf())) {
                    continue;
                }
                if (!phase.isEmpty() && !phase.equals(sessionPhase(c.barTime()))) {
                    continue;
                }
                if (!distance.equals(distanceBucket(c.close(), c.shelf(), c.top(), c.bot()))) {
                    continue;
                }
                pool.add(c);
            }
        }
        // Narrow match: same shelf, same part of the session, same distance to the shelf.
        // Other parts of the session are not mixed back in when the count is small.
        List<Case> matched = dedup(pool);
        boolean relaxed = false;
        String prefer = query.instrument() == null ? "" : query.instrument().trim().toUpperCase(Locale.ROOT);
        int wantDom = query.domSign();
        matched.sort((a, b) -> {
            int ia = prefer.isEmpty() || prefer.equalsIgnoreCase(a.instrument()) ? 0 : 1;
            int ib = prefer.isEmpty() || prefer.equalsIgnoreCase(b.instrument()) ? 0 : 1;
            if (ia != ib) {
                return Integer.compare(ia, ib);
            }
            if (wantDom != 0) {
                int da = a.domSign() == wantDom ? 0 : 1;
                int db = b.domSign() == wantDom ? 0 : 1;
                if (da != db) {
                    return Integer.compare(da, db);
                }
            }
            return b.barTime().compareTo(a.barTime());
        });

        Map<String, Integer> tally = new LinkedHashMap<>();
        for (Case c : matched) {
            String key = outcomeRu(c);
            tally.put(key, tally.getOrDefault(key, 0) + 1);
        }
        List<Map<String, Object>> shown = new ArrayList<>();
        for (int i = 0; i < matched.size() && shown.size() < SHOW_CASES; i++) {
            Case c = matched.get(i);
            Map<String, Object> row = new LinkedHashMap<>();
            row.put("barTime", c.barTime());
            row.put("instrument", c.instrument());
            row.put("close", c.close());
            row.put("shelf", c.shelf());
            row.put("outcomeRu", outcomeRu(c));
            row.put("movePts", c.movePts());
            shown.add(row);
        }

        List<String> matchedBy = new ArrayList<>();
        matchedBy.add(shelfRu(shelf));
        if (!phase.isEmpty()) {
            matchedBy.add(sessionPhaseRu(phase));
        }
        matchedBy.add(distanceRu(distance, shelf));

        boolean even = false;
        int topCount = 0;
        String topOutcome = "";
        for (Map.Entry<String, Integer> e : tally.entrySet()) {
            if (e.getValue() > topCount) {
                topCount = e.getValue();
                topOutcome = e.getKey();
            }
        }
        if (matched.size() >= WEAK_BELOW && tally.size() > 1 && topCount * 100 < matched.size() * 45) {
            even = true;
        } else if (matched.size() >= WEAK_BELOW && tally.size() > 1 && topCount * 2 == matched.size()) {
            int second = 0;
            for (Map.Entry<String, Integer> e : tally.entrySet()) {
                if (!e.getKey().equals(topOutcome) && e.getValue() > second) {
                    second = e.getValue();
                }
            }
            if ((topCount - second) * 10 <= matched.size()) {
                even = true;
            }
        }
        String verdict;
        if (matched.isEmpty()) {
            verdict = "В истории нет законченных случаев с той же частью сессии и тем же расстоянием до полки.";
        } else if (matched.size() < WEAK_BELOW) {
            verdict = "Таких случаев мало, поэтому по ним нельзя сказать, решила ли полка следующие "
                    + HORIZON_BARS + " свечей.";
        } else if (even) {
            verdict = "Через " + HORIZON_BARS + " свечей полка не решила: исходы разошлись почти поровну.";
        } else {
            verdict = "Через " + HORIZON_BARS + " свечей чаще всего цена " + topOutcome
                    + " — " + topCount + " из " + matched.size() + ".";
        }

        out.put("shelf", shelf);
        out.put("shelfRu", shelfRu(shelf));
        out.put("htf", htf);
        out.put("sessionPhase", phase);
        out.put("sessionPhaseRu", sessionPhaseRu(phase));
        out.put("distance", distance);
        out.put("distanceRu", distanceRu(distance, shelf));
        out.put("matchedBy", matchedBy);
        out.put("relaxed", relaxed);
        out.put("n", matched.size());
        out.put("weak", matched.size() < WEAK_BELOW);
        out.put("even", even);
        out.put("verdictRu", verdict);
        out.put("horizonBars", HORIZON_BARS);
        out.put("outcomes", tally);
        out.put("cases", shown);
        out.put("note", "Счёт прошлых случаев через 8 свечей. Это не прогноз и не сигнал робота.");
        return out;
    }

    static List<Case> dedup(List<Case> in) {
        List<Case> sorted = new ArrayList<>(in);
        sorted.sort(Comparator.comparing(Case::barTime));
        List<Case> out = new ArrayList<>();
        LocalDateTime prev = null;
        String prevShelf = null;
        for (Case c : sorted) {
            LocalDateTime t = parseTime(c.barTime());
            if (t == null) {
                continue;
            }
            if (prev != null && c.shelf().equals(prevShelf)
                    && java.time.Duration.between(prev, t).toMinutes() < DEDUP_MINUTES) {
                continue;
            }
            out.add(c);
            prev = t;
            prevShelf = c.shelf();
        }
        return out;
    }

    public static int movePts(double from, double to) {
        if (!Double.isFinite(from) || !Double.isFinite(to) || from <= 0) {
            return 0;
        }
        return (int) Math.round((to - from) / POINT);
    }

    public static int domSign(Double bidLots, Double askLots) {
        if (bidLots == null || askLots == null || !Double.isFinite(bidLots) || !Double.isFinite(askLots)) {
            return 0;
        }
        double sum = bidLots + askLots;
        if (sum <= 0) {
            return 0;
        }
        double skew = (bidLots - askLots) / sum;
        if (skew >= 0.15) {
            return 1;
        }
        if (skew <= -0.15) {
            return -1;
        }
        return 0;
    }

    /** Part of the MOEX session by Moscow clock of the bar. */
    public static String sessionPhase(String barTime) {
        if (barTime == null || barTime.length() < 16) {
            return "";
        }
        String hm = barTime.substring(11, 16);
        if (hm.compareTo("00:00") < 0 || !hm.matches("\\d{2}:\\d{2}")) {
            return "";
        }
        if (hm.compareTo("10:00") < 0) {
            return "EARLY";
        }
        if (hm.compareTo("11:00") < 0) {
            return "OPEN";
        }
        if (hm.compareTo("14:00") < 0) {
            return "DAY";
        }
        if (hm.compareTo("18:45") < 0) {
            return "AFTERNOON";
        }
        return "EVENING";
    }

    public static String sessionPhaseRu(String phase) {
        return switch (phase == null ? "" : phase) {
            case "EARLY" -> "часть сессии до 10:00";
            case "OPEN" -> "открытие, 10:00–11:00";
            case "DAY" -> "день, 11:00–14:00";
            case "AFTERNOON" -> "вторая половина дня, 14:00–18:45";
            case "EVENING" -> "вечерняя сессия, после 18:45";
            default -> "";
        };
    }

    /**
     * Where price sits relative to its shelf: inside the band, or outside on one side
     * within a distance bucket measured in points of 0.01.
     */
    public static String distanceBucket(double close, String shelf, Zone top, Zone bot) {
        if (!Double.isFinite(close)) {
            return "UNKNOWN";
        }
        Zone z = "TOP".equals(shelf) ? top : ("BOT".equals(shelf) ? bot : null);
        if (z == null || !z.finite()) {
            double best = Double.POSITIVE_INFINITY;
            if (top != null && top.finite()) {
                best = Math.min(best, gap(close, top));
            }
            if (bot != null && bot.finite()) {
                best = Math.min(best, gap(close, bot));
            }
            if (!Double.isFinite(best)) {
                return "UNKNOWN";
            }
            return "MID_" + widthBucket(best);
        }
        if (close >= z.low() && close <= z.high()) {
            return "INSIDE";
        }
        String side = close < z.low() ? "BELOW" : "ABOVE";
        return side + "_" + widthBucket(gap(close, z));
    }

    static String distanceRu(String bucket, String shelf) {
        if (bucket == null || bucket.isBlank() || "UNKNOWN".equals(bucket)) {
            return "расстояние до полки не определено";
        }
        if ("INSIDE".equals(bucket)) {
            return "цена внутри полосы";
        }
        String[] parts = bucket.split("_", 2);
        String side = switch (parts[0]) {
            case "BELOW" -> "ниже полосы";
            case "ABOVE" -> "выше полосы";
            case "MID" -> "от ближайшей полки";
            default -> "от полосы";
        };
        String width = parts.length > 1 ? switch (parts[1]) {
            case "5" -> "на 1–5 пунктов";
            case "12" -> "на 6–12 пунктов";
            case "30" -> "на 13–30 пунктов";
            case "FAR" -> "дальше 30 пунктов";
            default -> "";
        } : "";
        return ("цена " + side + " " + width).trim();
    }

    private static double gap(double close, Zone z) {
        if (close < z.low()) {
            return z.low() - close;
        }
        if (close > z.high()) {
            return close - z.high();
        }
        return 0;
    }

    private static String widthBucket(double distance) {
        int pts = (int) Math.round(distance / POINT);
        if (pts <= 5) {
            return "5";
        }
        if (pts <= 12) {
            return "12";
        }
        if (pts <= 30) {
            return "30";
        }
        return "FAR";
    }

    static String normHtf(String htf) {
        if (htf == null || htf.isBlank() || "?".equals(htf)) {
            return "";
        }
        return htf.trim().toUpperCase(Locale.ROOT);
    }

    static String htfRu(String htf) {
        return switch (htf) {
            case "UP" -> "вверх";
            case "DOWN" -> "вниз";
            case "FLAT" -> "боком";
            default -> htf;
        };
    }

    static LocalDateTime parseTime(String raw) {
        if (raw == null || raw.isBlank()) {
            return null;
        }
        String s = raw.trim();
        if (s.length() >= 16) {
            s = s.substring(0, 16);
        }
        try {
            return LocalDateTime.parse(s, DateTimeFormatter.ofPattern("yyyy-MM-dd'T'HH:mm"));
        } catch (Exception ex) {
            return null;
        }
    }

    private static double mid(Zone z) {
        return (z.low() + z.high()) / 2.0;
    }
}
