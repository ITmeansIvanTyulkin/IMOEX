package com.moex.trinity.marketdata;

import java.util.Locale;

/**
 * Mini Brent on MOEX is {@code BM} + month + year ({@code BMF7}, short name BRM-1.27).
 * {@code BRMF7} is the old desk alias. {@code BRM7} is June full-size Brent, not the mini.
 */
public final class MiniOilTicker {

    private static final String MONTHS = "FGHJKMNQUVXZ";

    private MiniOilTicker() {
    }

    public static boolean isExchangeMini(String ticker) {
        String u = norm(ticker);
        return u.length() == 4
                && u.startsWith("BM")
                && month(u.charAt(2))
                && Character.isDigit(u.charAt(3));
    }

    /** Old desk id {@code BRM} + month + year. Not {@code BRM7}. */
    public static boolean isLegacyMini(String ticker) {
        String u = norm(ticker);
        return u.length() == 5
                && u.startsWith("BRM")
                && month(u.charAt(3))
                && Character.isDigit(u.charAt(4));
    }

    public static boolean isMini(String ticker) {
        return isExchangeMini(ticker) || isLegacyMini(ticker);
    }

    public static boolean isFamilyAlias(String ticker) {
        return "BRM".equals(norm(ticker));
    }

    /** Broker / ISS ticker. Legacy {@code BRMF7} becomes {@code BMF7}. Other ids stay. */
    public static String brokerTicker(String ticker) {
        String u = norm(ticker);
        if (isLegacyMini(u)) {
            return "BM" + u.substring(3);
        }
        return u;
    }

    /** {@code BRF7} → {@code BMF7}. Already-mini ids become the exchange ticker. */
    public static String fromFullOil(String fullOilSecid) {
        String u = brokerTicker(fullOilSecid);
        if (isExchangeMini(u)) {
            return u;
        }
        if (u.length() == 4 && u.startsWith("BR") && month(u.charAt(2)) && Character.isDigit(u.charAt(3))) {
            return "BM" + u.substring(2);
        }
        return "BM";
    }

    private static boolean month(char c) {
        return MONTHS.indexOf(c) >= 0;
    }

    private static String norm(String ticker) {
        return ticker == null ? "" : ticker.trim().toUpperCase(Locale.ROOT);
    }
}
