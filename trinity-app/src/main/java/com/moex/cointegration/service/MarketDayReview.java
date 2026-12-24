package com.moex.cointegration.service;

import java.time.LocalDate;
import java.time.format.DateTimeFormatter;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;

/**
 * Short review of the previous trading day: what the desk showed at a shelf
 * and where price went over the next 8 candles. Read-only, not a robot gate.
 */
public final class MarketDayReview {

    public static final int SHOW = 3;
    private static final int EPISODE_GAP_MINUTES = 30;
    private static final String[] MONTHS = {
            "января", "февраля", "марта", "апреля", "мая", "июня",
            "июля", "августа", "сентября", "октября", "ноября", "декабря"
    };

    private MarketDayReview() {
    }

    public record Reading(
            String barTime,
            String instrument,
            double close,
            String shelf,
            MarketMemoryIndex.Zone top,
            MarketMemoryIndex.Zone bot,
            boolean topCandidate,
            boolean botCandidate,
            String decision,
            String side,
            String why,
            Double closeAfter,
            boolean outcomeComplete
    ) {
    }

    public static Map<String, Object> build(String currentBarTime, List<Reading> readings) {
        Map<String, Object> out = new LinkedHashMap<>();
        out.put("shown", true);
        String today = dayOf(currentBarTime);
        if (today.isEmpty()) {
            today = LocalDate.now().toString();
        }
        String latestDay = previousDay(today, readings);
        String day = latestDay;
        // Prefer the latest earlier day whose recorded reading refers to the level beside the price.
        java.util.TreeSet<String> days = new java.util.TreeSet<>(Comparator.reverseOrder());
        if (readings != null) {
            for (Reading r : readings) {
                if (r == null || weekendOnly(r.why())) {
                    continue;
                }
                String d = dayOf(r.barTime());
                if (!d.isEmpty() && d.compareTo(today) < 0) {
                    days.add(d);
                }
            }
        }
        for (String candidate : days) {
            if (hasMatchingReading(candidate, readings)) {
                day = candidate;
                break;
            }
        }
        boolean skippedLater = !day.equals(latestDay) && !latestDay.isEmpty();
        if (day.isEmpty()) {
            out.put("day", "");
            out.put("lead", "За прошлый торговый день нет записанного чтения у полки.");
            out.put("episodes", List.of());
            return out;
        }

        List<Reading> dayRows = new ArrayList<>();
        for (Reading r : readings) {
            if (r == null || !day.equals(dayOf(r.barTime()))) {
                continue;
            }
            if (weekendOnly(r.why())) {
                continue;
            }
            if (!"TOP".equals(r.shelf()) && !"BOT".equals(r.shelf())) {
                continue;
            }
            if (refersToOtherLevel(r)) {
                continue;
            }
            dayRows.add(r);
        }
        dayRows.sort(Comparator.comparing(Reading::barTime));

        List<Reading> episodes = new ArrayList<>();
        Reading prev = null;
        for (Reading r : dayRows) {
            if (prev != null && prev.shelf().equals(r.shelf()) && minutesBetween(prev.barTime(), r.barTime()) < EPISODE_GAP_MINUTES) {
                continue;
            }
            episodes.add(r);
            prev = r;
        }
        List<Reading> preferred = new ArrayList<>();
        for (Reading r : episodes) {
            String hm = r.barTime().length() >= 16 ? r.barTime().substring(11, 16) : "";
            String why = r.why() == null ? "" : r.why().toUpperCase(Locale.ROOT);
            if (hm.compareTo("10:20") < 0 || why.contains("SESSION EDGE")) {
                continue;
            }
            preferred.add(r);
        }
        List<Reading> picked = spread(preferred.isEmpty() ? episodes : preferred);

        List<Map<String, Object>> rows = new ArrayList<>();
        Map<String, Integer> tally = new LinkedHashMap<>();
        for (Reading r : episodes) {
            if (r.outcomeComplete() && r.closeAfter() != null) {
                String o = outcome(r);
                tally.put(o, tally.getOrDefault(o, 0) + 1);
            }
        }
        for (Reading r : picked) {
            Map<String, Object> row = new LinkedHashMap<>();
            row.put("barTime", r.barTime());
            row.put("instrument", displayInstrument(r.instrument()));
            row.put("time", r.barTime().length() >= 16 ? r.barTime().substring(11, 16) : r.barTime());
            row.put("close", r.close());
            row.put("shelf", r.shelf());
            row.put("reading", readingText(r));
            String result;
            if (r.outcomeComplete() && r.closeAfter() != null && Double.isFinite(r.closeAfter())) {
                result = "Через 8 свечей цена " + px(r.closeAfter()) + ": " + outcome(r) + ".";
                row.put("closeAfter", r.closeAfter());
                row.put("outcomeRu", outcome(r));
            } else {
                result = "Итог через 8 свечей для этого момента не записан.";
            }
            row.put("result", result);
            rows.add(row);
        }

        String lead = (skippedLater
                ? "Разбор " + dayRu(day) + ": это последний день, где запись стола относилась к уровню рядом с ценой. "
                : "Прошлый торговый день, " + dayRu(day) + ". ")
                + "Подходов к уровням дня: " + episodes.size() + ".";
        if (!tally.isEmpty()) {
            List<String> bits = new ArrayList<>();
            tally.forEach((k, v) -> bits.add(k + " — " + v));
            lead += " Через 8 свечей после них: " + String.join("; ", bits) + ".";
        }
        out.put("day", day);
        out.put("dayRu", dayRu(day));
        out.put("lead", lead);
        out.put("episodeCount", episodes.size());
        out.put("outcomes", tally);
        out.put("episodes", rows);
        out.put("note", "Сверка того, что стол показывал у полки, с ходом цены после этого. Это не сигнал робота.");
        return out;
    }

