package com.moex.cointegration.service;

import java.util.Locale;
import java.util.regex.Pattern;

/**
 * Picks exchange notices that change the trading day: schedule, halt, clearing,
 * futures margin and contract terms. Routine listings and deposit auctions stay out.
 */
public final class MoexMaterialNoticeClassifier {

    private static final Pattern NOISE = Pattern.compile(
            "депозитн\\p{L}*\\s+аукцион"
                    + "|тестов\\p{L}*\\s+контур|полигон"
                    + "|ценов\\p{L}*\\s+коридор"
                    + "|регистрац\\p{L}*\\s+выпуск"
                    + "|итоги\\s+выпуска"
                    + "|о\\s+начале\\s+торгов\\s+ценн"
                    + "|допуск\\p{L}*\\s+ценн\\p{L}*\\s+бумаг\\s+к\\s+операц"
                    + "|сертификат\\p{L}*\\s+электронн",
            Pattern.CASE_INSENSITIVE | Pattern.UNICODE_CASE);

    private static final Pattern HALT = Pattern.compile(
            "приостанов\\p{L}*\\s+торг|торг\\p{L}*\\s+приостанов|остановк\\p{L}*\\s+торг"
                    + "|торги\\s+не\\s+провод|возобнов\\p{L}*\\s+торг",
            Pattern.CASE_INSENSITIVE | Pattern.UNICODE_CASE);

    private static final Pattern SCHEDULE = Pattern.compile(
            "расписан\\p{L}*\\s+торг|режим\\s+работ\\p{L}*\\s+.*(торг|бирж|рынка)"
                    + "|празднич|новогодн\\p{L}*\\s+праздн|торги\\s+будут\\s+провод"
                    + "|регламент\\s+работ",
            Pattern.CASE_INSENSITIVE | Pattern.UNICODE_CASE);

    private static final Pattern CLEARING = Pattern.compile(
            "клиринг|нкц|расчетн\\p{L}*\\s+сесс|расчётн\\p{L}*\\s+сесс",
            Pattern.CASE_INSENSITIVE | Pattern.UNICODE_CASE);

    private static final Pattern SESSION = Pattern.compile(
            "дискретн\\p{L}*\\s+аукцион|дополнительн\\p{L}*\\s+торгов\\p{L}*\\s+сесс"
                    + "|вечерн\\p{L}*\\s+сесс|режим\\s+торг",
            Pattern.CASE_INSENSITIVE | Pattern.UNICODE_CASE);

    private static final Pattern TECH = Pattern.compile(
            "техническ\\p{L}*\\s+работ|сбой|недоступн\\p{L}*\\s+торг",
            Pattern.CASE_INSENSITIVE | Pattern.UNICODE_CASE);

    private static final Pattern FUTURES = Pattern.compile(
            "(риск-параметр\\p{L}*|обеспечен\\p{L}*|марж\\p{L}*).{0,40}(срочн|фьючерс)"
                    + "|(срочн|фьючерс).{0,40}(риск-параметр\\p{L}*|обеспечен\\p{L}*|марж\\p{L}*)"
                    + "|параметр\\p{L}*\\s+фьючерс"
                    + "|фандинг\\p{L}*.{0,30}фьючерс"
                    + "|фьючерс.{0,30}фандинг",
            Pattern.CASE_INSENSITIVE | Pattern.UNICODE_CASE);

    private MoexMaterialNoticeClassifier() {
    }

    public static boolean material(String title) {
        return kind(title) != null;
    }

    /** Russian kind label, or null when the title is not material. */
    public static String kind(String title) {
        String text = normalize(title);
        if (text.isEmpty() || NOISE.matcher(text).find()) {
            return null;
        }
        if (HALT.matcher(text).find()) {
            return "Остановка торгов";
        }
        if (CLEARING.matcher(text).find()) {
            return "Клиринг";
        }
        if (SCHEDULE.matcher(text).find()) {
            return "Расписание";
        }
        if (SESSION.matcher(text).find()) {
            return "Торги";
        }
        if (TECH.matcher(text).find()) {
            return "Торги";
        }
        if (FUTURES.matcher(text).find()) {
            return "Срочный рынок";
        }
        return null;
    }

    static String normalize(String title) {
        if (title == null) {
            return "";
        }
        return title.replace("&quot;", "\"")
                .replace('\u00a0', ' ')
                .replaceAll("\\s+", " ")
                .trim()
                .toLowerCase(Locale.ROOT);
    }
}
