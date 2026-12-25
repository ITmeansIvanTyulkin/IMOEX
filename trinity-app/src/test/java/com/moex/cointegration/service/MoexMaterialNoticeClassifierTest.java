package com.moex.cointegration.service;

import org.junit.jupiter.api.Test;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

class MoexMaterialNoticeClassifierTest {

    @Test
    void holidayScheduleIsMaterial() {
        assertEquals("Расписание", MoexMaterialNoticeClassifier.kind(
                "Расписание торгов на Московской бирже в новогодние праздники"));
    }

    @Test
    void haltAndClearingAreMaterial() {
        assertEquals("Остановка торгов", MoexMaterialNoticeClassifier.kind(
                "О приостановке торгов ценными бумагами"));
        assertEquals("Клиринг", MoexMaterialNoticeClassifier.kind(
                "Об изменении времени клиринговой сессии НКЦ"));
    }

    @Test
    void futuresMarginAndDiscreteAuctionAreMaterial() {
        assertEquals("Срочный рынок", MoexMaterialNoticeClassifier.kind(
                "Об изменении риск-параметров на Срочном рынке"));
        assertEquals("Торги", MoexMaterialNoticeClassifier.kind(
                "По ценным бумагам EUTR проводится дискретный аукцион"));
    }

    @Test
    void routineListingsAndDepositAuctionsStayOut() {
        assertFalse(MoexMaterialNoticeClassifier.material(
                "25.12.2026 Фонд содействия кредитованию малого бизнеса Москвы проведет депозитный аукцион."));
        assertFalse(MoexMaterialNoticeClassifier.material(
                "25.12.2026, 12-24 (мск) изменены значения верхней границы ценового коридора и диапазона оценки рыночных рисков ценной бумаги RU000A0JUKX4"));
        assertFalse(MoexMaterialNoticeClassifier.material(
                "О начале торгов ценными бумагами \"25\" декабря 2026 года"));
        assertFalse(MoexMaterialNoticeClassifier.material(
                "Технические работы на тестовом контуре T1 фондового рынка"));
        assertFalse(MoexMaterialNoticeClassifier.material(
                "Об установлении риск-параметров на фондовом рынке, рынке депозитов и рынке цифровых валют"));
        assertNull(MoexMaterialNoticeClassifier.kind(""));
        assertTrue(MoexMaterialNoticeClassifier.material(
                "Расписание торгов на рынке цифровых валют Московской биржи в 2027 году"));
    }
}
