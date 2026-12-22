package com.moex.cointegration.service;

import com.fasterxml.jackson.databind.JsonNode;
import com.moex.trinity.trend.TrendInstrumentCatalog;

import java.time.LocalDate;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.TreeSet;

/**
 * Market memory and previous-day review for the positional hourly desk.
 * Cases come only from the positional-h1 history and are matched by the hourly
 * trend and the position of price against the intermediate volume shelf.
 * Read-only: it does not change positional entry rules.
 */
public final class PositionalMarketMemory {

    public static final int HORIZON = 8;
    private static final int SHOW = 5;
    private static final int WEAK_BELOW = 5;
    private static final String[] MONTHS = {
            "января", "февраля", "марта", "апреля", "мая", "июня",
            "июля", "августа", "сентября", "октября", "ноября", "декабря"
    };

    private PositionalMarketMemory() {
    }

    public record Case(
            String barTime,
            String instrument,
            double close,
            String htf,
            Double entryLow,
            Double entryHigh,
            String why,
            Double closeAfter,
            boolean complete
    ) {
    }

    public static String family(String instrument) {
        if (instrument == null || instrument.isBlank()) {
            return "";
        }
        String u = instrument.trim().toUpperCase(Locale.ROOT);
        if (com.moex.trinity.marketdata.MiniOilTicker.isMini(u)) {
            return "BRM";
        }
        return TrendInstrumentCatalog.bySecidOrFamily(u)
                .map(TrendInstrumentCatalog.InstrumentOption::family)
                .map(f -> f.toUpperCase(Locale.ROOT))
                .orElse(u.replaceAll("[FGHJKMNQUVXZ]\\d$", ""));
    }

    static String trendRu(String htf) {
        String h = htf == null ? "" : htf.toUpperCase(Locale.ROOT);
        if ("UP".equals(h)) return "часовой тренд вверх";
        if ("DOWN".equals(h)) return "часовой тренд вниз";
        return "час без направления";
    }

    /** Position of price against the intermediate volume shelf. */
    static String place(double close, Double lo, Double hi) {
        if (lo == null || hi == null || !Double.isFinite(lo) || !Double.isFinite(hi)) {
            return "NONE";
        }
        double low = Math.min(lo, hi);
        double high = Math.max(lo, hi);
        if (close >= low && close <= high) return "INSIDE";
        return close > high ? "ABOVE" : "BELOW";
    }

    static String placeRu(String place) {
        return switch (place) {
            case "INSIDE" -> "цена внутри промежуточной полки объёма";
            case "ABOVE" -> "цена выше промежуточной полки объёма";
            case "BELOW" -> "цена ниже промежуточной полки объёма";
            default -> "промежуточная полка объёма не собрана";
        };
    }

    static double pointSize(String instrument) {
        try {
            double p = TrendInstrumentCatalog.specFor(instrument).pointSize();
            return p > 0 ? p : 0.01;
        } catch (Exception ex) {
            return 0.01;
        }
    }

    static int movePts(Case c) {
        if (c.closeAfter() == null) return 0;
        return (int) Math.round((c.closeAfter() - c.close()) / pointSize(c.instrument()));
    }

    static String outcomeRu(Case c) {
        int pts = movePts(c);
        double threshold = Math.max(6, Math.abs(c.close()) / pointSize(c.instrument()) * 0.0005);
        if (pts >= threshold) return "ушла выше";
        if (pts <= -threshold) return "ушла ниже";
        return "осталась рядом";
    }

    private static String px(double v) {
        return String.format(Locale.US, "%.2f", v);
    }

    private static String dayOf(String barTime) {
        return barTime != null && barTime.length() >= 10 ? barTime.substring(0, 10) : "";
    }

    private static String dayRu(String day) {
        try {
            LocalDate d = LocalDate.parse(day);
            return d.getDayOfMonth() + " " + MONTHS[d.getMonthValue() - 1];
        } catch (Exception ex) {
            return day;
        }
    }

