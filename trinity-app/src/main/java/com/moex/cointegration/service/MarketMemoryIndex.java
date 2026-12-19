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
            String instrument
    ) {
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
        List<Case> pool = new ArrayList<>();
        if (cases != null) {
            for (Case c : cases) {
                if (c == null || !shelf.equals(c.shelf())) {
                    continue;
                }
                pool.add(c);
            }
        }
        List<Case> strict = new ArrayList<>();
        for (Case c : pool) {
            if (htf.isEmpty() || htf.equals(normHtf(c.htf()))) {
                strict.add(c);
            }
        }
        List<Case> strictDedup = dedup(strict);
        List<Case> poolDedup = dedup(pool);
        boolean relaxed = false;
        List<Case> matched = strictDedup;
        if (strictDedup.size() < WEAK_BELOW && poolDedup.size() > strictDedup.size()) {
            matched = poolDedup;
            relaxed = true;
        }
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

        out.put("shelf", shelf);
        out.put("shelfRu", shelfRu(shelf));
        out.put("htf", htf);
        out.put("matchedBy", relaxed || htf.isEmpty()
                ? List.of(shelfRu(shelf))
                : List.of(shelfRu(shelf), "час " + htfRu(htf)));
        out.put("relaxed", relaxed);
        out.put("n", matched.size());
        out.put("weak", matched.size() < WEAK_BELOW);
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
