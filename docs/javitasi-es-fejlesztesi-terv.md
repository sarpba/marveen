# Javítási és fejlesztési terv a helyi modellekhez és a Telegramhoz

**Kiinduló állapot** · `sarpba/marveen` · `develop` · `e82af5ee` · 2026. december 14.

Az első kiadás célja, hogy egy helyi ágens modellváltáskor is csak a kiválasztott szolgáltatóhoz forduljon, és a Telegramon elfogadott válaszok a megfelelő ágenshez és témába érkezzenek. Az automatikus modellváltást csak ezek ellenőrzése után érdemes bevezetni.

A december 18-i ellenőrzés és a december 19-i javítások részleteit a [helyi modellek hibalistája](helyi-modell-hibalista.md) tartalmazza.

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
- [x] A dashboard a mentés előtt megmutatja a külső cél címét, ha a modellválasztás vagy egy szolgáltatói cím módosítása helyi végpontról külsőre irányítaná át az ágenst. Az ellenőrzés a beállított címet és a megfigyelhető futó munkamenetet veszi alapul. A modellnév és a szolgáltató külön tárolható.
- [x] Az ágens beállításaiban és a `GET /api/models/migration-preview` végponton írás nélküli előnézet mutatja a régi modellbeállításokat. A támogatott `strata:` azonosítóhoz és az egyértelműen megjelölt Maya-beállításokhoz javaslat tartozik. A bizonytalan beállításokhoz a felületen szolgáltatót kell választani. A javaslat betöltése a választót tölti ki. A konfigurációt a külön mentés írja át.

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
- [x] **Tesztek.** A [hitelesítési tesztek](../src/__tests__/onboarding-auth-probe-async.test.ts) a modul betöltése előtt rögzítik a backendet. A helyi módokat külön tesztek fedik le. A sikeres párosítás utáni oldalfrissítést mindkét helyi modellel böngészőben is ellenőriztük.

[Varázsló](../src/web/routes/onboarding.ts) · [Beállítások](../src/config-registry.ts) · [Háttérmunkások](../src/web/agent-worker.ts)

### J5 · A telepített példány a dokumentált változatot futtassa

- [x] A [README](../README.md), a [Windows-telepítő](../install-windows.ps1) és az önálló Linux-telepítő a `sarpba/marveen` tároló `develop` ágát használja fejlesztői kipróbálásra. A telepítők Node.js 22-től támogatottak, összhangban a [csomagleírással](../package.json) és a [.nvmrc](../.nvmrc) fájllal.
- [x] A `STRATA_BASE_URL` felülírható. Natív telepítésnél az alapértelmezés a `http://localhost:8080`, [Docker Compose](../docker-compose.yml) alatt a `http://host.docker.internal:8080`. A dashboard a beállított címet mutatja.
- [x] A macOS-telepítő már a modellbeállítás beolvasása előtt kiválasztja a Node-ot. A szolgáltatás a kiválasztott futtatókörnyezetet használja. A csatorna indítása és helyreállítása megőrzi a Homebrew `node@22` elérési útját.

**Elfogadás.** Tiszta Linux-, WSL- és macOS-telepítés után egyezzen a forrás tárolója és verziója. Dockerből mindkét tesztvégpont legyen elérhető. Leállított szolgáltatásnál a diagnosztika nevezze meg a hibás végpontot. A Homebrew `node@22` könyvtárára korlátozott indítást automatizált teszt fedi. A tiszta platformtelepítések és a két modellvégpont élő Docker-próbája még nyitott.

## Második kiadás – modellkezelés és állapotjelzés

### F1 · Közös modellválasztás és dinamikus modelllista

- [x] A [közös feloldó](../scripts/lib/maya.mjs) a Maya- és Strata-választást szolgáltatóra, végpontra, modellazonosítóra és ismert kontextusméretre fordítja. A fő ágens, az alágens, a háttérmunkás, az SDK és a parancssori indító ezt használja. A Linux-telepítő fordítás előtt is eléri. Ismeretlen helyi modellhez a feloldó nem állít be kontextuskorlátot.
- [x] A [modelllista](../src/web/routes/agents.ts) a két beállított végpont `/v1/models` válaszát 1,5 másodperces időkorláttal kéri le. A sikeres listát egy percig tárolja. A fő ágens és az alágensek felületén kézzel is megadható a modellazonosító, illetve kérhető azonnali frissítés. Az Ollama és az egyedi szolgáltatók saját lekérdezési módja továbbra is használható.
- [x] A **Beállítások → Agents** lapon a `MAYA_BASE_URL` és a `STRATA_BASE_URL` teljes HTTP(S) alapcíme külön menthető. A mentett cím elsőbbséget élvez a környezetben megadott címmel szemben. A listafrissítés az új címet használja, a futó munkamenet az újraindításakor veszi át.

**Elfogadás.** Két azonos nevű modell külön szolgáltatóként választható. Hibás vagy üres modelllista nem írhatja át a mentett választást. Ugyanahhoz a beállításhoz a hidegindítás, a kézi újraindítás és a felügyelő általi újraindítás azonos eredményt adjon.

### F2 · A modell állapota és mért teljesítménye

