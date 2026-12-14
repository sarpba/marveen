# Javítási és fejlesztési terv a helyi modellekhez és a Telegramhoz

**Kiinduló állapot** · `sarpba/marveen` · `develop` · `e82af5ee` · 2026. december 14.

Az első kiadás célja, hogy egy helyi ágens modellváltáskor is csak a kiválasztott szolgáltatóhoz forduljon, és a Telegramon elfogadott válaszok a megfelelő ágenshez és témába érkezzenek. Az automatikus modellváltást csak ezek ellenőrzése után érdemes bevezetni.

## Ütemezés

| Sorrend | Feladat | Előfeltétel | Becsült fejlesztői nap |
|---|---|---|---:|
| 1 · P0 | J1 · A téves külső modellhívás megakadályozása | Önállóan kiadható | 1–2 |
| 2 · P1 | J2 · Telegram-gombok, témák és ismételt események | J1-gyel párhuzamosan indítható | 2–3 |
| 3 · P1 | J3 · Kézbesítés modellváltás és újraindítás közben | J1 és J2 | 2–3 |
| 4 · P2 | J4 · Beállítási varázsló és háttérmunkások | A varázsló külön javítható, a munkásokhoz J1 kell | 1–2 |
| 5 · P2 | J5 · Telepítés, Docker és dokumentáció | A dokumentáció azonnal javítható | 1–2 |
| 6 | F1 · Közös modellkezelés és modelllista | J1, J4, J5 | 2–4 |
| 7 | F2 · Állapot és teljesítmény a dashboardon | J3 és F1 | 2–3 |
| 8 | F3 · Terheléskorlát és várólista | F1 és F2 | 2–4 |
| 9 | F4 · Választható helyi tartalékmodell | J3, F2, F3 | 2–4 |

A javítások becslése **7–12**, a fejlesztéseké **8–15 fejlesztői nap**. Egy fejlesztő munkájával és automatizált tesztekkel számolunk. A hardveres próbák, a kódellenőrzés és a fokozatos bevezetés ideje ezen felül értendő. A becslést J3 után a mért eredmények alapján pontosítsuk.

## Első kiadás – hibajavítások

### J1 · A helyi ágens maradjon a kiválasztott szolgáltatónál

**Reprodukálva.** A Maya alatt az „Öröklött” beállítással létrehozott alágens a konkrét `deepseek-…` azonosítót tárolja. Az `anthropic` módra váltás után a kód ehhez az `api.deepseek.com` címet választotta. A vizsgálat a cím kiválasztásáig tartott, külső kérés nélkül.

- [x] A telepítésben ismert Maya-azonosítóval rendelkező, szolgáltató megjelölése nélkül mentett ágens indítása Anthropic módban álljon meg. A hibaüzenet nevezze meg az ágenst és a javítható beállítást. Az ellenőrzés előzze meg a futó munkamenet leállítását.
- [x] Az új Maya-választásoknál külön tároljuk a szolgáltatót, a modellazonosítót és a választás módját. A Maya alapértelmezését öröklő ágens követi a `MAYA_MODEL` változását. A rögzített modell és az egyedi szolgáltatótól kapott azonosító megmarad.
- [ ] A dashboard az összes szolgáltatónál jelezze, ha a mentés helyi végpontról külsőre irányítja át az ágenst.
- [ ] Készüljön írás nélküli migrációs előnézet. A régi `strata:` azonosítókat és a bizonyíthatóan helyi beállításokat egyértelműen rendeljük hozzá. Ha egy régi névről nem dönthető el, melyik szolgáltatóhoz tartozott, kérjünk választást az adott ágenshez. A már migrált fájlok ismételt futáskor maradjanak változatlanok.

**Elfogadás.** Két külön folyamatban mentsünk, majd olvassunk vissza egy alágenst backendváltás után. A teszt ellenőrizze a ténylegesen előállított indítási környezetet is. A korábbi hibánál nulla külső kérés engedhető meg. Legyen külön eset két egymást követő `MAYA_MODEL`-váltásra, azonos modellnévre két szolgáltatónál és szándékosan választott külső szolgáltatóra.

[Modellfeloldás](../scripts/lib/maya.mjs) · [Létrehozás](../src/web/agent-create.ts) · [Mentés és olvasás](../src/web/agent-config.ts) · [Indítás](../src/web/agent-process.ts)

### J2 · A gombnyomás és a beszélgetési téma megőrzése

**Reprodukálva a bővítmény tesztmintájával.** A Telegram pipával nyugtázza a választ, de a helyi olvasó eldobja a `message_id: null` sort. Szöveges üzenetnél a témaazonosító vész el.

