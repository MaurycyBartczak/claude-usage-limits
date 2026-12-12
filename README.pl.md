# usage-limits

[English](README.md) · **Polski**

Mod do Claude Code: pasek nad promptem pokazujący zużycie limitu sesji 5h i tygodniowego, z wykresem spalania tokenów.

```
Sesja 5h ━━━━━━━━━━━╸──────────────   43% reset za 2h 13m    Tydzień ━━━━━─────────────────────   18% reset za 3d 4h
Spalanie ▁▂▅▃█▂▁▄▆⠹  ostatnia 8.1k tok · śr. 5.3k · w tym tempie 100% za ~1h 40m · koszt $1.23
```

- Paski z kolorami progów: zielony do 50%, żółty do 75%, pomarańczowy do 90%, czerwony powyżej.
- Animacje: płynne wypełnianie, przebiegający połysk, pulsowanie powyżej 90%.
- Wykres tokenów zużytych w każdej turze (z subagentami), animowany w trakcie pracy modelu. Trwająca tura to słupek na żywo, który rośnie z każdym zapytaniem, także subagentów, więc wykres rusza się w trakcie ich pracy, a nie dopiero gdy odpowie główny agent (`ta tura 12.3k`).
- Prognoza, kiedy przy obecnym tempie limit 5h dojdzie do 100%.
- Odświeżanie na bieżąco: odczyt po każdym zapytaniu tury, współdzielony między sesjami; w trakcie pracy Claude'a przyciemniony odcinek `╍` i `~72%` pokazują szacowane zużycie do następnego odczytu (wyuczone z Twoich odczytów, więc to tylko szacunek). Subagenci sami nie odświeżają odczytu, więc w czasie ich pracy szacunek idzie za kosztem sesji, który liczy także ich zapytania.
- Koszt sesji w $ (równowartość cen API).
- Powiadomienia przy przekroczeniu 50%, 75% i 90% oraz po resecie limitu.
- Po przekroczeniu 90% limitu 5h lub tygodniowego dowiaduje się o tym sam Claude, raz na okno: krótka notka w rozmowie prosi go o domknięcie pracy w dobrym miejscu, tańsze kroki i pytanie przed czymś dużym. System prompt się nie zmienia, więc jego cache zostaje. Wyłączysz to opcją **Claude wie o limicie przy 90%** w `/config`.
- Dźwięk przy 90% (Windows: PowerShell, macOS: afplay).
- Narzędzie `usage_limits` dla agenta: Claude może sam sprawdzić Twoje limity, gdy o nie zapytasz albo przed dużą robotą.

## Historia między sesjami i /limity

Mod zapisuje zużycie we własnym magazynie, sumując wszystkie sesje:

- Wykres spalania i prognoza limitu 5h ciągną się dalej w nowej sesji zamiast startować od zera, a pasek pokazuje dzisiejsze tokeny.
- `/limity` otwiera (a drugie `/limity` chowa) panel z ostatnimi 14 dniami:

```
Ostatnie 14 dni
nd  18.10 ━━━━━━━━━━━━━━━━━━━━──────────  120k 5h  80% 7d  30% $3.50
pon 19.10 ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━  412k 5h  87% 7d  34% $7.11
7 dni: 532k tok · śr. 266k/dzień aktywny · $10.61
```

Każdy dzień pokazuje zużyte tokeny, najwyższy odczyt limitu 5h i tygodniowego oraz koszt. Dni liczą się według lokalnego czasu komputera. Wyłączysz to opcją **Historia między sesjami** w `/config`.

## Panel zadań /zadania

`/zadania` otwiera (a drugie `/zadania` chowa) panel z zadaniami z planu:

```
Tryb kompaktowy — plan wdrożenia
━━━━━━━──────────────────── 1/4 zadań
kroki: 4/13
✔ Task 1: Opcja w konfiguracji        3/3
▶ Task 2: Układ jednowierszowy        1/4
○ Task 3: Tłumaczenia                 0/2
```

