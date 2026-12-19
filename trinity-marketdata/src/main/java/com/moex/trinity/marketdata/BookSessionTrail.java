package com.moex.trinity.marketdata;

import java.time.Instant;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;

/**
 * Session trace of fat L2 levels: held, pulled, refilled.
 * Minute snapshots, aggregated lots, not MBO.
 */
public final class BookSessionTrail {

    public static final String HELD = "HELD";
    public static final String PULLED = "PULLED";
    public static final String REFILL = "REFILL";

    private static final long WALL_MIN_LOTS = 40L;
    private static final int WALL_CAP = 12;

    private BookSessionTrail() {
    }

    public record Wall(
            String side,
            double price,
            long maxLots,
            long lastLots,
            int refills,
            int pulls,
            String status,
            Instant firstAt,
            Instant lastAt
    ) {
        public String statusRu() {
            return switch (status) {
                case HELD -> "держится";
                case PULLED -> "сняли";
                case REFILL -> "пополняли";
                default -> status;
            };
        }

        public Map<String, Object> toDto() {
            Map<String, Object> m = new LinkedHashMap<>();
            m.put("side", side);
            m.put("price", price);
            m.put("maxLots", maxLots);
            m.put("lastLots", lastLots);
            m.put("refills", refills);
            m.put("pulls", pulls);
            m.put("status", status);
            m.put("statusRu", statusRu());
            m.put("firstAt", firstAt == null ? null : firstAt.toString());
            m.put("lastAt", lastAt == null ? null : lastAt.toString());
            return m;
        }
    }

    public static List<Wall> fromBooks(List<DomBook> books) {
        if (books == null || books.isEmpty()) {
            return List.of();
        }
        Map<String, Acc> acc = new LinkedHashMap<>();
        DomBook last = null;
        for (DomBook book : books) {
            if (book == null || book.emptyLevels()) {
                continue;
            }
            last = book;
            Instant at = book.asOf();
            seeSide(acc, "BID", book.bids(), at);
            seeSide(acc, "ASK", book.asks(), at);
        }
        if (last == null) {
            return List.of();
        }
        Map<String, Long> lastBid = qtyMap(last.bids());
        Map<String, Long> lastAsk = qtyMap(last.asks());
        List<Wall> walls = new ArrayList<>();
        for (Acc a : acc.values()) {
            if (a.maxLots < WALL_MIN_LOTS) {
                continue;
            }
            long now = ("BID".equals(a.side) ? lastBid : lastAsk).getOrDefault(a.key, 0L);
            a.lastLots = now;
            String status;
            if (now >= WALL_MIN_LOTS && a.refills > 0) {
                status = REFILL;
            } else if (now >= WALL_MIN_LOTS) {
                status = HELD;
            } else {
                status = PULLED;
            }
            walls.add(new Wall(a.side, a.price, a.maxLots, now, a.refills, a.pulls, status, a.firstAt, a.lastAt));
        }
        walls.sort(Comparator.comparingLong(Wall::maxLots).reversed());
        if (walls.size() > WALL_CAP) {
            return List.copyOf(walls.subList(0, WALL_CAP));
        }
        return List.copyOf(walls);
    }

    public static Map<String, Object> toDto(String instrumentId, List<DomBook> books) {
        List<Wall> walls = fromBooks(books);
        Map<String, Object> out = new LinkedHashMap<>();
        out.put("instrumentId", instrumentId == null ? "" : instrumentId);
        out.put("kind", "L2");
        out.put("note", "След стены за сессию по минутным срезам агрегированного стакана. Это не MBO.");
        out.put("samples", books == null ? 0 : books.size());
        Instant from = null;
        Instant to = null;
        if (books != null) {
            for (DomBook b : books) {
                if (b == null || b.asOf() == null) {
                    continue;
                }
                if (from == null) {
                    from = b.asOf();
                }
                to = b.asOf();
            }
        }
        out.put("from", from == null ? null : from.toString());
        out.put("to", to == null ? null : to.toString());
        out.put("walls", walls.stream().map(Wall::toDto).toList());
        return out;
    }

    private static void seeSide(Map<String, Acc> acc, String side, List<DomBook.DomLevel> levels, Instant at) {
        Map<String, Long> qty = qtyMap(levels);
        for (Map.Entry<String, Long> e : qty.entrySet()) {
            long q = e.getValue();
            if (q < WALL_MIN_LOTS) {
                continue;
            }
            String id = side + "|" + e.getKey();
            Acc a = acc.get(id);
            if (a == null) {
                a = new Acc(side, e.getKey(), parsePx(e.getKey()), at);
                acc.put(id, a);
            }
            if (a.lastLots > 0 && q + 5 < a.lastLots && a.lastLots >= WALL_MIN_LOTS) {
                a.pulls += 1;
                a.dipped = true;
            }
            if (a.dipped && q >= a.lastLots + 5 && q >= WALL_MIN_LOTS) {
                a.refills += 1;
                a.dipped = false;
            }
            a.lastLots = q;
            if (q > a.maxLots) {
                a.maxLots = q;
            }
            a.lastAt = at;
        }
        for (Acc a : acc.values()) {
            if (!side.equals(a.side)) {
                continue;
            }
            if (!qty.containsKey(a.key) && a.lastLots >= WALL_MIN_LOTS) {
                a.pulls += 1;
                a.dipped = true;
                a.lastLots = 0;
                a.lastAt = at;
            }
        }
    }

    private static Map<String, Long> qtyMap(List<DomBook.DomLevel> levels) {
        Map<String, Long> out = new LinkedHashMap<>();
        if (levels == null) {
            return out;
        }
        for (DomBook.DomLevel lv : levels) {
            if (lv == null || !(lv.price() > 0) || lv.quantityLots() <= 0) {
                continue;
            }
            out.merge(String.format(Locale.ROOT, "%.4f", lv.price()), lv.quantityLots(), Long::sum);
        }
        return out;
    }

    private static double parsePx(String key) {
        try {
            return Double.parseDouble(key);
        } catch (Exception ex) {
            return Double.NaN;
        }
    }

    private static final class Acc {
        final String side;
        final String key;
        final double price;
        final Instant firstAt;
        Instant lastAt;
        long maxLots;
        long lastLots;
        int refills;
        int pulls;
        boolean dipped;

        Acc(String side, String key, double price, Instant at) {
            this.side = side;
            this.key = key;
            this.price = price;
            this.firstAt = at;
            this.lastAt = at;
        }
    }
}