- [x] Az ágens áttekintőlapján szerepel a kiválasztott és az aktuális munkamenetben utoljára válaszoló modell, a végpont állapota, a mérések időpontja és a kontextuskeret forrása. Linuxon a válasz az [indítási folyamathoz kötött munkamenetből](../src/web/active-model.ts) olvasható ki. A Maya és a Strata állapotához a dashboard a modelllista gyorsítótárazott HTTP-ellenőrzését használja. A többi szolgáltatónál a megfigyelt válasz idejét jelzi.
- [x] A kézbesítési sor idejét a címzett nyugtájával igazolt kézbesítésből, a válaszforduló idejét a CLI befejezési adatából számoljuk. A [tokenhasználattal](../src/web/token-usage.ts) közös kimeneti számlálóból csak akkor számolunk token/másodpercet, ha ugyanahhoz a válaszhoz a teljes generálási idő is elérhető. Az ellenőrzés nem küld próbaüzenetet, és a mérési adatok csak időpontokat, számlálókat, állapotokat és modellazonosítókat tartalmaznak.

**Elfogadás.** A „nem elérhető”, „még nincs mérés” és „újraindításra vár” állapot elkülönül. Újraindítás után az első válaszig az előző munkamenet modellje nem jelenhet meg aktívként. A magyar és az angol felület ugyanazt az állapotot mutassa.

## Harmadik kiadás – terheléskezelés és kiesés

### F3 · Közös kapacitáskorlát és ágensenkénti várólista

- [x] A helyi Linux-munkamenetekből, a háttérmunkásoktól és az SDK-ból induló Maya- és Strata-modellkérések a [közös kapacitássoron](../src/web/model-capacity.ts) mennek át. A helyet a modellválasz befejezéséig vagy a kapcsolat lezárásáig foglalják. A több modellkérést küldő válaszforduló az egyes kérésekkel áll sorba. A [munkamenetenkénti zárolás](../src/web/session-send-lock.ts) marad. A dashboard jelzi a közvetlen, távoli és más Linux-felhasználó alatt futó CLI hatókörét.
- [x] A Maya és a Strata induló korlátja egy-egy aktív kérés. Az azonos alapcímű szolgáltatók közös sort használnak. Külön cím esetén egyszerre futhat egy Maya- és egy Strata-kérés. A végpontonkénti és az ágensenkénti korlát a **Beállítások → Agents** lapon állítható. A két közös háttérmunkás ugyanazt a kapacitást használja az ágensenkénti korlátnál.
- [x] A felszabaduló helyet a legrégebben kiszolgált várakozó ágens kapja. A várakozási és futási időkorlát külön állítható. Az ágens áttekintőlapján külön látszik az F3 várakozási ideje, az F2 válaszfordulója és a végpont sorhossza. A tulajdonos innen megszakíthatja a várakozó vagy futó modellkérést.

**Elfogadás.** Két, egyenként egy kérésre állított tesztvégponton egyszerre egy-egy kérés fut. A foglalt Maya sora mellett a szabad Strata azonnal indít. Egy kettőre állított tesztvégponton három ágens tíz kéréséből legfeljebb kettő fut egyszerre, és mindhárom ágens sorra kerül. Külön teszt fedi a sorból kivételt, a futó kérés megszakítását, az időtúllépést, a kapcsolat bontását és a végponthibát.

### F4 · Automatikus váltás engedélyezett helyi tartalékmodellre

- [x] A [döntés](../src/model-fallback.ts) és a [helyi végrehajtó](../src/web/local-fallback.ts) külön kezeli a kiesést és a kvótahibákat. Linuxon a tulajdonos az ágens **Beállítások** lapján kapcsolhatja be az **Automatikus váltás Maya → Strata** funkciót. Alapból kikapcsolt. Két külön, a saját gépre mutató HTTP(S) végpontot igényel. Külső cél nem választható.
- [x] A [figyelő](../src/web/model-fallback-runner.ts) percenként ellenőrzi a modelllistát. Három egymást követő kapcsolódási hiba vagy HTTP 502, 503, 504 után ellenőrzi a tartalékmodellt. A 429, a hiányzó modellnév és a lassú válasz önmagában nem vált ki váltást. A célmodellt egyetlen kimeneti tokenre korlátozott, eszközök nélküli próbával is ellenőrzi a közös sorban. Csak igazolt, szabad munkamenet válthat.
- [x] A dashboard jelzi az állapotot, az utolsó váltás okát és idejét. Öt perc folyamatos elérhetőség után automatikusan visszatér az eredeti választásra. A **Visszatérés a Mayára** gombbal a tulajdonos korábban is kérhet ellenőrzött visszatérést. A kikapcsolás megőrzi az aktuális modellt. A kézi modellmentés megszünteti az automatikát. Az eredeti feladat és az eszközhívások nem kerülnek újraküldésre.

**Ellenőrzés · 2026. december 19.** A [döntési teszt](../src/__tests__/local-fallback.test.ts) és a [szimulált végpontokkal futó próba](../src/__tests__/local-fallback-runner.test.ts) igazolta az egyszeri váltást és visszatérést, a foglalt munkamenet védelmét, a kettős kiesést, a kézi választás elsőbbségét és a sikertelen újraindítás utáni visszaállítást. A célzott Vitest-futásban 23 fájl 1305 esete ment át Node.js 24.22.2 alatt. A [Chromium-próba](../tests/browser/local-fallback.spec.ts) szimulált API-val ellenőrizte a kapcsolót, az újratöltést, a váltás kijelzését és a visszatérést. Az éles újraindítás után a fő ágens Maya módban készen állt. A 8080-as Maya és a 8078-as Strata egytokenes próbája egyaránt HTTP 200 és `message` választ adott. Az éles gépen nem idéztünk elő kiesést.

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