- [x] A bővítmény a helyi kézbesítéshez külön eseménytípussal menti a visszahívás azonosítóját, a választ és a kérdés hivatkozását. A kérdés azonosítója külön mezőben érkezik, és a tulajdonosi írási parancsok igazolása továbbiakban is a szöveges üzenetek naplójából történik.
- [x] A `message_thread_id` kerüljön a helyi ágensnek átadott szöveges üzenetbe, ha a témák engedélyezettek. A régi szöveges naplósorok maradjanak olvashatók.
- [x] A bothoz és a címzett ágenshez kötött eseménykulcs rögzítése és az `agent_messages` sor létrehozása közös tranzakcióban történik. A bővítmény a válasz fájlba mentése után nyugtáz, és sikertelen mentés után a gomb újra használható.

**Elfogadás.** A patchelt bővítményből induló tesztben a „Béta” gombnyomás ismételt beolvasás és dashboard-újraindítás után is egyetlen üzenetsort eredményezzen. Két külön bot azonos számozású üzenete egyaránt érkezzen meg. Két témából küldött szöveg a saját témájába kapjon választ. Lejárt vagy jogosulatlan gombnyomásból nulla sor keletkezzen.

[Telegram-bővítmény](../scripts/patch-telegram-plugin.py) · [Helyi fogadás](../src/web/telegram-inbound-replay.ts) · [Üzenetformázás](../src/channel-coordinator.ts) · [Parancsok igazolása](../src/web/write-evidence.ts) · [Adatbázis](../src/db.ts)

### J3 · A futó munkamenet határozza meg a kézbesítés módját

**Eredeti hiba.** A fogadó a mentett választás alapján váltott. A halasztott újraindítás közben a futó Strata munkamenet ezért elveszíthette a fogadóját. A javítás a futó tmux munkamenet indításakor beállított módot követi.

- [x] A mentés és az elhalasztott újraindítás érintetlenül hagyja a működő fogadót. A Telegram módját a futó tmux munkamenet jelzője adja meg.
- [x] Más rendszerfelhasználóval futtatott Strata-alágensnél az inkompatibilis Telegram-kézbesítést az indítás és az újraindítás előzetes ellenőrzése megállítja.
- [x] A Linuxon, a dashboarddal azonos felhasználó alatt futó Claude-munkameneteknél a dashboard külön mutatja a mentett és futó modellt és szolgáltatót. Foglalt munkamenetnél a módosítás függőben marad, ha a tulajdonos elhalasztja az újraindítást. A váltás sikeréhez az új folyamatnak a mentett modellt, végpontot és kézbesítési módot kell használnia. Telegram esetén az új folyamat saját fogadójától sikeres lekérdezés is szükséges. A megkezdett ellenőrzés a dashboard újraindítása után is folytatható. Sikertelen induláskor a felület jelzi a megfigyelt futó modellt, a leállást vagy az ellenőrizhetetlen állapotot. A mentett modell továbbra is kézzel módosítható.
- [x] A helyi kézbesítésben a Telegram-bővítmény a szöveges üzenetet a nyugtázás előtt lemezre menti. A dashboard akkor is átveszi, ha közben leállt vagy natív kézbesítésre váltott az ágens. A bothoz és ágenshez kötött eseménykulcs és az üzenetsor egy adatbázis-tranzakcióban készül. A 15 perces visszaolvasás a régi naplóbejegyzések helyreállítására szolgál. A teszt 16 perces késést, újraindítást, ismétlést, témát és hozzáférés-visszavonást is lefed.

**Elfogadás.** Az elkülönített tesztek 16 perces késést követően is ellenőrzik a helyi Telegram-sor átvételét és az ismétlés elleni védelmet. A modellváltási tesztek mindkét irányban lefedik a Strata és Anthropic, valamint a Maya és Strata közötti váltást. Külön eset a foglalt munkamenet, a megőrzött újraindítási állapot, a hibás kézbesítési mód és a sikertelen indulás. A Telegram-lekérdezés igazolása csak sikeres válaszból, az új munkamenethez tartozó fogadónál érvényes.

[Dashboard](../web/app.js) · [Mentési útvonal](../src/web/routes/marveen.ts) · [Újraindítás](../src/web/channel-monitor.ts) · [Első indítás](../scripts/channels.sh) · [Helyi fogadás](../src/web/telegram-inbound-replay.ts)

### J4 · A beállítások feleljenek meg a tényleges működésnek