    public static Map<String, Object> memory(
            String instrument,
            double close,
            String htf,
            Double entryLow,
            Double entryHigh,
            String barTime,
            List<Case> cases
    ) {
        Map<String, Object> out = new LinkedHashMap<>();
        String fam = family(instrument);
        String trend = htf == null || htf.isBlank() ? "FLAT" : htf.toUpperCase(Locale.ROOT);
        String where = place(close, entryLow, entryHigh);

        Map<String, Case> unique = new LinkedHashMap<>();
        if (cases != null) {
            for (Case c : cases) {
                if (c == null || !c.complete() || c.closeAfter() == null) continue;
                if (!fam.equals(family(c.instrument()))) continue;
                String cTrend = c.htf() == null || c.htf().isBlank() ? "FLAT" : c.htf().toUpperCase(Locale.ROOT);
                if (!trend.equals(cTrend)) continue;
                if (!where.equals(place(c.close(), c.entryLow(), c.entryHigh()))) continue;
                unique.put(c.instrument() + "|" + c.barTime(), c);
            }
        }
        List<Case> matched = new ArrayList<>(unique.values());
        matched.sort(Comparator.comparing(Case::barTime, Comparator.reverseOrder()));

        Map<String, Integer> tally = new LinkedHashMap<>();
        for (Case c : matched) {
            String key = outcomeRu(c);
            tally.put(key, tally.getOrDefault(key, 0) + 1);
        }
        int topCount = 0;
        String topOutcome = "";
        for (Map.Entry<String, Integer> e : tally.entrySet()) {
            if (e.getValue() > topCount) {
                topCount = e.getValue();
                topOutcome = e.getKey();
            }
        }
        boolean even = matched.size() >= WEAK_BELOW && tally.size() > 1
                && topCount * 100 < matched.size() * 60;

        String lead = "Сейчас: " + trendRu(trend) + ", " + placeRu(where) + ". "
                + (matched.isEmpty() ? "Не нашлось" : "Нашлось " + matched.size())
                + " " + caseWord(matched.size())
                + " позиционной истории этого инструмента с тем же часовым трендом и тем же положением цены относительно промежуточной полки объёма.";
        if (even) {
            lead += " Исходы после этих случаев разошлись почти поровну, поэтому память не выделяет одно направление.";
        }
        String verdict;
        if (matched.isEmpty()) {
            verdict = "В позиционной истории нет законченных случаев с тем же часовым трендом и тем же положением цены.";
        } else if (matched.size() < WEAK_BELOW) {
            verdict = "Таких случаев мало, поэтому по ним нельзя сказать, куда ушла цена за следующие "
                    + HORIZON + " часовых свечей.";
        } else if (even) {
            verdict = "Через " + HORIZON + " часовых свечей исходы разошлись почти поровну.";
        } else {
            verdict = "Через " + HORIZON + " часовых свечей чаще всего цена " + topOutcome
                    + " — " + topCount + " из " + matched.size() + ".";
        }

        List<Map<String, Object>> shown = new ArrayList<>();
        for (int i = 0; i < matched.size() && shown.size() < SHOW; i++) {
            Case c = matched.get(i);
            Map<String, Object> row = new LinkedHashMap<>();
            row.put("barTime", c.barTime());
            row.put("instrument", c.instrument());
            row.put("close", c.close());
            row.put("outcomeRu", outcomeRu(c));
            row.put("movePts", movePts(c));
            shown.add(row);
        }

        List<String> matchedBy = new ArrayList<>();
        matchedBy.add(trendRu(trend));
        matchedBy.add(placeRu(where));

        out.put("shown", true);
        out.put("positional", true);
        out.put("leadRu", lead);
        out.put("htf", trend);
        out.put("matchedBy", matchedBy);
        out.put("n", matched.size());
        out.put("weak", matched.size() < WEAK_BELOW);
        out.put("even", even);
        out.put("verdictRu", verdict);
        out.put("horizonBars", HORIZON);
        out.put("outcomes", tally);
        out.put("cases", shown);
        out.put("note", "Счёт прошлых случаев через 8 часовых свечей. Это не прогноз и не сигнал робота.");
        out.put("dayReview", dayReview(instrument, barTime, cases));
        return out;
    }

    private static String caseWord(int n) {
        int n10 = n % 10;
        int n100 = n % 100;
        if (n10 == 1 && n100 != 11) return "прошлый случай";
        if (n10 >= 2 && n10 <= 4 && (n100 < 12 || n100 > 14)) return "прошлых случая";
        return "прошлых случаев";
    }

