package com.moex.cointegration.service;

import org.junit.jupiter.api.Test;

import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

class MoexMaterialNoticeSummaryTest {

    @Test
    void summaryKeepsHolidayScheduleAndDropsPressContacts() {
        String html = "<p>Московская биржа напоминает о регламенте работы в период новогодних праздников 2027 года.</p>"
                + "<p>В праздничные дни <b>31 декабря 2026 года</b>, <b>1–3 января 2027 года</b> торги не проводятся.</p>"
                + "<div style=\"padding-top:25px;\">Контактная информация для СМИ<br>+7 (495) 363-3232</div>";
        String summary = MoexMaterialNoticeService.summarize(html);
        assertTrue(summary.contains("новогодних праздников"));
        assertTrue(summary.contains("торги не проводятся"));
        assertFalse(summary.contains("Контактная информация"));
        assertFalse(summary.contains("<p>"));
    }

    @Test
    void summaryDecodesExchangeEntities() {
        String summary = MoexMaterialNoticeService.summarize(
                "<p>NG-12.26 &shy;– 29.12.2026 и &#171;срок&#187;</p>");
        assertTrue(summary.contains("NG-12.26 – 29.12.2026"));
        assertTrue(summary.contains("«срок»"));
        assertFalse(summary.contains("&shy;"));
        assertFalse(summary.contains("&#"));
    }
}