- [x] **Varázsló állapotlekérdezése.** Az állapotlekérdezés és az indítás ugyanazzal a feltétellel dönti el, hogy van-e beállított modell. Maya és Strata mellett futó ágenssel, beállított csatornával és kész párosítással a `needsOnboarding` értéke `false`.
- [x] **Háttérmunkások.** A gyors munkás választhat Mayát vagy Stratát, illetve örökölheti a lassú munkás beállítását. Maya módban a választó és az API helyi modelleket kínál. A dashboard újraindítása után a módosított munkás szabad munkamenetben vált modellt. A két helyi végpont használatát elkülönített indítási teszt fedi le.
- [ ] **Tesztek.** Az [Anthropic-hitelesítési tesztek](../src/__tests__/onboarding-auth-probe-async.test.ts) rögzítsék a backendet a modul betöltése előtt. A helyi módokat saját tesztek fedjék le, beleértve a sikeres beállítás utáni oldalfrissítést.

[Varázsló](../src/web/routes/onboarding.ts) · [Beállítások](../src/config-registry.ts) · [Háttérmunkások](../src/web/agent-worker.ts)

### J5 · A telepített példány a dokumentált változatot futtassa

- [x] A [README](../README.md), a [Windows-telepítő](../install-windows.ps1) és az önálló Linux-telepítő a `sarpba/marveen` tároló `develop` ágát használja fejlesztői kipróbálásra. A telepítők Node.js 22-től támogatottak, összhangban a [csomagleírással](../package.json) és a [.nvmrc](../.nvmrc) fájllal.
- [x] A `STRATA_BASE_URL` felülírható. Natív telepítésnél az alapértelmezés a `http://localhost:8080`, [Docker Compose](../docker-compose.yml) alatt a `http://host.docker.internal:8080`. A dashboard a beállított címet mutatja.
- [x] A macOS-telepítő már a modellbeállítás beolvasása előtt kiválasztja a Node-ot. A szolgáltatás a kiválasztott futtatókörnyezetet használja. A csatorna indítása és helyreállítása megőrzi a Homebrew `node@22` elérési útját.

**Elfogadás.** Tiszta Linux-, WSL- és macOS-telepítés után egyezzen a forrás tárolója és verziója. Dockerből mindkét tesztvégpont legyen elérhető. Leállított szolgáltatásnál a diagnosztika nevezze meg a hibás végpontot. A Homebrew `node@22` könyvtárára korlátozott indítást automatizált teszt fedi. A tiszta platformtelepítések és a két modellvégpont élő Docker-próbája még nyitott.

## Második kiadás – modellkezelés és állapotjelzés

### F1 · Közös modellválasztás és dinamikus modelllista

- [ ] A J1-ben bevezetett választást egy közös függvény fordítsa le szolgáltatóra, végpontra, modellazonosítóra és kontextusméretre. Használja a fő ágens, az alágens, a háttérmunkás, az SDK és a parancssori indító is. A telepítő fordítás előtt is elérje ezt a logikát.
- [ ] A [modelllista](../src/web/routes/agents.ts) a beállított Maya- és Strata-végpontok `/v1/models` válaszát rövid időkorláttal, gyorsítótárazva kérje le. Maradjon kézi megadás és frissítés. Az Ollama és az egyedi szolgáltatók saját lekérdezési módja maradjon használható.

**Elfogadás.** Két azonos nevű modell külön szolgáltatóként választható. Hibás vagy üres modelllista nem írhatja át a mentett választást. Ugyanahhoz a beállításhoz a hidegindítás, a kézi újraindítás és a felügyelő általi újraindítás azonos eredményt adjon.

### F2 · A modell állapota és mért teljesítménye

- [ ] Az ágens adatlapján jelenjen meg a kiválasztott és az utoljára ténylegesen válaszoló modell, a végpont állapota, az utolsó mérés ideje és a kontextuskeret forrása. Használjuk az [aktív modell](../src/web/active-model.ts) és a [tokenhasználat](../src/web/token-usage.ts) meglévő adatait.
- [ ] Külön mérjük a sorban töltött időt és a válaszidőt. Token/másodperc értéket csak ismert generálási időből és kimeneti tokenszámból számoljunk. A folyamatos ellenőrzés ne generáljon fizetős próbaüzeneteket. A naplóba ne kerüljön üzenetszöveg vagy hitelesítő adat.

**Elfogadás.** A „nem elérhető”, „még nincs mérés” és „újraindításra vár” állapot elkülönül. Újraindítás után az első válaszig az előző munkamenet modellje nem jelenhet meg aktívként. A magyar és az angol felület ugyanazt az állapotot mutassa.

## Harmadik kiadás – terheléskezelés és kiesés

### F3 · Közös kapacitáskorlát és ágensenkénti várólista