    static Map<String, Object> dayReview(String instrument, String currentBarTime, List<Case> cases) {
        Map<String, Object> out = new LinkedHashMap<>();
        out.put("shown", true);
        String fam = family(instrument);
        String today = dayOf(currentBarTime);
        if (today.isEmpty()) today = LocalDate.now().toString();

        TreeSet<String> days = new TreeSet<>(Comparator.reverseOrder());
        List<Case> own = new ArrayList<>();
        if (cases != null) {
            Map<String, Case> unique = new LinkedHashMap<>();
            for (Case c : cases) {
                if (c == null || !fam.equals(family(c.instrument()))) continue;
                String d = dayOf(c.barTime());
                if (d.isEmpty() || d.compareTo(today) >= 0) continue;
                String hm = c.barTime().length() >= 16 ? c.barTime().substring(11, 16) : "";
                if (hm.compareTo("10:00") < 0) continue;
                unique.put(c.instrument() + "|" + c.barTime(), c);
                days.add(d);
            }
            own.addAll(unique.values());
        }
        if (days.isEmpty()) {
            out.put("day", "");
            out.put("lead", "За прошлый торговый день нет записанного чтения позиционного стола по этому инструменту.");
            out.put("episodes", List.of());
            return out;
        }
        String day = days.first();
        List<Case> rows = new ArrayList<>();
        for (Case c : own) {
            if (day.equals(dayOf(c.barTime()))) rows.add(c);
        }
        rows.sort(Comparator.comparing(Case::barTime));

        Map<String, Integer> tally = new LinkedHashMap<>();
        for (Case c : rows) {
            if (c.complete() && c.closeAfter() != null) {
                String o = outcomeRu(c);
                tally.put(o, tally.getOrDefault(o, 0) + 1);
            }
        }

        List<Case> picked = new ArrayList<>();
        if (rows.size() <= 3) {
            picked.addAll(rows);
        } else {
            picked.add(rows.get(0));
            picked.add(rows.get(rows.size() / 2));
            picked.add(rows.get(rows.size() - 1));
        }
        List<Map<String, Object>> episodes = new ArrayList<>();
        for (Case c : picked) {
            Map<String, Object> row = new LinkedHashMap<>();
            row.put("barTime", c.barTime());
            row.put("instrument", c.instrument());
            row.put("time", c.barTime().length() >= 16 ? c.barTime().substring(11, 16) : c.barTime());
            row.put("close", c.close());
            StringBuilder reading = new StringBuilder();
            reading.append("Цена ").append(px(c.close())).append(", ").append(trendRu(c.htf()));
            String where = place(c.close(), c.entryLow(), c.entryHigh());
            if (!"NONE".equals(where) && c.entryLow() != null && c.entryHigh() != null) {
                reading.append(", ").append(placeRu(where)).append(' ')
                        .append(px(Math.min(c.entryLow(), c.entryHigh()))).append('–')
                        .append(px(Math.max(c.entryLow(), c.entryHigh())));
            }
            reading.append('.');
            row.put("reading", reading.toString());
            if (c.complete() && c.closeAfter() != null) {
                int pts = movePts(c);
                row.put("result", "Через 8 часовых свечей цена " + px(c.closeAfter()) + ": "
                        + outcomeRu(c) + " (" + (pts > 0 ? "+" : "") + pts + "п).");
                row.put("closeAfter", c.closeAfter());
                row.put("outcomeRu", outcomeRu(c));
            } else {
                row.put("result", "Итог через 8 часовых свечей для этого момента не записан.");
            }
            episodes.add(row);
        }

        String lead = "Прошлый торговый день, " + dayRu(day) + ". Записей позиционного стола по "
                + (instrument == null ? "инструменту" : instrument) + ": " + rows.size() + ".";
        if (!tally.isEmpty()) {
            List<String> bits = new ArrayList<>();
            tally.forEach((k, v) -> bits.add(k + " — " + v));
            lead += " Через 8 часовых свечей после них: " + String.join("; ", bits) + ".";
        }
        out.put("day", day);
        out.put("dayRu", dayRu(day));
        out.put("lead", lead);
        out.put("episodeCount", rows.size());
        out.put("outcomes", tally);
        out.put("episodes", episodes);
        out.put("note", "Сверка часового чтения позиционного стола с ходом цены после этого. Это не сигнал робота.");
        return out;
    }

    public static Case toCase(JsonNode plan, JsonNode outcome) {
        if (plan == null) return null;
        String inst = plan.path("instrument").asText("");
        if (inst.isBlank()) return null;
        JsonNode payload = plan.path("payload");
        double close = payload.path("bar").path("c").asDouble(Double.NaN);
        if (!Double.isFinite(close) || close <= 0) return null;
        JsonNode structure = payload.path("structure");
        Double lo = null;
        Double hi = null;
        for (JsonNode level : structure.path("levels")) {
            if ("ENTRY_ZONE".equals(level.path("role").asText(""))) {
                double l = level.path("lo").asDouble(Double.NaN);
                double h = level.path("hi").asDouble(Double.NaN);
                if (Double.isFinite(l) && Double.isFinite(h)) {
                    lo = l;
                    hi = h;
                }
                break;
            }
        }
        if (lo == null) {
            JsonNode z = structure.has("zoneTop") && !structure.path("zoneTop").isNull()
                    ? structure.path("zoneTop") : structure.path("zoneBottom");
            double l = z.path("low").asDouble(Double.NaN);
            double h = z.path("high").asDouble(Double.NaN);
            if (Double.isFinite(l) && Double.isFinite(h)) {
                lo = l;
                hi = h;
            }
        }
        String why = plan.path("label").path("why").asText("");
        if (why.isBlank()) why = payload.path("rationale").asText("");
        Double after = null;
        boolean complete = false;
        if (outcome != null && outcome.path("complete").asBoolean(false)
                && outcome.path("barsUsed").asInt(0) >= HORIZON) {
            double ret = outcome.path("fwdRet").path(String.valueOf(HORIZON)).asDouble(Double.NaN);
            if (Double.isFinite(ret)) {
                after = close * (1.0 + ret);
                complete = true;
            }
        }
        String barTime = plan.path("barTime").asText("");
        if (barTime.length() >= 16 && !barTime.contains("+") && !barTime.endsWith("Z")) {
            barTime = barTime.substring(0, 16) + ":00+03:00";
        }
        return new Case(barTime, inst, close, structure.path("htf").asText(""), lo, hi, why, after, complete);
    }
}
