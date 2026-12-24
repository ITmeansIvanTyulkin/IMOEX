# TRINITY — handoff 2026-12-18 (Exclusive PATH / Dec bleed / desk auth)

> Скопируй блок **«ПРОМПТ»** целиком в новый чат.  
> Базовый сквозной контекст по-прежнему: `docs/TRINITY_CHAT_HANDOFF_PROMPT.md`.  
> Этот файл — **эстафета конкретного чата** (конец ноября → 18 дек 2026): auth UX, декабрьский PnL Exclusive, сужение PATH, кулдаун, COUNTER gate.

Репозитории: `IMOEX-core` + `IMOEX`. На handoff всё **запушено в `dev` и влито в `main`**.

### Git на handoff (2026-12-18 ~12:00 MSK)

| Repo | Branch | `origin/main` tip (merge) | Ключевые SHA |
|------|--------|---------------------------|--------------|
| **IMOEX-core** | `dev` = synced | `74379ef` Merge dev→main | `29e7a0e` PATH only underwater + no cut after TP1 tag · `385aae0` block COUNTER after PATH/SL + knife≥50% · `d6a7cb8` micro PATH 45%→70% · `b5226f9` cooldown default 6 bars |
| **IMOEX** | `dev` = synced | `e85cfe4` Merge dev→main | `6c44e39` MEGA *(N)* restore in observe resume · `8aafbaa` cooldown-bars 12→6 · `ddea116` login gate on 401/session expiry |

Локальных незакоммиченных правок по этой теме нет (после `6c44e39`).

Предыдущий transcript (Cursor): цитировать как `[Exclusive PATH Dec](2feb82f7-1a5c-4f18-9213-d0d1dc02c1a8)`  
(agent-transcripts / compaction segment_* в `.cursor/projects/...`).

---

## ПРОМПТ