- [ ] A Marveen által indított feladatoknál vezessünk be végpontonkénti közös és ágensenkénti párhuzamossági korlátot. A [munkamenetenkénti zárolás](../src/web/session-send-lock.ts) maradjon meg. A dashboard jelezze, mely közvetlen CLI-hívások esnek a korlátozás hatókörén kívül.
- [ ] A várakozó ágensek felváltva kapjanak kapacitást. Legyen időkorlát, megszakítás, látható sorhossz és hiba utáni felszabadítás. A konkrét alapértékeket az F2 mérései alapján válasszuk ki.

**Elfogadás.** Két párhuzamos feladatra állított tesztvégponton három ágens tíz feladatából egyszerre legfeljebb kettő futhat. Mindhárom ágens sorra kerül. Megszakítás, időtúllépés és folyamatleállás után is felszabadul a kapacitás.

### F4 · Automatikus váltás engedélyezett helyi tartalékmodellre

- [ ] Bővítsük a [meglévő modellváltást](../src/model-fallback.ts) és a [végrehajtót](../src/web/model-fallback-runner.ts) a helyi végpont kiesésének kezelésével. A kvótakimerülés és az elérhetetlenség külön ok legyen. Alapból kikapcsolt, ágensenként választható Maya → Strata útvonalat javaslunk. Külső célhoz külön tulajdonosi jóváhagyás szükséges.
- [ ] Javasolt induló szabály szerint három egymást követő kapcsolódási hiba után ellenőrizzük a tartalékot. Foglalt munkamenetnél várjunk a biztonságos váltásra. A visszatéréshez legalább öt perc stabil elérhetőség kelljen. A kézi választás élvezzen elsőbbséget.
- [ ] Bizonytalan kimenetelű, mellékhatással járó műveletet ne ismételjünk automatikusan. A dashboard mutassa a váltás okát, idejét és az eredeti modellre való visszatérés lehetőségét.

**Elfogadás.** Szimulált kieséskor egyetlen váltás történik, majd stabil helyreálláskor egyetlen visszatérés. Kikapcsolt funkciónál nincs váltás. Mindkét helyi végpont kiesésekor a feladat láthatóan várakozik vagy hibával lezárul, jóváhagyás nélküli külső kérés és ismételt eszközhívás nélkül.

## Ellenőrzés és bevezetés

Az előzetes vizsgálatban a kiválasztott 501 tesztből 497 ment át. A négy sikertelen eset az Anthropic-hitelesítést feltételezte, Anthropic módban mind átment. A szolgáltatóindítást vizsgáló 31 shellteszt is sikeres volt. Ez a javítások előtti részleges mérés.

1. **Minden javítás előtt** készüljön olyan teszt, amely a jelenlegi hibát kimutatja. Külön, a saját könyvtár alatt létrehozott tiszta munkapéldányban dolgozzunk, elkülönített `HOME`-mal, Node 22-vel, tesztadatbázissal és szimulált végpontokkal. Az élő telepítés védelmét hagyjuk bekapcsolva. Lásd a [közreműködési útmutatót](../CONTRIBUTING.md).
2. **Minden kiadás előtt** fusson a teljes tesztkészlet az alapértelmezett Maya módban, a modell- és hitelesítési tesztek Anthropic módban is, valamint a Strata-választást lefedő esetek. A böngészős próbák fedjék le a mentést, a megszakított újraindítást és a frissítést. Az eredményeket kiadásonként rögzítsük.

   ```bash
   npm ci
   npm run typecheck
   npm run build
   node --check web/app.js && node --check web/sw.js
   npm test
   MARVEEN_MODEL_BACKEND=anthropic npm test -- src/__tests__/onboarding-auth-probe-async.test.ts src/__tests__/main-model-resolution-parity.test.ts
   bash scripts/__tests__/channels-custom-provider.test.sh
   npm run browser-verify
   ```

3. **Próbabevezetéskor** készüljön visszaállítható mentés az érintett konfigurációkról és konzisztens SQLite-mentés. Először egy tesztalágensen próbáljuk ki a migrációt, majd külön tesztpéldány fő ágensén a modellváltást és a Telegram-kézbesítést. A próba jegyzőkönyve tartalmazza a célvégpontot, az elfogadott és sorba tett események számát, valamint a hibákat.
4. **Megállás és visszaállítás.** Téves célvégpont, elveszett vagy többször sorba tett esemény esetén állítsuk le a kiterjesztést és az érintett küldést. Őrizzük meg a függő eseményeket. Állítsuk vissza a legutóbbi ellenőrzött konfigurációt és kompatibilis verziót, majd ismételjük meg a hibát feltáró próbát. A visszaállítás ne írja felül az időközben érkezett üzeneteket. Ha a régi verzió is hibásan választana szolgáltatót, az érintett ágens maradjon leállítva.
