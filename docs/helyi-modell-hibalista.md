# Marveen · A helyi modellek ellenőrzése

2026. december 18. · Linux · develop · 87eb0c77 és a munkakönyvtárban lévő módosítások

Az ellenőrzés alapja a `docs/javitasi-es-fejlesztesi-terv.md`. A vizsgálat a natív Linuxon futó Maya, Strata, Telegram és a hozzájuk tartozó háttérmunkások működésére terjedt ki. A csak külső hitelesítést vagy más platformot érintő tesztek nem képeznek kiadási feltételt ebben az értékelésben.

**Eredeti értékelés** · A jelenlegi Maya-üzem működik. Az automatikus tartalékmodell bevezetése előtt a célválasztás két kockázatát, a megszakított kérések kezelését és a Strata hibás alapértelmezését érdemes rendezni.

## Javítások · 2026. december 19.

A nyolc eltérést négy lépésben javítottuk. Minden lépés után újraindult az éles dashboard és a csatornaszolgáltatás. A fő ágens mind a négy alkalommal visszatért a `ready` állapotba. A mentett modellválasztásokat megőriztük.

| Lépés | Eredeti sorszám | Eredmény |
|---|---|---|
| 1 | 1, 2, 5 | Az indító elutasítja a bizonytalan, szolgáltató nélkül mentett régi Maya-nevet, ha külső célra kerülne. A munkások az explicit főmodell-választást öröklik, ha nincs saját beállításuk. A gyors munkás üresen mentett választása újraindítás után is öröklést jelent. |
| 2 | 3, 7 | A Strata alapmodellje `qwen4-35b-a3b-ud-q4_k_xl`. A `STRATA_MODEL` felülírja, a név szerint mentett régi modell megmarad. A diagnosztika a kiválasztott helyi végpontot kérdezi. |
| 3 | 4, 8 | A kliens által megszakított 128 és 256 KiB-os kérés eltűnt a sorból, a tesztvégpont egyik kérést sem kapta meg. A végigvitt 260 000 bájt sértetlenül megérkezett. A várakozó kérések közös pufferének határa 128 MiB, túllépéskor HTTP 429 a válasz. A végpontok között a régebbi indítható kérés kap elsőbbséget. |
| 4 | 6, 3 | A nyitott panel 15 másodpercenként ellenőrzi a mentett és a futó modellt, váltás közben két másodpercenként. Jelzi, ha a Strata alapmodellje hiányzik a lekért modelllistából. |

