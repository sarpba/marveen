# A helyi ügynökcsapat

A főügynök, Marveen a Maya modellt használja. Feladata a kérés pontosítása, kiosztása, az eredmény ellenőrzése és átadása. A hét szakügynök és a két háttérmunkás a Strata Qwen4 modelljén fut. A gyors munkás a lassú választását örökli. A két végpont egymástól független, a Strata végpontján a kérések sorban várakoznak.

| Ügynök | Feladat | Saját eszközök az olvasáson és keresésen felül |
|---|---|---|
| Marveen | Koordinálás, átvétel, végső döntés | Feladatkiosztás, felhasználói csatorna |
| Kereső | Kutatás, forráskritika | Helyi SearXNG, WebFetch, Write |
| Média mágus | Kép, hang, videó | Diagnosztika, Bash, Write, Edit, helyi ComfyUI és FFmpeg |
| Hangtár | Hangadatbázis készítése, magyar leiratok pótlása | audio_build, audio_status, audio_search, diagnostics |
| Cuncimókus | Társalgás, kreatív szövegek, fordítás | Write, Edit |
| Fejlesztő | Programozás, javítás, automatizálás | Bash, Write, Edit |
| Tesztelő | Független reprodukció, tesztelés, kódellenőrzés | Bash |
| Üzemeltető | Linux és a helyi szolgáltatások állapota | Diagnosztika |

A szerepkörök a CLI beépített eszközeit és a csapat MCP-eszközeit szabályozzák. A Bash képes fájlokat módosítani. A tesztelő elkülönített munkapéldányban dolgozik az utasítása szerint. A szerepek azonos Linux-felhasználó alatt működnek, így nincs közöttük operációs rendszer szintű elszigetelés.

## Egy feladat útja

1. Marveen a `delegate` eszközzel kijelöli a felelőst, átadja a feladatot és az elfogadási feltételeket. A visszakapott üzenetazonosító a sorba kerülést igazolja.
2. A címzett a `task` eszközzel ellenőrzi a kapott azonosítót. A `recall` a saját memóriájában keres. A kész eredményt, a fájlokat, a próbákat és a korlátokat a `finish` eszközzel jelenti vissza.
3. Marveen összeveti az eredményt a kéréssel. Kódmódosításnál a Tesztelő független ellenőrzést kap. Hibánál a felelős javítást kap, siker esetén a főügynök összefoglalja az eredményt. A beérkezett nyugta lezárása nem indít újabb nyugtát.

A Kereső a `http://127.0.0.1:8888` címen éri el a SearXNG-t. A keresés nyilvános keresőkhöz is eljuthat. Bizalmas adatot ne adj meg keresőkifejezésként. A Média mágus a `http://127.0.0.1:8188` címen keresi a ComfyUI-t. Az Üzemeltető és a Média mágus `diagnostics` eszköze csak állapotot olvas.

## Hangadatbázis készítése

Adj meg egy konkrét forrásmappát a `/home/sarpba/2TB_SSD/audio_database` vagy a projekt `agents/hangtar/input` könyvtárán belül. Például így kérheted a főügynöktől a feldolgozást, ha a minták már az input mappában vannak.

> Kérd meg a Hangtárat, hogy indexelje a /home/sarpba/marveen/agents/hangtar/input mappát, pótolja a hiányzó magyar leiratokat a large-v3 modellel, majd ellenőrizd a fájlok és a hibák számát.

Az `audio_build` háttérben dolgozik. Az `index` mód FFprobe segítségével olvassa a hangadatokat, és átveszi az azonos nevű TXT és JSON kísérőfájlok leiratait. A `small`, `medium` és `large-v3` mód a hiányzó leiratokhoz helyi Faster Whisper modellt használ. A hiányzó modellt a nyilvános Systran tárból tölti le. A hanganyag a gépen marad. A felismeréshez legalább 10 GiB szabad memóriával rendelkező, más számítási folyamat által nem használt GPU kell. A feldolgozás végén a munkafolyamat kiüríti a modellt és kilép.

Az `audio_status` mutatja az eredményt és az adatbázis elérési útját. A `partial` állapot mellett ellenőrizd a hibás fájlokat. A forrásmappánként külön készülő SQLite-adatbázis a `store/audio-catalogs` alatt található. Az `audio_search` fájlnév vagy leirat alapján keres. Újrafuttatáskor a változatlan bejegyzéseket a rendszer kihagyja.

## ComfyUI és GPU-memória

A Média mágus a `comfy_start` eszközzel indítja a `/home/sarpba/2TB_SSD/ComfyUI/start_v100.sh start` parancsot. A meglévő indító minden hálózati interfészen figyel a 8188-as porton. A készültséget a `diagnostics` jelzi.

A [ComfyUI-bővítményt](../scripts/comfyui/marveen_release.py) a ComfyUI `custom_nodes/marveen_release.py` útvonalára kell telepíteni. A bővítmény minden munkafolyamat végén kéri a modellek és a gyorsítótár kiürítését. A sor kiürülése után a Média mágus a `comfy_release` eszközzel külön is kérheti a felszabadítást és ellenőrizheti a memóriahasználatot. A futó ComfyUI CUDA-környezete ekkor is foglalhat memóriát.

## Karbantartás

A [szerepek és indítási kapcsolók](../scripts/lib/local-team.mjs) a helyi `store/local-team.json` beállítással aktiválódnak. A [csapateszközök](../scripts/local-team-mcp.mjs) a meglévő dashboard-segédet használják. A modellválasztásokat az ügynökök saját konfigurációja, a `store/main-local-model.json` és a munkásoknál a `.env` tárolja.

A [telepítő](../scripts/setup-local-team.mjs) egyszeri átállításra készült a három eredeti ügynökkel rendelkező példányhoz. Újraindításhoz nincs rá szükség. A korábbi helyi beállítások a `store/backups/local-team-*` könyvtárban maradnak. Ez a mentés titkokat tartalmazhat, kezeld privátként.

A `node --test scripts/__tests__/local-team.test.mjs` teszt ideiglenes tokennel, szimulált dashboardon ellenőrzi a kiosztást és a lezárást. Éles beszélgetésbe nem ír.
