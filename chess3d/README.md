# 3D Sakk

Egy önálló, böngészőben futó 3D sakk játék egyetlen HTML fájlban (`index.html`).
Nincs külső függőség (nincs CDN, külső script, font vagy kép): minden
CSS és JS inline, tehát `file://` megnyitással is működik.

## Megnyitás

Nyisd meg a `index.html` fájlt bármely modern böngészőben (WebGL szükséges).
Például: `file:///.../chess3d/index.html`, vagy egy helyi szerverrel:
`python3 -m http.server` és böngészőben `http://localhost:8000/chess3d/`.

## Irányítás

- **Húzás (egér / ujj):** kamera forgatása.
- **Görgő / két ujj csipetése:** zoom.
- **Kattintás / érintés:** figura kijelölése, majd a kiemelt célmezőre kattintva lépés.
- A legális célmezők zölden (ütés pirosan), a kijelölt figura sárgán, az utolsó
  lépés kékén, a sakkban levő király pirosan jelenik meg.

## Játékszabályok (teljesen implementálva)

- Minden figura lépésgenerálása, akadálykezelés, ütés.
- Sakk, sakk-matt, patt (döntetlen lépés hiányában).
- Sáncolás mindkét irányban (király és bástya oldal), útvonal-szabadság és
  "nem sakkban / nem megy sakkba" ellenőrzéssel.
- En passant (ütés menet közben).
- Gyalogpromóció választással (királynő / bástya / futó / huszár).
- 50 lépéses döntetlen és háromszori ismétlés döntetlen.
- Lépésváltás, lépéstörténet koordináta-jelöléssel (pl. `e2-e4`, `O-O`, `e7-e8=Q`).

## Funkciók

- Új játék, visszavonás (undo).
- Kettes módkapcsoló: **Ember-ember** és **Ember-gép**.
- Gép (egyszerű minimax + alpha-beta, figura-táblázatokkal), 2-4 mélységben
  állítható ("Gép erőssége").
- Magyar UI.

## 3D megoldás

Saját, minimális WebGL renderer (shader + simple geometria), perspektivikus
kamerával. A tábla és a 32 figura PROCEDURÁLISAN előállított hálókban van
(henger, gömb, kúp, tégla elemekből összeállítva), lapos megvilágítással
(kétoldalas normál), pálya-kamerával (forgatás + zoom). A kattintás-választás
sugár-sík metséssel történik a tábla síkján (ray pick).

## Technika

- Egyetlen `index.html`, ~1450 sor, ~57 KB.
- Tiszta sakk-motor (perft-tesztelt), negamax AI, 3D matematika (mat4, vetítés,
  picking) minden DOM-függőség nélkül, így külön tesztelhető.