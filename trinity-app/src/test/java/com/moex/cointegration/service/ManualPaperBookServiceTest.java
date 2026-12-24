package com.moex.cointegration.service;

import com.moex.cointegration.config.ImoexProperties;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import java.nio.file.Path;
import java.util.Map;
import java.util.concurrent.atomic.AtomicReference;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

class ManualPaperBookServiceTest {

    @TempDir
    Path dir;

    @Test
    void marketBuyFillsAtAskAndCloseWritesPaperJournal() {
        TrendSettingsService settings = mock(TrendSettingsService.class);
        when(settings.autoExecution()).thenReturn(false);
        when(settings.brmAutoExecution()).thenReturn(false);
        TrendPaperJournalService journal = mock(TrendPaperJournalService.class);
        AtomicReference<ManualPaperBookService.Quote> quote = new AtomicReference<>(
                new ManualPaperBookService.Quote(89.10, 89.12, 89.11));
        ManualPaperBookService book = new ManualPaperBookService(
                props(), settings, journal, null, instrument -> quote.get());

        Map<String, Object> opened = book.submit(new ManualPaperBookService.OrderRequest(
                "BRZ6", "BUY", "MARKET", null, 2, true));
        assertNotNull(opened.get("open"));
        ManualPaperBookService.OpenPosition pos = (ManualPaperBookService.OpenPosition) opened.get("open");
        assertEquals(89.12, pos.entryPrice(), 1e-9);
        assertEquals(2, pos.qty());

        quote.set(new ManualPaperBookService.Quote(89.30, 89.32, 89.31));
        Map<String, Object> closed = book.close("BRZ6");
        assertNull(closed.get("open"));
        org.mockito.Mockito.verify(journal).record(org.mockito.ArgumentMatchers.argThat(trade ->
                trade != null
                        && "SANDBOX_MANUAL".equals(trade.tag())
                        && "BUY".equals(trade.side())
                        && trade.pnlRub() != null
                        && trade.pnlRub() > 0
                        && trade.notes() != null
                        && trade.notes().contains("levels-profile-br-m5")));
    }

    @Test
    void restingBuyLimitFillsWhenAskTradesThrough() {
        TrendSettingsService settings = mock(TrendSettingsService.class);
        when(settings.autoExecution()).thenReturn(false);
        TrendPaperJournalService journal = mock(TrendPaperJournalService.class);
        AtomicReference<ManualPaperBookService.Quote> quote = new AtomicReference<>(
                new ManualPaperBookService.Quote(89.20, 89.22, 89.21));
        ManualPaperBookService book = new ManualPaperBookService(
                props(), settings, journal, null, instrument -> quote.get());

        Map<String, Object> placed = book.submit(new ManualPaperBookService.OrderRequest(
                "BRZ6", "BUY", "LIMIT", 89.10, 1, true));
        assertNotNull(placed.get("working"));
        assertNull(placed.get("open"));

        quote.set(new ManualPaperBookService.Quote(89.08, 89.10, 89.09));
        Map<String, Object> filled = book.snapshot("BRZ6");
        assertNull(filled.get("working"));
        ManualPaperBookService.OpenPosition pos = (ManualPaperBookService.OpenPosition) filled.get("open");
        assertEquals(89.10, pos.entryPrice(), 1e-9);
    }

    @Test
    void autoLaneRejectsManualOrder() {
        TrendSettingsService settings = mock(TrendSettingsService.class);
        when(settings.autoExecution()).thenReturn(true);
        ManualPaperBookService book = new ManualPaperBookService(
                props(), settings, mock(TrendPaperJournalService.class), null,
                instrument -> new ManualPaperBookService.Quote(89.10, 89.12, 89.11));
        IllegalStateException ex = assertThrows(IllegalStateException.class, () ->
                book.submit(new ManualPaperBookService.OrderRequest(
                        "BRZ6", "SELL", "MARKET", null, 1, true)));
        assertTrue(ex.getMessage().contains("Ручная"));
    }

    @Test
    void confirmIsRequired() {
        TrendSettingsService settings = mock(TrendSettingsService.class);
        when(settings.autoExecution()).thenReturn(false);
        ManualPaperBookService book = new ManualPaperBookService(
                props(), settings, mock(TrendPaperJournalService.class), null,
                instrument -> new ManualPaperBookService.Quote(89.10, 89.12, 89.11));
        assertThrows(IllegalArgumentException.class, () ->
                book.submit(new ManualPaperBookService.OrderRequest(
                        "BRZ6", "BUY", "MARKET", null, 1, false)));
    }

    private ImoexProperties props() {
        ImoexProperties props = mock(ImoexProperties.class);
        when(props.dataDir()).thenReturn(dir.toString());
        return props;
    }
}