- Rozumie różne układy planu:
  - nagłówki zadań z krokami pod spodem (`### Task 3`, `## Zadanie A1`, `### Etap 2`, `## 4. Widok`; przy fazach nad zadaniami bierze zadania, przy nagłówkach `Krok`/`Step` pod zadaniem bierze zadania),
  - checkboxy `- [ ]`, `* [x]`, `+ [X]`, `1. [ ]`, gołe `[ ]`, znaczniki Obsidiana `[/]` (w toku) i `[-]` (anulowane),
  - zagnieżdżoną listę (`- [ ] Task 1` z krokami pod spodem) albo płaską listę, w której każdy punkt jest zadaniem,
  - tabelę z kolumną `Status` / `Stan` / `Zrobione` (`✅`, `[x]`, `done`, `w trakcie`…),
  - stan zapisany przy nagłówku albo punkcie: `✅`, `✔`, `~~przekreślone~~`, `(done)`, `— zrobione`, `[WIP]`, `(w trakcie)`,
  - nagłówki zadań bez żadnych checkboxów: wtedy stan dają zadania Claude'a albo księga postępu.
- Łączy listę zadań Claude'a (`TodoWrite`, `TaskCreate`, `TaskUpdate`) z planem: zadanie `Task A1: …` odhacza w planie `Task A1`, a gdy nie ma numeru — zadanie o podobnym tytule. Pod planem zostają tylko zadania, których w planie nie ma. `TodoWrite` subagentów (ich prywatne listy) nie nadpisuje listy sesji.
- Sam wczytuje plik planu, gdy Claude go zapisze, edytuje albo otworzy. Plik tylko otwarty (np. README z checkboxami) ani księga wskazująca inny plan nie podmieniają planu, który jest jeszcze w toku.
- Śledzi plany wykonywane przez `subagent-driven-development`: księga postępu (`.superpowers/sdd/<plan>/progress.md`) oznacza zadania jako zrobione albo w toku, choć checkboxy w planie zostają puste; rozumie też identyfikatory z literami (`Task B4: complete`). Księga jest szukana w repozytorium, w którym pracuje sesja (także w worktree, gdziekolwiek leży plik planu), nad folderem planu, w folderze `sdd/<plan>/` obok niego, w workspace z sufiksem (`<plan>-<folder>`) i wszędzie, gdzie wskaże ją wywołanie narzędzia (wynik `sdd-workspace`, także ścieżki Git Bash `/d/...`); księga, której pierwsza linia wskazuje inny plan, jest pomijana. Gdy Claude zapisuje, czyta albo dopisuje coś do księgi, panel wczytuje plan, który ona wskazuje.
- Claude prowadzi to sam, bez poleceń: póki w panelu jest niedokończony plan, dostaje w system prompcie krótką sekcję z prośbą, by zgłaszał postęp narzędziem moda `plan_progress` (`task: "A1", status: "completed"`). Działa to też w sesjach bez `TaskCreate`/`TodoWrite`. Sekcja ma stałą treść i ścieżkę planu, bez niczego z samego pliku (tytuły z cudzego pliku nie trafiają do system promptu), i zmienia się tylko przy zmianie planu, więc nie psuje cache'u promptu. Zgłoszony postęp zostaje zapamiętany także dla kolejnych sesji z tym planem. Wyłączysz to opcją **Claude prowadzi zadania planu** w `/config`.
- Subagent wysłany do zadania planu (opis w stylu „Implement Task B1”) od razu oznacza to zadanie jako rozpoczęte.
- Przy każdym zadaniu planu widać, ile trwało i kosztowało (`12 min · $0.84`): zegar biegnie od chwili, gdy zadanie ruszyło, do jego ukończenia, a wydatki sesji w tym czasie liczą się temu zadaniu (dzielone między zadania idące równolegle, z requestami subagentów). Pod planem prognoza reszty ze średniej ukończonych zadań: czas, dolary i część limitu 5h (według stawki, której nauczyły się paski), z ostrzeżeniem, gdy nie zmieści się w tym, co zostało z bieżącego okna 5h. Zapamiętane także dla kolejnych sesji z tym planem. Wyłączysz to opcją **Czas i koszt zadań planu** w `/config`.
- Subagenci są widoczni pod zadaniem, dla którego pracują, póki działają (`↳ przegląd specyfikacji (Spec compliance review, 3 min)`), a zadanie prowadzone przez subagentów pokazuje swój etap, rozpoznany z opisu i typu subagenta: implementacja, przegląd specyfikacji, przegląd jakości, poprawki, z liczbą rund poprawek. Subagent, którego opis nie wskazuje zadania, liczy się do jedynego zadania w toku.
- Panel jest klikalny: kliknięcie zadania przestawia jego stan (nierozpoczęte → w toku → zrobione → nierozpoczęte), a `→` obok wpisuje do promptu „Kontynuuj plan … od zadania A1.”. W aplikacji desktopowej kliknij prawym przyciskiem ścieżkę pliku planu w rozmowie (link albo zaznaczenie) i wybierz **Pokaż plan w panelu zadań**.
- Ostatnie plany, z każdej sesji, z ich postępem: `/zadania ostatnie` je listuje, `/zadania 2` pokazuje drugi, a panel wypisuje je pod planem do kliknięcia.
- Powiadomienia: gdy zadanie planu jest gotowe (`✔ Task A1: … (12 min · $0.84)`), raz, gdy gotowy jest cały plan (z jego czasem i kosztem), i raz, gdy zadanie w toku od 20 minut nic nie kosztuje (Claude stanął albo czeka na Ciebie). Wyłączysz je opcją **Powiadomienia o zadaniach planu** w `/config`.
- Opcjonalnie mod sam odhacza plik planu: z opcją **Odhaczaj zadania w pliku planu** w `/config` (domyślnie wyłączona, bo zmienia Twój plik) zrobione zadanie dostaje zaznaczone checkboxy (`- [x]`, także punkty nadrzędne), a zadanie bez checkboxów ✅ za nagłówkiem. Nic innego w pliku się nie zmienia, łącznie z końcami linii. Mod zapisuje tylko plan wczytany przez `/zadania`, napisany lub edytowany przez Claude'a, zatwierdzony w trybie planu albo leżący w folderze sesji (bez dowiązań po drodze), i nigdy, gdy plik zmienił się od ostatniego odczytu przez panel.
- Panel sprawdza plik planu i jego ledger co 3 sekundy, póki coś się zmienia, a rzadziej, gdy nic się nie dzieje (do co 30 sekund); każde narzędzie uruchomione przez Claude'a przywraca sprawdzanie co 3 sekundy.
- Lista zadań i wczytany plan zostają przy rozmowie: po `/resume` panel pokazuje to samo.
- Pokazuje plan zatwierdzony w plan mode.
- `/zadania ścieżka/do/planu.md` wczytuje plan ręcznie, `/zadania wyczyść` go zapomina. Panel śledzi plik, gdy kroki są odhaczane.
- W pełnoekranowym układzie terminala (od 110 kolumn) panel staje obok rozmowy, w zwykłym nad promptem.

Dane o limitach przychodzą z odpowiedzi API, więc pojawiają się po pierwszej odpowiedzi w sesji (tylko na subskrypcji Pro/Max).

## Ustawienia

W `/config`:

- **Język / Language**: `pl` (domyślnie) albo `en`.
- Każdą funkcję można włączyć lub wyłączyć (domyślnie wszystko włączone): paski 5h i tygodniowy, wykres spalania, prognoza, koszt, szacunek na żywo, historia, animacje, powiadomienia przy progach, dźwięk przy 90%, powiadomienie o resecie.

## Instalacja

W sesji Claude Code w terminalu:

```
/plugin install usage-limits --marketplace MaurycyBartczak/claude-usage-limits
```

Odpowiedz `y`, żeby dodać marketplace, potem wybierz zakres (Enter = user).

Z powłoki:

```
claude plugin install usage-limits --marketplace MaurycyBartczak/claude-usage-limits
```

W aplikacji desktopowej (gdzie `/plugin` nie działa): kliknij + obok pola promptu, potem Plugins, Add marketplace z `MaurycyBartczak/claude-usage-limits`, potem Add plugin.

## Licencja

[MIT](LICENSE)