    static String previousDay(String today, List<Reading> readings) {
        String best = "";
        if (readings == null) {
            return best;
        }
        for (Reading r : readings) {
            if (r == null || weekendOnly(r.why())) {
                continue;
            }
            if (!"TOP".equals(r.shelf()) && !"BOT".equals(r.shelf())) {
                continue;
            }
            String d = dayOf(r.barTime());
            if (d.isEmpty() || d.compareTo(today) >= 0) {
                continue;
            }
            if (d.compareTo(best) > 0) {
                best = d;
            }
        }
        return best;
    }

    static boolean refersToOtherLevel(Reading r) {
        if (r == null) {
            return false;
        }
        String why = r.why() == null ? "" : r.why().toUpperCase(Locale.ROOT);
        String nearest = "";
        java.util.regex.Matcher m = java.util.regex.Pattern.compile("(?:NEAREST|FOCUS|LEVEL)\\s+(TREND_HI|TREND_LO|TOP|BOT)\\b").matcher(why);
        if (m.find()) {
            nearest = m.group(1);
        }
        boolean refersBottom = "TREND_LO".equals(nearest) || "BOT".equals(nearest)
                || (nearest.isEmpty() && why.contains("PRICE ABOVE BOT"));
        boolean refersTop = "TREND_HI".equals(nearest) || "TOP".equals(nearest)
                || (nearest.isEmpty() && why.contains("PRICE BELOW TOP"));
        return ("TOP".equals(r.shelf()) && refersBottom) || ("BOT".equals(r.shelf()) && refersTop);
    }

    private static boolean hasMatchingReading(String day, List<Reading> readings) {
        if (readings == null) {
            return false;
        }
        for (Reading r : readings) {
            if (r == null || !day.equals(dayOf(r.barTime())) || weekendOnly(r.why())) {
                continue;
            }
            if (!"TOP".equals(r.shelf()) && !"BOT".equals(r.shelf())) {
                continue;
            }
            String hm = r.barTime().length() >= 16 ? r.barTime().substring(11, 16) : "";
            String why = r.why() == null ? "" : r.why().toUpperCase(Locale.ROOT);
            if (hm.compareTo("10:20") < 0 || why.contains("SESSION EDGE")) {
                continue;
            }
            if (!refersToOtherLevel(r)) {
                return true;
            }
        }
        return false;
    }

    static String readingText(Reading r) {
        boolean top = "TOP".equals(r.shelf());
        MarketMemoryIndex.Zone z = top ? r.top() : r.bot();
        boolean candidate = top ? r.topCandidate() : r.botCandidate();
        String level;
        if (top) {
            level = candidate ? "кандидата на верхнюю полку" : "верхней полки";
        } else {
            level = candidate ? "кандидата на нижнюю полку" : "нижней полки";
        }
        String band = z != null && z.finite() ? (" " + px(z.low()) + "–" + px(z.high())) : "";
        StringBuilder sb = new StringBuilder();
        sb.append("Цена ").append(px(r.close())).append(" — ").append(location(r.close(), z))
                .append(' ').append(level).append(band).append(". ");
        sb.append(deskSaid(r));
        return sb.toString().trim();
    }

    private static String location(double close, MarketMemoryIndex.Zone z) {
        if (z == null || !z.finite()) {
            return "";
        }
        if (close >= z.low() && close <= z.high()) {
            return "внутри";
        }
        int pts = (int) Math.round(Math.abs(close < z.low() ? z.low() - close : close - z.high()) / 0.01);
        if (close < z.low()) {
            return "на " + pts + " " + pointsWord(pts) + " ниже";
        }
        return "на " + pts + " " + pointsWord(pts) + " выше";
    }

    private static String pointsWord(int n) {
        int n10 = n % 10;
        int n100 = n % 100;
        if (n10 == 1 && n100 != 11) {
            return "пункт";
        }
        if (n10 >= 2 && n10 <= 4 && (n100 < 12 || n100 > 14)) {
            return "пункта";
        }
        return "пунктов";
    }

