# Taní-tani Online

A `tani-tani.info` Drupal-archívumának Next.js 16 / React 19 alapú új oldala,
Decap CMS-sel. A Netlify ingyenes keretének kimerülése miatt az új példány
Cloudflare-infrastruktúrára került. Ez külön, önkéntes projekt, a személyes
Cloudflare-fiókban; nem a Budapest School infrastruktúrája.

## Elérhetőség és állapot – 2026. december 10.

- **Új oldal:** https://tanitani-online.tanitani-next.workers.dev/
- **Szerkesztés:** https://tanitani-online.tanitani-next.workers.dev/admin/
- **Beküldött üzenetek:** https://tanitani-online.tanitani-next.workers.dev/admin/feedback
- **Forrás és kiadások:** https://github.com/halacsy/tanitani-online

Az új címen a publikus archívum, a Google-belépés, a Decap CMS és az
űrlapüzenetek tartós tárolása működik. A DNS-t és a régi domain beállításait
nem módosítottuk. Az új példány és a piszkozat-előnézetek egyelőre nem
indexelhetők, és Google Analytics-mérést sem küldenek.

Két nyitott feladat:

1. Az űrlap **e-mailes értesítése még nem aktív**. A címzettek Imre és Péter;
   a saját Google-postafiók egyszeri levélküldési engedélye szükséges. Az üzenet ettől
   függetlenül D1-be kerül, és a védett üzenetlistában olvasható. A kód a
   későbbi küldést és újrapróbálást előkészíti.
2. A `nyomor_szelen.ppt` 60 MB-os állomány a statikus feltöltési korlát miatt
   ideiglenesen az eredeti szerverre irányít. A többi helyi média az új
   példányon van. A régi tárhely megszüntetése előtt ezt az egy fájlt is át
   kell tenni, például R2-be; a Worker R2-kiszolgálásra fel van készítve.

A 2026. december 10-i távoli ellenőrzés mind a 4778 helyi médiafájlt
elérte: 4777 közvetlenül az új példányról, a fenti PPT átirányítással.
A médiakatalógus további 9 állománya már a régi szerveren is 404 volt;
ezekre nincs hivatkozás a migrált tartalomban. A teljes linkbejárás 61 korábban
dokumentált hibát tart nyilván (`scripts/known-broken-links.json`); új hibát
nem talált. Tehát egyetlen Cloudflare-méretkorlátos fájl van, de az archívum
régi hibái ettől még külön léteznek.

## Melyik szolgáltatás mire kell?

| Szolgáltatás | Feladata |
| --- | --- |
| Cloudflare Workers + Static Assets | Next.js futtatás OpenNext adapterrel; az előrenderelt oldalak, képek és egyéb statikus fájlok közvetlen kiszolgálása |
| Cloudflare D1 (`tanitani-feedback`) | Űrlapüzenetek, beküldési korlátozás és értesítési állapot tárolása |
| Google OAuth (`tanitani-online` projekt) | Szerkesztői belépés; kizárólag az engedélyezett, hitelesített Google-címek |
| Decap CMS + Tani-tani Online CMS GitHub App | Tartalomszerkesztés, piszkozatágak és pull requestek; a GitHub-kulcs szerveroldalon marad |
| GitHub Actions | Ellenőrzés, build, Cloudflare-kiadás és a CMS-ben megnyitható előnézet |

A Google-belépés jelenleg Péterrel kipróbálva; Imre címe engedélyezett, de az ő
saját belépését még ellenőriznie kell. A Decap tartalombetöltése és valódi
piszkozatmentése kipróbálva; a teszt-PR lezárva, a tesztág törölve. Más
szerkesztők piszkozatait ez nem módosította. Meglévő szerkesztői tartalom
publikálásával külön éles próbát még nem végeztünk.

## Költségek

**Tervezett új infrastruktúraköltség: 0 USD/hó az ingyenes kereteken belül.**
Ez kereteken alapuló becslés, nem forgalmi mérésből számolt garancia. Fizetős
csomagot nem kapcsoltunk be. Az árak USD-ben, adó és árfolyamváltás nélkül,
2026. december 10-én ellenőrzött szolgáltatói dokumentáció alapján szerepelnek.