A célzott ellenőrzés 54 fájlban 812 sikeres tesztet adott. A panel és a HTML-kezelés külön futtatott 980 tesztje is sikerült, ebből kettő szerepel a célzott futásban is. A panel állapotváltását szimulált felületen vizsgáltuk. A TypeScript-fordítás és a JavaScript-szintaxisellenőrzés sikerült. Az éles API szerint a Strata alapmodellje szerepel a 8078-as végpont listájában, a 8080-as Maya aktív maradt, mindkét sor üres volt. A javításokat követően az [F4 helyi tartalékmodell](javitasi-es-fejlesztesi-terv.md#f4--automatikus-váltás-engedélyezett-helyi-tartalékmodellre) is elkészült. Az automatikus váltás ágensenként külön kapcsolható be.

## A terv teljesülése a javítások előtt

| Terület | Eredmény | Bizonyíték és fennmaradó feladat |
|---|---|---|
| J1 | Részleges | A jelölt Maya-öröklés két modellcsere és backendváltás után is helyben maradt. Korábbi egyedi modellnévnél és megmaradt egyedi szolgáltatónál külső célt kaptam. |
| J2 | Tesztkörnyezetben igazolt | A patchelt bővítmény próbái lefedik a Béta gombot, az ismétlést, külön botokat, a témák azonosítóit, a jogosultságot és az üzenetsor létrehozását. A tényleges Telegram-hálózaton két témába küldött válasz nem volt része a próbának. |
| J3 | Az indítás és átvétel tesztelve, kijelzési hiba | A tesztek igazolják a 16 perces késést, az ismétlés elleni védelmet és a kétirányú helyi modellváltást. Másik ablakból indított változás után a nyitva maradt panel tévesen jelezhet sikert. |
| J4 | Részleges | A Maya és a Strata párosított állapotában a varázsló frissítés után zárva maradt. A gyors munkás üres mentett felülbírálását az indítás elveszítheti. |
| J5 | Részleges | A natív Linux-telepítő a megfelelő tárolót és ágat használja. Az állapotellenőrzés Strata-választásnál is a Mayát hívja. Tiszta Linux-telepítés nem történt. |
| F1 | Részleges | Dinamikus lista, egyedi alapcím és kézi azonosító működik. A Strata alapértelmezett opciója a jelenlegi szerveren hibás. |
| F2 | Részleges | A tesztek elkülönítik a válaszidőt és a kézbesítési sort, kiszűrik az előző folyamat válaszait. A nyitott panel állapotfrissítése hiányos. A modelllista elérhetősége önmagában nem igazolja egy modell használhatóságát. |
| F3 | Részleges | Két külön végpont egymással párhuzamosan működik. A tulajdonosi megszakítás, a futás közbeni bontás és a két időkorlát tesztje átment. Nagy, sorban álló kérésnél a kliens bontása után is elindulhat a feldolgozás. Ugyanazon munkás különböző végpontokon váró kérései között sorrendi kockázat maradt. |
| F4 | Nyitott | A terv is nyitottként tartja számon. A meglévő kvótaalapú logika kihagyja a Maya és Strata modelleket a `src/web/model-fallback-runner.ts:165` helyen. |

## Reprodukálható eltérések és ajánlott ellenőrzések

1. **J1 · A korábbi egyedi Maya-név külső szolgáltatóhoz vezethet.** Egy szolgáltató nélkül tárolt `deepseek-review-one` név a `MAYA_MODEL=deepseek-review-two` változás után még Maya módban is az `api.deepseek.com` címet kapta. A vizsgálat az indítási környezet előállításáig tartott. A közös feloldó csak az aktuális és a gyárilag adott Maya-nevet ismeri. A három éles alágens egyelőre a gyárilag ismert azonosítót tárolja szolgáltató nélkül, így a konkrét hibás átirányítás náluk jelenleg nem áll fenn. A javítás ellenőrzésekor a bizonytalan régi nevet az indító utasítsa vissza a futó munkamenet leállítása előtt, és a kifejezett külső választást őrizze meg. Lásd `scripts/lib/maya.mjs:22`, `src/web/agent-config.ts:220`, `src/web/agent-process.ts:2095`.
2. **J1 és J4 · Régi egyedi szolgáltatót öröklő munkások.** A tesztben a fő ágensnek előzőleg egy külső egyedi szolgáltatója volt, majd a helyi választás `strata:model:qwen4` lett. Külön munkásbeállítás nélkül mindkét szimulált indítóparancs a régi `https://remote.example.invalid` címet tartalmazta. Nem történt külső modellhívás. A háttérmunkások öröklésénél is az érvényes főágens-választást kell figyelembe venni, és az önálló munkásbeállítást meg kell őrizni. Lásd `src/web/agent-worker.ts:895` és `src/web/agent-worker.ts:936`.
3. **J4 és F1 · Hibás Strata-alapérték.** A `127.0.0.1:8078` végpont a gyári Qwen 3.8 névre HTTP 404 választ adott. A listázott `qwen4-35b-a3b-ud-q4_k_xl` azonosítóra HTTP 200 érkezett. A működő választás jelenleg a névvel jelölt Qwen4 sor. A régi választásokat célszerű megőrizni, az alapértelmezést külön konfigurálhatóvá tenni, és a listából hiányzó nevet figyelmeztetéssel jelezni. Lásd `scripts/lib/maya.mjs:29`, `web/app.js:5700`, `web/app.js:21662`.
4. **F3 · Bontás után is továbbított kérés.** Egy helyi tesztvégponton nyitva tartottam az első választ. Másik ágenstől JSON-kérést indítottam, majd a várólistára kerülés után a kliensben megszakítottam a kérést. Az 1 KiB-os kontroll két másodperc múlva már nem állt sorban. A 128 és 256 KiB szöveget tartalmazó kéréseknél a kliens ugyanúgy `AbortError` hibát kapott, de az első hely felszabadításakor a tesztvégpont megkapta a teljes 131 147, illetve 262 219 bájtot. A helyfoglalás megelőzi a bejövő kérés törzsének olvasását. A bontás észlelése így késhet. A javítás ellenőrzésénél mindkét nagy kérésnek el kell tűnnie a sorból úgy, hogy a modellhez nulla bájt érkezik belőlük. Lásd `src/web/model-capacity-proxy.ts:44` és `src/web/model-capacity-proxy.ts:85`.
5. **J4 · Elvesző öröklés.** A tesztben a lassú munkás Maya, az `.env` gyors munkása Strata volt. Az API az üresen mentett gyors beállítást felülbírálásnak tekintette. A következő folyamat ugyanebből a konfigurációból újra az `.env` Stratáját töltötte be. Az üres, de kifejezetten mentett értéket külön kell kezelni a hiányzó kulcstól. Lásd `src/config.ts:49`, `src/config.ts:163`, `src/web/agent-worker.ts:142`.
6. **J3 és F2 · Elavult modellállapot.** Szimulált Chromium-próbában a `ready → pending → stopped` állapotváltásnál a rendszeres frissítés után a váltási panelen „A mentett modell fut.” maradt. A részletes nézet már az új választást mutatta. A lényeges változáskor teljes ellenőrzést kell kérni és újrarajzolni a panelt. Lásd `web/app.js:6986`, `src/web/routes/agents.ts:2678`.
7. **J5 · Téves diagnosztikai siker.** Elkülönített HTTP-próbában a kiválasztott Strata 503-at adott volna, a Maya 200-at válaszolt. A `--model` visszaadta a mentett Qwen4-et, a `--check` csak a Mayát kérdezte és sikerrel kilépett. A diagnosztika a mentett választást ellenőrizze, és nevezze meg a hibás végpontot. Lásd `scripts/doctor.sh:227`, `scripts/maya.mjs:13`.
8. **F3 · Külön sorok közötti várakozás.** Egy közös, egyszerre egy kérést futtató munkásnál a sorrend futó Maya, váró Strata, majd újabb Maya volt. A hely felszabadulásakor a később érkező Maya indult. A kód a végpontok létrehozási sorrendjében oszt helyet. Ez folyamatos terhelés esetén ugyanazon munkás másik sorát időtúllépésig késleltetheti. Az ágensenkénti korlát helyes, a sorok között a régebbi indítható kérésnek érdemes elsőbbséget adni. Lásd `src/web/model-capacity.ts:79`.

## Éles állapot és tesztkörnyezet

A két Linux-szolgáltatás aktív volt. A fő ágens és a három alágens mentett és futó választása Maya volt, mind a négy állapota `ready`. A két háttérmunkás is a közös soron át érte el a Mayát. A Maya a 8080-as, a Strata a 8078-as portot használta, külön-külön egy aktív kéréses korláttal. A két egyidejű, egytokenes helyi próba HTTP 200 és `message_stop` választ adott. Utána mindkét sorban nulla aktív és nulla várakozó kérés volt.

A tesztek a munkakönyvtár elkülönített másolataiban, külön HOME-mal és tmux-környezettel, a telepített Node.js 24.22.2 és a hozzá tartozó függőségek használatával futottak. A tervben kért Node 22 nem állt rendelkezésre. A típusellenőrzés, a fordítás, a két böngészős JavaScript-fájl szintaxisellenőrzése és a `git diff --check` sikeres volt. A friss fordítás futásidejű moduljai egyeztek az éles dist tartalmával.

Az 51 fájlos célzott Vitest-futásban 786 eset, a két külön indítószkript-próbában 15 és 32 ellenőrzés ment át. A böngészős modellpróbában a kiválasztott Strata-modell üres listafrissítés, elhalasztott kényszerített újraindítás és újratöltés után is megmaradt. Az eredeti munkakönyvtárat, a mentett választásokat és a szolgáltatások futását az ellenőrzés nem módosította.

A projekt általános Chromium-készletében 43 esetből 18 ment át és 25 hibázott. A hibák közül 14 a Gromzo QR-kódhoz, 6 a Dockerhez, 3 a Bridge párosításához és 2 a belépési varázslóhoz tartozott. Az utóbbi két esetben a várt névbeállítás helyett az opcionális kétlépcsős azonosítás képernyője jelent meg. Ezeket a próbákat el kell különíteni a már párosított Maya és Strata újratöltési próba eredményétől.

Két tesztkörnyezeti eltérést külön ellenőriztem. Az `agent-worker-clear-wait.test.ts` tesztben a szimulált munkás a korábbi konfiguráció azonosítóját adta vissza. Amikor csak a külön másolat tesztadatában figyelembe vettem az F3 által hozzáadott `#capacity` jelölést, mindhárom időzítési teszt átment. A `liveness-async.test.ts` Node 24-es próbafolyamatának neve Linux alatt `MainThread` lett, miközben a teszt `claude` nevet várt. Az éles folyamatokat a dashboard felismerte.

A teljes Maya módban indított Vitest-futásban 33 211 teszt átment, 118 hibázott és 23 kimaradt. Az 1548 tesztfájlból 51 jelzett hibát. A számok az egész projektet tartalmazzák, a helyi működést nem érintő esetekkel együtt. A célzott futás számait nem kell ezekhez hozzáadni. A teljes tesztkészlet összes hibájának egyenkénti okfeltárása nem része a helyi modellútvonalak vizsgálatának.

A reggeli összefoglaló kézbesítési próbájában a teszttelepítésből hiányoztak a helyi modellindító modulok. A teszt saját HOME-jában a rendszer Node 18-as változata indult. A szükséges indítófájlokkal és a projekt Node-verziójával megismételt `morning-stamp-gate.test.sh` mind a 16 ellenőrzése sikerült. A Telegramot ebben a mérésben helyi tesztszerver helyettesítette.

## A teljes mérés hibát jelző tesztfájljai

A lista a teljes futás visszakeresését segíti. A fájlok a `src/__tests__/` könyvtárban találhatók. A `vault-scripts-real-chain.test.ts` esetében a tesztkörnyezet felépítése hibázott, a másolatból hiányzott a `scripts/lib/maya.mjs` modul.

- `agent-code-mode-launch.test.ts`
- `agent-disallowed-tools.test.ts`
- `agent-engine.test.ts`
- `agent-extra-channels.test.ts`
- `agent-form-i18n.test.ts`
- `agent-missing-provider.test.ts`
- `agent-model-custom-provider-brackets.test.ts`
- `agent-oauth-token-file.test.ts`
- `agent-wizard-custom-provider.test.ts`
- `agent-worker-clear-wait.test.ts`
- `agents-toasts-i18n.test.ts`
- `apikey-scope.test.ts`
- `app-js-html-sinks.test.ts`
- `brew-prefix-path.test.ts`
- `channel-poller-reap-guards.test.ts`
- `channel-poller-reap-ttyless.test.ts`
- `claude-plan-fleet-wiring-own-token.test.ts`
- `db-write-gate.test.ts`
- `default-model-guard.test.ts`
- `docker-hostinger-compose.test.ts`
- `fleet-venv-path.test.ts`
- `gromzo-needs-auth.test.ts`
- `hidden-attribute-css-contract.test.ts`
- `hostinger-router.test.ts`
- `installer-brew-custom-prefix.test.ts`
- `installer-early-probe-scope.test.ts`
- `installer-linux-vps-continue.test.ts`
- `installer-macos-root-steps.test.ts`
- `isolated-channel-config.test.ts`
- `keepalive-loop-breaker.test.ts`
- `launch-path-venv-pin.test.ts`
- `liveness-async.test.ts`
- `main-agent-settings-groups-hidden.test.ts`
- `main-auth-wiring.test.ts`
- `onboarding-env-single-line.test.ts`
- `onboarding-router-route.test.ts`
- `owner-action-bridge-key.test.ts`
- `owner-gate-first-run.test.ts`
- `patch-discord-plugin.test.ts`
- `plan-token-launch.test.ts`
- `restart-wake.test.ts`
- `safe-rm-tmp.test.ts`
- `script-tests-runner.test.ts`
- `state-observer.test.ts`
- `subagent-plan-login.test.ts`
- `support-kit.test.ts`
- `tmux-stderr-attribution.test.ts`
- `toast-kinds.test.ts`
- `vault-scripts-real-chain.test.ts`
- `vault-wrapper-multiline.test.ts`
- `watchdog-custom-provider.test.ts`