    static String deskSaid(Reading r) {
        String why = r.why() == null ? "" : r.why().toUpperCase(Locale.ROOT);
        String decision = r.decision() == null ? "" : r.decision().toUpperCase(Locale.ROOT);
        String side = r.side() == null ? "" : r.side().toUpperCase(Locale.ROOT);
        String nearest = "";
        java.util.regex.Matcher m = java.util.regex.Pattern.compile("(?:NEAREST|FOCUS|LEVEL)\\s+(TREND_HI|TREND_LO|TOP|BOT)\\b").matcher(why);
        if (m.find()) {
            nearest = m.group(1);
        }
        boolean refersBottom = "TREND_LO".equals(nearest) || "BOT".equals(nearest)
                || (nearest.isEmpty() && why.contains("PRICE ABOVE BOT"));
        boolean refersTop = "TREND_HI".equals(nearest) || "TOP".equals(nearest)
                || (nearest.isEmpty() && why.contains("PRICE BELOW TOP"));
        if (("TOP".equals(r.shelf()) && refersBottom) || ("BOT".equals(r.shelf()) && refersTop)) {
            String other = refersBottom ? "нижнему уровню" : "верхнему уровню";
            java.util.regex.Matcher band = java.util.regex.Pattern.compile(
                    "(?:TREND_HI|TREND_LO|TOP|BOT)\\s+(\\d+[.,]\\d+)\\s*[–-]\\s*(\\d+[.,]\\d+)").matcher(why);
            String prices = band.find() ? (" " + band.group(1).replace(',', '.') + "–" + band.group(2).replace(',', '.')) : "";
            if (why.contains("WAITING RETURN")) {
                return "В журнале стол в этот момент ждал возвращения цены к " + other + prices + ".";
            }
            return "В журнале стол в этот момент следил за " + other.replace("уровню", "уровнем") + prices + ".";
        }
        if (why.contains("SESSION EDGE") || why.contains("WEEKEND")) {
            return "В этот момент окно входов было закрыто, отдельного чтения отбоя стол не записал.";
        }
        if ("ENTER".equals(decision)) {
            if (why.contains("SELL") || "SHORT".equals(side)) {
                return "Стол отметил продажу от отбоя у этого уровня.";
            }
            if (why.contains("BUY") || "LONG".equals(side)) {
                return "Стол отметил покупку от отбоя у этого уровня.";
            }
            return "Стол отметил вход от этого уровня.";
        }
        if (why.contains("WAITING RETURN") || why.contains("PRICE ABOVE BOT") || why.contains("PRICE BELOW TOP")) {
            return "Стол ждал возвращения цены к уровню.";
        }
        if (why.contains("REJECTION")) {
            return "Стол ждал закрытую свечу отбоя у уровня.";
        }
        if (why.contains("MONITOR") || why.contains("WAITING") || why.contains("NO BOUNCE")) {
            return "Стол следил за уровнем и ждал подтверждения.";
        }
        if (why.contains("ЖДЁМ ПОДТВЕРЖДЕНИЕ")) {
            return "Стол ждал подтверждения от ленты и стакана у уровня.";
        }
        return "Стол наблюдал этот уровень без нового входа.";
    }

    static String outcome(Reading r) {
        MarketMemoryIndex.Case c = new MarketMemoryIndex.Case(
                r.barTime(), r.instrument(), r.close(), r.shelf(), "", 0,
                r.top(), r.bot(), r.closeAfter() == null ? r.close() : r.closeAfter(),
                MarketMemoryIndex.movePts(r.close(), r.closeAfter() == null ? r.close() : r.closeAfter()));
        return MarketMemoryIndex.outcomeRu(c);
    }

    private static List<Reading> spread(List<Reading> episodes) {
        if (episodes.size() <= SHOW) {
            return episodes;
        }
        List<Reading> out = new ArrayList<>();
        out.add(episodes.get(0));
        out.add(episodes.get(episodes.size() / 2));
        out.add(episodes.get(episodes.size() - 1));
        return out;
    }

    private static boolean weekendOnly(String why) {
        return why != null && why.toLowerCase(Locale.ROOT).contains("weekend");
    }

    private static String dayOf(String barTime) {
        if (barTime == null || barTime.length() < 10) {
            return "";
        }
        return barTime.substring(0, 10);
    }

    static String dayRu(String day) {
        try {
            LocalDate d = LocalDate.parse(day, DateTimeFormatter.ISO_LOCAL_DATE);
            return d.getDayOfMonth() + " " + MONTHS[d.getMonthValue() - 1];
        } catch (Exception ex) {
            return day;
        }
    }

    private static long minutesBetween(String a, String b) {
        try {
            return Math.abs(java.time.Duration.between(
                    java.time.LocalDateTime.parse(a.substring(0, 16)),
                    java.time.LocalDateTime.parse(b.substring(0, 16))).toMinutes());
        } catch (Exception ex) {
            return Long.MAX_VALUE;
        }
    }

    private static String displayInstrument(String instrument) {
        return com.moex.trinity.marketdata.MiniOilTicker.brokerTicker(instrument);
    }

    private static String px(double v) {
        return String.format(Locale.US, "%.2f", v);
    }
}
