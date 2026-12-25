package com.moex.cointegration.service;

import org.junit.jupiter.api.Test;

import static org.junit.jupiter.api.Assertions.assertNotNull;

class MoexMaterialNoticeSslTest {

    @Test
    void issTrustStoreLoadsWithRussianRoot() {
        assertNotNull(MoexMaterialNoticeService.issSslContext());
    }
}