| Tétel | Jelenlegi keret és költség | Mikor változhat? |
| --- | --- | --- |
| Statikus oldalak és média | 0 USD; a közvetlen Static Assets-kérések ingyenesek és korlátlanok, a tárhelyért nincs külön díj | A Worker kódján átmenő kérés már a Workers-keretbe számít |
| Workers Free | 0 USD; napi 100 000 dinamikus kérés, meghívásonként 10 ms CPU | Az admin, belépés, űrlap és dinamikus útvonalak használják; a Free korlát túllépése működési hibát okozhat, nem automatikus fizetős váltást |
| D1 Free | 0 USD; napi 5 millió olvasott sor, 100 000 írt sor, fiókszinten 5 GB tárhely | A kvóták több projekttel közösek; túllépéskor az adatbázis-műveletek hibázhatnak |
| GitHub Actions build | 0 USD a nyilvános repository normál Ubuntu futtatójával | Privát repository, nagyobb futtató vagy külön tárhelyhasználat esetén újra kell számolni |
| Decap és belépés | A jelenlegi megoldásban nincs külön előfizetés | Fizetős azonosítási szolgáltatást nem használunk |
| E-mail-értesítés (saját Google-postafiók) | Nincs új levélküldő-előfizetés; a meglévő postafiókot használja | A postafiók küldési korlátai és a Gmail API kvótái érvényesek; az egyszeri OAuth-engedély még szükséges |
| R2 | Nincs aktiválva, nincs R2-költség | Opcionálisan a nagy PPT-hez: Standard ingyenes keret havi 10 GB-hó, 1 millió A és 10 millió B művelet; aktiválás előtt az aktuális túllépési díjakat ellenőrizni kell |
| Domain / korábbi szolgáltatások | Nem részei az új Cloudflare-költségnek | A domain megújítása és a régi Netlify/tárhely számlája ettől még megmaradhat; ezeket nem mondtuk le |

Ha később szükséges a **Workers Paid**, annak alapdíja **5 USD/hó/fiók**:
10 millió dinamikus kérés és 30 millió CPU-ms/hó tartozik hozzá. Az ezen felüli
ár 0,30 USD/millió kérés és 0,02 USD/millió CPU-ms. Például havi 15 millió
Worker-kérés, átlagosan 7 ms CPU mellett 8 USD/hó; a statikusan kiszolgált
kérések ebben a példában nem számítanak Worker-kérésnek. Ez szemléltető
számítás, nem a Taní-tani mért forgalma. Más termékek túllépése külön tétel.

A Free kvóták fiókszintűek. A tényleges dinamikus kéréseket, CPU-használatot és
D1-sorokat a Cloudflare dashboardon kell figyelni. Sok statikus oldalmegtekintés
önmagában nem jelenti a dinamikus keret kimerülését.

