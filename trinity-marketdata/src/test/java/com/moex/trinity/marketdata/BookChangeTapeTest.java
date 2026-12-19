package com.moex.trinity.marketdata;

import org.junit.jupiter.api.Test;

import java.time.Instant;
import java.util.List;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;

class BookChangeTapeTest {

    @Test
    void emptyOrSingleSnapshotHasNoTape() {
        assertTrue(BookChangeTape.fromRing(List.of()).isEmpty());
        assertTrue(BookChangeTape.fromRing(List.of(book("t0", 10, 8))).isEmpty());
    }

    @Test
    void appearedPulledRefillAndHeld() {
        Instant t0 = Instant.parse("2026-12-19T10:00:00Z");
        Instant t1 = Instant.parse("2026-12-19T10:00:02Z");
        Instant t2 = Instant.parse("2026-12-19T10:00:04Z");
        Instant t3 = Instant.parse("2026-12-19T10:00:06Z");
        DomBook a = bookAt(t0, 40, 30);
        DomBook b = bookAt(t1, 0, 30);
        DomBook c = bookAt(t2, 36, 30);
        DomBook d = new DomBook(
                "BRF7",
                10,
                List.of(new DomBook.DomLevel(90.48, 36), new DomBook.DomLevel(90.47, 12)),
                List.of(new DomBook.DomLevel(90.49, 30)),
                t3,
                true
        );
        List<BookChangeTape.Change> tape = BookChangeTape.fromRing(List.of(a, b, c, d));
        assertTrue(tape.stream().anyMatch(ch -> BookChangeTape.KIND_PULLED.equals(ch.kind())
                && "BID".equals(ch.side()) && Math.abs(ch.price() - 90.48) < 1e-6 && ch.qtyAfter() == 0));
        assertTrue(tape.stream().anyMatch(ch -> BookChangeTape.KIND_APPEARED.equals(ch.kind())
                && "BID".equals(ch.side()) && Math.abs(ch.price() - 90.48) < 1e-6 && ch.qtyAfter() == 36));
        assertTrue(tape.stream().anyMatch(ch -> BookChangeTape.KIND_APPEARED.equals(ch.kind())
                && Math.abs(ch.price() - 90.47) < 1e-6));
        assertTrue(tape.stream().anyMatch(ch -> BookChangeTape.KIND_HELD.equals(ch.kind())
                && "ASK".equals(ch.side()) && Math.abs(ch.price() - 90.49) < 1e-6));
        assertEquals("L2", BookChangeTape.toDto("BRF7", List.of(a, b)).get("kind"));
        String note = String.valueOf(BookChangeTape.toDto("BRF7", List.of(a, b)).get("note"));
        assertTrue(note.contains("не MBO"));
    }

    @Test
    void refillAfterPartialPull() {
        Instant t0 = Instant.parse("2026-12-19T11:00:00Z");
        Instant t1 = Instant.parse("2026-12-19T11:00:02Z");
        Instant t2 = Instant.parse("2026-12-19T11:00:04Z");
        List<BookChangeTape.Change> tape = BookChangeTape.fromRing(List.of(
                bookAt(t0, 50, 10),
                bookAt(t1, 20, 10),
                bookAt(t2, 48, 10)
        ));
        assertTrue(tape.stream().anyMatch(ch -> BookChangeTape.KIND_PULLED.equals(ch.kind())
                && ch.qtyBefore() == 50 && ch.qtyAfter() == 20));
        assertTrue(tape.stream().anyMatch(ch -> BookChangeTape.KIND_REFILL.equals(ch.kind())
                && ch.qtyBefore() == 20 && ch.qtyAfter() == 48));
    }

    private static DomBook book(String ignored, long bid, long ask) {
        return bookAt(Instant.parse("2026-12-19T09:00:00Z"), bid, ask);
    }

    private static DomBook bookAt(Instant at, long bid, long ask) {
        List<DomBook.DomLevel> bids = bid > 0
                ? List.of(new DomBook.DomLevel(90.48, bid))
                : List.of();
        List<DomBook.DomLevel> asks = ask > 0
                ? List.of(new DomBook.DomLevel(90.49, ask))
                : List.of();
        return new DomBook("BRF7", 10, bids, asks, at, true);
    }
}
