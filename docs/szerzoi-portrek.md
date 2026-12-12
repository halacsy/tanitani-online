# Szerzői portrék és ellenőrzés

A követelményeket a [#41 PRD](https://github.com/halacsy/tanitani-online/issues/41)
rögzíti. A hozzárendelés a migrált cikkek beágyazott képeinek `alt`
attribútumát veti össze a cikkhez kapcsolt szerző nevével. Az összehasonlítás
Unicode-normalizálást, kisbetűsítést és szóköz-normalizálást használ; részleges
névegyezésből, fájlnévből vagy arcfelismerésből nem készül hozzárendelés.

Egyetlen, helyben létező képjelölt automatikusan használható. Az ismétlődő
képútvonal egy jelöltnek számít. A 2026. december 12-én egyeztetett szabály
szerint több képjelölt esetén is készül választás: a képek kivágásának
átnézésekor a közelebbi portrét részesítjük előnyben, egyébként az újabb fájlt.
A 27 átnézett többképes eset választása és a választás módja a döntéstárban
van (`selectionMethods`). Ez nem személyazonosság-ellenőrzés; az egymás mellé
rendelést a cikkek névadatai indokolják.

Új, még át nem nézett többképes esetnél a program az eredeti médiakatalógus
`createdAt` dátumával választ. Ha ezek hiányosak, az egyes képek első
forráscikkének dátumával hasonlít, és ezt külön jelzi. Ha egyik dátumsor sem
teljes, stabil fájlnévsorrend szerint választ, dátum nélküli figyelmeztetéssel.
A helyi fájlidő soha nem számít. Hiányzó fájl nem választható, névütközésből
nem készül hozzárendelés. A forráscikk, az eredeti képcím és az eltérő
forrásbeli névalakok is visszakereshetők az ellenőrzőoldalon.

## Ellenőrzőoldal készítése és átadása

```sh
npm run authors:photos
```

Az eredmény a `reports/author-photos.html`. Egyetlen, önálló fájl: a képeket
beágyazva tartalmazza, ezért önmagában átadható Imrének, és böngészőben,
bejelentkezés és helyi szerver nélkül megnyitható. A forráscikkek és profilok
linkjei a publikus production webhelyre vezetnek, ezekhez internet szükséges.
A generált HTML nincs verziókezelve. Az ellenőrzőoldal a `/szerzoi-portrek`
útvonalon is elérhető; a fejlesztői szerver és a production build előtt
automatikusan újragenerálódik. Nem kerül a menübe vagy a sitemapbe,
és `noindex, nofollow` jelölést kap. Belépés nélkül használható.
Weben a profil- és cikkhivatkozások ugyanazon a webhelyen nyílnak meg;
a külön HTML-fájlban a production webhelyre vezetnek.

Imre külön láthatja a portréval rendelkező és a portré nélküli szerzőket;
a számlálók és szűrők az aktuális választásokat követik. Minden kiválasztott
kép elöl, a választás indokával jelenik meg, a többi kép az „Alternatívák”
részen nyitható meg. Imrének elég átgörgetnie a listát, és megírnia a hibás
hozzárendeléseket a szerző nevével és a probléma leírásával. Nincs képenkénti
jóváhagyás: a nem kifogásolt választások maradnak. Névre kereshet és állapot
szerint szűrhet. Ha közvetlenül módosítana, választhat több kép közül, vagy a
„Maradjon monogram” lehetőséggel elvetheti a képeket. A böngésző megpróbálja
helyben megőrizni a döntéseket, de az átadáshoz a „Döntések letöltése” gombbal
kell menteni. A letöltött JSON később ugyanazon az ellenőrzőoldalon vissza is
tölthető. Újragenerált jelentéshez a korábbi JSON-t kell betölteni; az új
forrásból már nem igazolható választás hibát jelez.

A letöltött fájl az explicit döntéseket és a még felül nem bírált gépi
választások indokait is tartalmazza. A megváltoztatott
választás szerkesztői döntéssé válik. A változatlan egyképes automatikus
találatok a forrásból újraszámíthatók. Az indokok importáláskor is
ellenőrzöttek; hiányzó döntés nem töröl korábbi választást vagy indokot.

## Döntések alkalmazása

```sh
npm run authors:photos -- --apply /teljes/utvonal/szerzoi-portrek-dontesek.json
```

A parancs előbb minden döntést ellenőriz: ismert szerző, hozzá tartozó jelölt,
biztonságos publikus képútvonal és létező fájl szükséges. Egyetlen érvénytelen
döntés esetén sem módosítja a döntéstárat. A hiányzó döntések nem törlik a
korábbiakat. A `null` kifejezetten monogramot kér, ezért felülírja az
automatikus találatot is.

Az érvényes döntések a `content/author-photo-decisions.json` fájlba kerülnek.
Ezután automatikusan lefut a Markdown-materializálás és újragenerálódik a
jelentés. A változások a szokásos ellenőrzés és kiadás után jelennek meg a
webhelyen; Imre böngészős választása önmagában nem publikál.

A `migrate:markdown` ugyanabból a forrásból és döntéstárból tölti ki a szerzői
`photo` mezőt, ezért migrációkor a döntések megmaradnak. A már létező,
kézzel beállított Móka János-portré a döntéstárban maradt; L. Ritók Nóra
portréja az új kivágási szabály szerint frissült, a korábbi képek továbbra is
alternatívák a forráscikkekből;
a nem migrált szerzői Markdown-fájlokat a migrációs generátor továbbra sem
írja át. Ezeknél a döntések alkalmazása kizárólag a `photo` mezőt frissíti.
Az archív JSON és az eredeti médiafájlok változatlanok maradnak.

A kiadás előtt az AGENTS.md teljes ellenőrzési sora szükséges:

```sh
npm run migrate:validate
npm test
npx tsc --noEmit
npm run lint
npm run build
npm run check:links
```