Források: [Workers díjszabás](https://developers.cloudflare.com/workers/platform/pricing/),
[Static Assets](https://developers.cloudflare.com/workers/static-assets/billing-and-limitations/),
[D1 díjszabás](https://developers.cloudflare.com/d1/platform/pricing/),
[GitHub Actions](https://docs.github.com/en/billing/concepts/product-billing/github-actions),
[R2 díjszabás](https://developers.cloudflare.com/r2/pricing/).

## Szerkesztés és automatikus kiadás

Az admin Google-belépést kér. A szerver az `ADMIN_EMAILS` engedélylistát
ellenőrzi. A szerkesztőknek nem kell GitHub-fiók: a Worker a kizárólag ehhez a
repositoryhoz telepített GitHub App segítségével végzi a GitHub-műveleteket.

- **Mentés:** `cms/<gyűjtemény>/<slug>` ág és pull request készül; a stabil
  oldalt ez még nem változtatja meg.
- **Előnézet:** a `Cloudflare` GitHub Actions workflow áganként külön címet
  ad, és `cloudflare/tanitani-online` commitstátusszal jelzi a CMS-nek.
- **Publikálás:** a Decap a pull requestet a `main` ágra egyesíti; a workflow
  sikeres build után frissíti a fenti stabil Cloudflare-címet.

A workflow a `main`, `cms/**` és `codex/cloudflare-trial` ágakon fut. A régi
Netlify-konfiguráció megmaradt; ha a Netlify-integráció aktív, a főág változása
ott is buildet indíthat. A Cloudflare-kiadás nem módosít DNS-rekordot.
Részletek: [szerkesztői folyamat](docs/szerkesztoi-folyamat.md).

## Fejlesztés és üzemeltetés

Node.js 24 és `npm ci` után:

```bash
npm run dev
npm run migrate:validate
npm test
npx tsc --noEmit
npm run lint
npm run build
npm run check:links
```

Cloudflare-kiadás helyben, a stabil próbacímhez:

```bash
NEXT_PUBLIC_SITE_URL=https://tanitani-online.tanitani-next.workers.dev npm run cloudflare:build
npm run cloudflare:deploy
npm run cloudflare:check -- https://tanitani-online.tanitani-next.workers.dev --legacy-media
```

A buildet és feltöltést az OpenNext parancsaival kell végezni; a nyers
`wrangler deploy` önmagában nem tölti fel az OpenNext előrenderelési cache-ét.
A távoli ellenőrző a helyi build útvonallistájából dolgozik.

Konfiguráció: `wrangler.jsonc`, `cloudflare/*.mjs`,
`.github/workflows/cloudflare.yml`. A GitHub Actions `CLOUDFLARE_API_TOKEN`
repository-titka csak ehhez a Workerhez kap kiadási jogot.
A futtatáshoz Cloudflare-titokként szükséges: `SESSION_SECRET`, `ADMIN_EMAILS`,
`GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GITHUB_APP_ID`,
`GITHUB_PRIVATE_KEY`; az értesítési címzettek a `MAIL_TO` titokban vannak.
A küldéshez `MAIL_FROM` (a hitelesített Google-postafiók címe) és
`GMAIL_REFRESH_TOKEN` Cloudflare-titok szükséges, a már meglévő
`GOOGLE_CLIENT_ID` és `GOOGLE_CLIENT_SECRET` mellett. Brevo, Resend és SMTP-jelszó
nem szükséges; a kód ezeket nem használja. Titokértéket ne tegyünk
chatbe, dokumentációba, commitba vagy naplóba.

### Kevés értesítőlevél a saját Google-postafiókból

A Worker a Gmail API `users/me/messages/send` végpontját használja.
A szerkesztői belépés továbbra is csak `openid email` engedélyt kér.
A levélküldés külön, egyszeri, kizárólag a feladó saját fiókjához tartozó
`gmail.send` engedéllyel működik. Levelek olvasására nem kér hozzáférést.
A feladó Google-fiók jelszavát nem tároljuk.

1. A `tanitani-online` Google-projektben engedélyezd a Gmail API-t.
2. A már használt webes OAuth-klienshez a CMS callback megtartása mellett
   add hozzá a helyi beállító callbacket:
   `http://127.0.0.1:59078/callback`. Ez nem JavaScript-origin.
3. Ellenőrizd az OAuth Audience állapotát: külső, Testing állapotú alkalmazás
   Gmail-engedélyének refresh tokenje 7 nap alatt lejár. Tartós működéshez
   rendezni kell a publishing/verification beállításokat; a Workspace
   rendszergazda korlátozásai is érvényesek lehetnek.
4. A beállítást a Mac Minin indítsd el, a letöltött, gitignored OAuth-JSON-nal:

   ```bash
   node scripts/setup_gmail.mjs /path/to/client.json sajat-cim@example.com
   ```

5. Ugyanazon a gépen nyisd meg a `http://127.0.0.1:59078/setup` oldalt,
   és a saját fiókoddal engedélyezd a küldést. A segéd state, nonce és PKCE
   ellenőrzést végez, Google-aláírással ellenőrzi a feladó pontos címét és
   kizárja a kért küldési jognál szélesebb Gmail-engedélyeket. A refresh tokent
   közvetlenül Cloudflare-titokként menti, nem jeleníti meg a böngészőben.
6. Aktiváld az új titkokat tartalmazó Worker-verziót, majd egy próbabeküldéssel
   ellenőrizd mindkét postaládát és a D1 értesítési állapotát. A Gmail API
   átvételi visszaigazolása önmagában nem igazolt postaládai kézbesítés.

A beállítás és a tényleges küldés addig nem tekinthető késznek, amíg az egyszeri
engedélyezés és az élő próba nem történt meg. A címzetteket továbbra is a
`MAIL_TO` határozza meg; a látogató címe csak Reply-To. A sikertelen értesítés
D1-ben marad, és a Worker ötpercenként próbálkozik a beállított ritkítással.
A Gmail küldési API nem ad idempotenciagaranciát: bizonytalan hálózati vagy
mentési hiba utáni ismétlés duplázást okozhat. A token visszavonása, a feladó
jelszóváltoztatása vagy Google-szabályzat változása új engedélyezést igényelhet.
A DNS-beállítások nem változnak.

Források: [Gmail küldés](https://developers.google.com/workspace/gmail/api/guides/sending),
[küldési scope](https://developers.google.com/workspace/gmail/api/auth/scopes),
[OAuth Audience és a 7 napos lejárat](https://support.google.com/cloud/answer/15549945).

A Google OAuth callback pontosan:
`https://tanitani-online.tanitani-next.workers.dev/auth/callback/`
(a záró perjel szükséges). A JavaScript-origin az alapcím útvonal és záró
perjel nélkül. Új domainre váltáskor ezeket, a `PUBLIC_ORIGIN` és build URL-t
is össze kell hangolni; ez most nincs napirenden.

A tartalom forrásaira, adatvédelemre, migrációra és kötelező kiadási
ellenőrzésekre az [AGENTS.md](AGENTS.md) az irányadó.
