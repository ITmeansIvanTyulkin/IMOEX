package com.moex.trinity.marketdata;

import org.junit.jupiter.api.Test;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

class MiniOilTickerTest {

    @Test
    void exchangeMiniIsBmMonthYear() {
        assertTrue(MiniOilTicker.isMini("BMF7"));
        assertTrue(MiniOilTicker.isLegacyMini("BRMF7"));
        assertEquals("BMF7", MiniOilTicker.brokerTicker("BRMF7"));
        assertEquals("BMF7", MiniOilTicker.fromFullOil("BRF7"));
        assertFalse(MiniOilTicker.isMini("BRM7"), "BRM7 is June full-size Brent");
        assertFalse(MiniOilTicker.isMini("BRF7"));
        assertEquals("BRM7", MiniOilTicker.brokerTicker("BRM7"));
    }
}