```
Ты продолжаешь TRINITY (MOEX/FORTS operator desk + robots).
Workspace: /Users/ivan/MEGA/Work/TRINITY
Репо: IMOEX-core (Java) + IMOEX (Spring app + static desks).
Ветки: dev и main синхронизированы на handoff 2026-12-18; коммить/пуш/merge только по просьбе.
Язык: русский, коротко, для знающего оператора.

Эстафета чата: диагностика «робот опаздывает» / декабрьский слив Exclusive vs авг–ноя /
сужение PATH / кулдаун 30м / COUNTER после SL / desk auth gate при expiry.
Transcript: 2feb82f7-1a5c-4f18-9213-d0d1dc02c1a8

════════════════════════════════════════════════════════
0. ЧТО СЧИТАТЬ ИСТИНОЙ
════════════════════════════════════════════════════════
• Exclusive paper: data/trend-paper-journal.json (tag=SANDBOX_FAIR, id содержит levels-profile-br-m5).
• Runtime open/lastClose: data/trend-fair-paper-state.json (pending на диск НЕ пишется).
• Skip/ARM/FILL/CLOSE по барам: research-corpus/exclusive-m5/events-YYYY-MM-DD.jsonl
• Soft lessons Exclusive: trend-paper-voided-archive.json + journal (ExclusiveSoftStackMemory).
• Positional lessons отдельно: positional-h1-lessons.json — не смешивать.
• UI маркеры «Bull Div» / «ждём BUY» ≠ fill. Смотреть корпус + journal.
• Paper day на дашборде: /api/desk/plaques → paperDay (не путать pairs /api/paper/journal).

Playbook ids:
  levels-profile-br-m5 — диапазонная Exclusive BR M5
  positional-volume-h1 — позиционная H1
  retail-brm-m5 — BRM мини (часто corpus-shadow при mutex)

════════════════════════════════════════════════════════
1. DESK AUTH (сделано, не ломать без нужды)
════════════════════════════════════════════════════════
Проблема: cookie trinity.desk TTL ~8ч; SPA жила дальше, API 401, UI молча устаревал.
Фикс IMOEX `ddea116` operator.js:
  • fetch wrapper на /api/* → 401 → __trinityNotifySessionExpired → openAuthGate
  • deskSessionReady() требует enteredUntil > now (не только sessionStorage flag)
  • interval 30s по enteredUntil
  • текст: «Сессия истекла (~8 ч)…»; редирект /view?session=expired с других страниц
TTL 8ч оператор НЕ просил удлинять — только показывать вход.

════════════════════════════════════════════════════════
2. EXCLUSIVE = RANGE, НЕ ТРЕНД
════════════════════════════════════════════════════════
• Диапазонная: TOP/BOT bounce/retest, closed rejection confirm (require-bounce-confirm: true).
• «Опаздывает» часто by design: график = forming M5; ARM по закрытому отбою; лимитки не market.
• Session edge: trade 10:00–19:00, no-trade-after-open-minutes: 20 → до 10:20 входы запрещены
  (типичный false alarm «почему не купил зелёную у BOT в 10:00»).
• ONE_SETUP: same zone spent until unlock ≥40 pts from mid (или новый день).
  Повторные отбои ЕСТЬ, но только ушёл→вернулся, не тык-тык по полке.
• После PATH/SL: cooldown (см. §4) + spent zone + иногда hunt knife / soft lesson / macro dump.

Positional H1 — трендовая (HH/HL); в боковике ей плохо. Exclusive в dump/ножном дне тоже плохо,
но это не «тренд-стратегия в боковике».

════════════════════════════════════════════════════════
3. ДЕКАБРЬ 2026 vs ПРОШЛЫЕ МЕСЯЦЫ (диагноз)
════════════════════════════════════════════════════════
Журнал Exclusive SANDBOX_FAIR (на момент разбора ~18.12):
  Aug–Oct: сильно плюс, PATH=0%, много TP2/BE, убытки = SL.
  Nov: +~6.1k, win~71%, PATH появился mid-month (~12%).
  Dec: почти flat / еле плюс, win~40%, PATH ~50%+ closes, TP2 резко реже.

Контрфакты:
  • Убрать все PATH-сделки из Dec → остаток ~+1.2k (те же entry rules всё ещё находят TP2).
  • Блок всех COUNTER за месяц Dec НЕ лечит (COUNTER в Dec даже слегка в плюсе).
  • Кулдаун 30м дал РОВНО один лишний минус 17.12 (SELL PATH в 17:15, через 35м после PATH 16:40);
    утренние/дневные минусы к кулдауну не относятся.

Вывод оператора (согласились): вопрос к правилам/PATH, не «вернуть 60м чтобы реже ошибаться».
Рынок перед НГ — ранняя гипотеза; важнее PATH-режим + пила/dump (гэп 7.12 BR ~+1.2 после weekend).

════════════════════════════════════════════════════════
4. НАСТРОЙКИ / ПРАВИЛА — ЧТО ИЗМЕНИЛИ В ЭТОМ ЧАТЕ
════════════════════════════════════════════════════════

A) Cooldown после SL/PATH
  application.yml: cooldown-bars-after-sl: 6  (= 30 мин; было 12 = 60 мин)
  TrendAutoConfiguration default: 6
  PATH регистрируется как stop (registerStopLoss) → стартует кулдаун.
  Commits: IMOEX `8aafbaa`, core `b5226f9`

B) PATH сужение (NOV2026_POST_FILL_PATH, PostFillPathExt)
  Было больно: micro cut с 45% риска к SL + knife/rocket с ~0% progress.
  Сейчас Exclusive flatten:
    • OHLC cut ≥85% к SL — без изменений
    • MICRO_CUT_PROGRESS = 0.70 (было 0.45) — DOM/whale/spoof
    • knife/rocket Exclusive: только если progress ≥50% (positional cancel-tail по-прежнему на голый knife)
    • cut только underwater (progress > 0 на close)
    • если MFE/бар уже касался TP1 → PATH НЕ режет (откат ведёт manage/BE/SL, не PATH)
  Commits: `d6a7cb8`, `385aae0`, `29e7a0e`
  Флаг: PostFillPathFlags / -Dtrinity.postFillPath=false для A/B offline.
  Positional: PATH flatten выключен (только cancelWorking хвоста) — не включать flatten без A/B.

C) COUNTER после PATH/SL (тот же день)
  COUNTER = вход против HTF часа (BUY при HTF DOWN / SELL при HTF UP); в notes/rationale «COUNTER×0.6».
  После registerStopLoss → stopOutToday=true до rollDay.
  Новые actionable COUNTER планы → noTrade «post-SL/PATH: counter-trend blocked rest of day».
  WITH/FLAT после кулдауна по-прежнему можно (с one-setup/unlock).
  Commit: `385aae0` TrendRobotEngine

D) Soft lessons (не выключать вслепую)
  LOSS → CAUTION (wait / size×0.5) по похожему стеку на входе (delta/DOM/фаза/HTF).
  НЕ кодирует «шип, потом пошло куда надо» — только fingerprint входа.
  SUCCESS wins → preferArm nudge; LOSS caution сильнее.
  PATH-loss попадает в книгу. Не путать с «прогнозом ML».

E) Observe resume MEGA dupes
  scripts/trend_observe_resume.sh: *(N)* файлы → канон по самому большому дублю; upgrade stale canon.
  Commit: IMOEX `6c44e39` (на main)

════════════════════════════════════════════════════════
5. ЧТО ОПЕРАТОР ЖДЁТ ДО КОНЦА ДЕКАБРЯ
════════════════════════════════════════════════════════
• Наблюдать Exclusive после рестарта с суженным PATH + 30м cooldown + COUNTER gate.
• Красный флаг: не «день без сделок», а неделя fills почти без TP2 / PATH% снова ~50%.
• Не ослаблять bounce-confirm / hunt ради «больше сделок» без данных.
• PATH целиком OFF — только как осознанный A/B paper, не default; тезис «без PATH лучше»
  путали с «без PATH-сделок» (skip entries), а не «те же входы доезжают до TP2».

════════════════════════════════════════════════════════
6. ТИПИЧНЫЕ РАЗБОРЫ «ПОЧЕМУ НЕ КУПИЛ / ПОЧЕМУ СЛИЛ»
════════════════════════════════════════════════════════
1) Зелёная у BOT до 10:20 → session edge.
2) После PATH −N → cooldown + ONE_SETUP + иногда knife/soft/macro; «красивый» повтор с нижней
   полки часто в этом окне (пример 17.12 после −143 @11:40).
3) «На графике в сделке, полка ниже» → проверить fair-paper-state: часто уже TP2/закрыто;
   вход был с верхней кромки тогдашней BOT; day-lock полка могла переехать.
4) Плашка «ждёт» vs стол — смотреть lane open/pending + journal, не только FAB copy.

Команды-шпаргалки:
  python3 filter journal Exclusive by day / exitReason
  corpus PLAN_REJECTED buckets for day
  GET /api/trend/desk?playbook=levels-profile-br-m5 (auth)

════════════════════════════════════════════════════════
7. СВЯЗАННЫЕ ФАЙЛЫ
════════════════════════════════════════════════════════
IMOEX-core:
  trinity-trend/.../PostFillPathExt.java, PostFillPathFlags.java, PostFillPathExtTest.java
  trinity-trend/.../TrendRobotEngine.java (cooldown, stopOutToday, isCounterTrendPlan)
  trinity-trend/.../TrendAutoConfiguration.java (cooldown default)
  trinity-trend/.../LevelsProfileBrPlaybook.java (bounce confirm, COUNTER tilt)
  trinity-trend/.../ExclusiveSoftStackMemory.java, SoftLessonBookAppender.java
  trinity-runtime/.../TrendFairPaperLiveService.java (PATH live overlay, registerStopLoss on PATH)
IMOEX:
  trinity-app/.../application.yml (cooldown-bars-after-sl: 6, one-setup, session edge, …)
  trinity-app/.../static/js/operator.js (auth 401 gate)
  scripts/trend_observe_resume.sh
  docs/OBSERVE_PATH_AGENT_PROMPT.md, docs/TRINITY_CHAT_HANDOFF_PROMPT.md

════════════════════════════════════════════════════════
8. НЕ ДЕЛАТЬ БЕЗ ПРОСЬБЫ / ДАННЫХ
════════════════════════════════════════════════════════
• Не возвращать cooldown на 60м «чтобы спрятать плохие входы».
• Не выключать PATH по умолчанию; не возвращать micro 0.45 / knife@0%.
• Не ослаблять require-bounce-confirm / OCT2026 hunt veto ради активности.
• Не смешивать Exclusive разбор с positional/invest/arb в одном «сливе дня».
• Не пушить/мержить без явной просьбы (на этом handoff main уже содержит фичи).
• Не править statement задним числом.

════════════════════════════════════════════════════════
9. СЛЕДУЮЩИЕ РЫЧАГИ (если Dec PATH% останется токсичным)
════════════════════════════════════════════════════════
• A/B PostFillPathFlags=false на paper неделю vs текущий суженный PATH.
• Жёстче FLAT-HTF bounce (много Dec PATH на FLAT) — только с replay/цифрами.
• Post-loss: не только COUNTER block, а stricter touchQ / один fill после PATH.
• Не трогать positional PATH-flatten (уже off).

Начни с: git status обоих репо + последние Exclusive closes в journal за сегодня/вчера;
не предлагай откат кулдауна/PATH без цифр. Оператора зовут Иван; тон — прямой.
```

---

## Краткая шпаргалка изменений (для человека)

1. Auth: показывать «войти» при 401/expiry, не молчать.  
2. Exclusive Dec плохой в основном из‑за **PATH-частоты**, не из‑за « Holidays».  
3. PATH: micro 70%, knife≥50%, только минус, не после TP1-tag.  
4. Cooldown 30м; после PATH/SL — **запрет COUNTER** до конца дня.  
5. Всё на `main` обоих репо на 18.12.2026.
