# Runriket

Ett webbaserat strategispel i realtid i nordisk vikingatid. Spelaren bygger upp sin gård, tränar krigare,
plundrar rövarläger och andra hövdingar, handlar med grannar och försvarar sig bakom palissaden.
Byn växer även när spelaren inte är inloggad.

Det här är en spelbar prototyp. Den ligger i en egen mapp och delar ingen kod med resten av repot.

## Kom igång

Kräver Node.js 22.13 eller senare. Inga beroenden behöver installeras (servern använder Nodes inbyggda `http` och `node:sqlite`).

```bash
cd game
npm start          # http://localhost:3100, normal hastighet
npm run dev        # 50x hastighet och omstart vid ändringar, för att testa
npm test           # 27 tester av regler, motor och API
```

| Miljövariabel | Standard | Betydelse |
|---|---|---|
| `PORT` | 3100 | Port för webbservern |
| `SPEED` | 1 | Världens hastighet. 10 gör produktion, byggen, träning och resor tio gånger snabbare |
| `DB_FILE` | `game/data/runriket.db` | SQLite-databasen med hela världen |
| `MAP_RADIUS` | 40 | Kartan går från −40 till +40 på båda axlarna (81 × 81 rutor) |
| `PROTECTION_HOURS` | 72 | Fridslöfte för nya spelare, före hastighet |
| `COOKIE_SECURE` | av | Sätt `1` bakom HTTPS |
| `STONE_DAYS` | 14 | Dagar (före hastighet) tills runstenarna reser sig |
| `GLORY_GOAL` | 1000 | Ära som krävs för att vinna säsongen |
| `SEASON_RESET_DAYS` | 3 | Dagar (före hastighet) från segern till att en ny värld startar |
| `TRUST_PROXY` | av | Sätt `1` bakom en omvänd proxy, så att inloggningsspärren räknar per besökare (X-Forwarded-For) |

## Vad som finns

| | |
|---|---|
| **Konton** | Registrering och inloggning (scrypt), sessionscookie (HttpOnly, SameSite=Strict). |
| **Tre klaner** | *Svear* (Sköldmur: +15 % försvar, dubbelt grundförsvar från palissaden), *Danir* (Härnadståg: +12 % anfall, 10 % snabbare träning), *Norrmän* (Sjöfarare: 20 % snabbare och 25 % mer last). |
| **Byn** | Tretton byggnader: Långhus, Huggarläger, Stenbrott, Järngruva, Gård, Förråd, Jordkällare, Palissad, Övningsplats, Smedja, Stall, Marknad och Tingshus. Byggkrav, byggkö med två platser och möjlighet att avbryta det sista bygget. |
| **Råvaror** | Timmer, sten, järn och föda produceras i realtid och begränsas av förrådet. Terrängen under byn ger +15 % av en råvara (skog → timmer, kullar → sten, fjäll → järn, äng → föda). |
| **Trupper** | Spjutbärare, yxkämpe, bågskytt, spejare, ryttare, bärsärk, nybyggare och jarl med egna värden för anfall, försvar, fart, last och föda. Trupper äter föda; tar födan slut deserterar de. |
| **Karta** | Genererad terräng med sjöar som inte kan bebos. Rövarläger i tre styrkor som fyller på sina trupper över tid. Nya spelare placeras i en växande ring runt mitten. |
| **Uppdrag** | Plundra (kort strid: plundrarna förlorar ungefär hälften så mycket som vid ett anfall, men försvararna överlever delvis), Anfall (förloraren utplånas), Spana (råvaror, trupper och byggnader) och Förstärk. Förstärkningar kan kallas hem eller skickas hem. |
| **Balans** | Varje trupp har en roll: spjutbärare är billigast försvar, yxkämpar billigast anfall bland fotfolket, bågskyttar en allroundtrupp, ryttare bär mest och rör sig snabbast, och bärsärkar ger mest anfall per råvara och per föda. Varje ny nivå på en råvarubyggnad tar längre tid att betala sig (cirka 8 timmar på nivå 1, 45 timmar på nivå 20). Rövarläger har svaga vakter men välfyllda förråd, så att plundring lönar sig redan med en mindre här. |
| **Runstenar och säsongens mål** | Efter `STONE_DAYS` dagar (delat med hastigheten) reser sig runstenar på kartan: den stora Världsstenen i mitten och en ring av mindre stenar. Draugar vaktar dem. Stenarna erövras med jarlar som en by, men kräver ingen plats i Tingshuset, kan inte byggas på och skyddas aldrig av fridslöfte. Varje timme ger en sten ära åt ägarens fölag (Världsstenen dubbelt). Den som först når `GLORY_GOAL` ära vinner säsongen, och alla får en rapport. |
| **Kämpe** | Varje spelare har en kämpe i huvudgården. Den tränas inte och äter inget, men får erfarenhet av fiender som faller i strider den deltar i. Varje nivå ger en poäng till Styrka (egen kraft), Anförare (+2 % anfall för hären), Sköldbärare (+2 % försvar där den står) eller Plundrare (+5 % bärförmåga). Faller den kan den väckas igen i huvudgården mot råvaror och tid. |
| **Äventyr och utrustning** | Var sjätte timme dyker ett äventyr upp nära huvudgården (högst tre åt gången, de försvinner efter två dygn). Kämpen färdas ensam: lätta, medelsvåra och svåra äventyr ger mer erfarenhet, byte och chans till föremål ju svårare de är, men också större risk att falla. Styrka sänker risken. Föremålen bärs i fyra platser: vapen (+anfall), brynja (+försvar), fana (+% anfall för hären) och amulett (+% erfarenhet), i tre kvaliteter. |
| **Hamnar och långskepp** | Byar vid sjö eller kust kan bygga en hamn. Varje nivå gör resor mellan två kustbyar 15 % snabbare (trupper, köpmän och nybyggare). Kustrutor syns på kartan, och restiden räknas med hamnen. |
| **Översikt** | Alla byar på en sida: råvaror och förråd, födobalans, byggkö, träning, trupper hemma och inkommande anfall. Egna runstenar med försvarare och hot. |
| **Nya säsonger** | När en säsong är avgjord startar en ny värld efter `SEASON_RESET_DAYS` dagar. Konton, fölag och meddelanden finns kvar; alla får en ny huvudgård och kämpe. Segrare och topplacerade sparas i en lista över tidigare säsonger, som syns redan på startsidan. |
| **Strid** | Anfallsstyrka mot försvarsstyrka, där palissaden ger både grundförsvar och procent. Förlusterna följer styrkekvoten. Jordkällaren gömmer råvaror från plundrare. |
| **Fler byar** | Var femte nivå på Tingshuset **i huvudgården** ger plats för en by till (Tingshus i andra byar ger inga platser, så att erövrade byar inte kan föda en lavin av nya). Tre nybyggare grundar en ny by på en tom ruta. Platsen reserveras medan de är på väg. |
| **Erövring** | Varje jarl som överlever ett segerrikt anfall sänker byns lojalitet med 25. Vid noll tar anfallaren över byn (om det finns en ledig plats), och en jarl stannar kvar. Byn börjar på 50 i lojalitet, så den kan inte genast tas tillbaka. Byns trupper och köpmän ute i världen går förlorade, och alla som berörs får en rapport. Lojaliteten återhämtar sig med 2 per timme, så anfallen måste komma i tät följd. Varje spelares första by är en huvudgård som inte kan erövras. Rövarläger kan också erövras. Plundring erövrar aldrig. |
| **Fölag** | Allianser med namn och förkortning, ledare, inbjudningar, uteslutning och beskrivning. Medlemmar kan inte anfalla varandra, syns med grön ram på kartan och kan skriva till hela fölaget. Ledarskapet går vidare om ledaren lämnar. Egen topplista för fölag. |
| **Diplomati** | Fölag kan föreslå förbund (som måste godtas av den andra ledaren) och förklara krig. Förbundna fölag kan inte anfalla varandra; i krig får kämparna dubbel erfarenhet. Kartan visar förbund och fiender i egna färger. Medlemmarna delar stridsrapporter och har ett eget forum med trådar och svar. |
| **Varningar och aviseringar** | En röd rad överst visar fientliga härar på väg mot dina byar och runstenar och när den första når fram (men inte hur stor hären är eller om det är anfall, plundring eller spaning). Flikens rubrik visar antalet hot och olästa rapporter och meddelanden. Slår man på aviseringar får man en avisering från webbläsaren när spelet ligger i en annan flik. Aviseringar även när webbläsaren är stängd kräver att spelet körs över HTTPS med en service worker, alltså en riktig driftsättning. |
| **Meddelanden** | Inkorg och skickat mellan spelare, svara, radera och skriv direkt från kartan eller fölagslistan. Gräns mot spam: 20 meddelanden per minut. |
| **Handel** | Marknaden ger köpmän som fraktar råvaror till andra spelares byar och sedan vänder hem. |
| **Fridslöfte** | Nya spelare kan inte anfallas under de första 72 timmarna. Anfaller man själv en annan spelare bryts det. |
| **Rapporter och topplista** | Stridsrapporter till båda sidor (och till den som har förstärkning i byn), spaningsrapporter, handel och svält. Topplista efter rykte (summan av byggnadsnivåer). |

## Hur motorn fungerar

- `src/rules.js` innehåller all speldata och alla formler som rena funktioner. Balansen ändras här.
- `src/engine.js` håller världen i SQLite. En by lagrar sitt lager och tiden då det senast räknades fram. Lagret räknas upp först när något behöver det (en vy, ett bygge, en strid), så servern behöver inte uppdatera alla byar varje sekund.
- Tidsstyrda händelser (färdiga byggen, tränade trupper, arméer som kommer fram) körs i strikt tidsordning. En strid ser därför världen som den såg ut i det ögonblick armén kom fram, även om servern har varit nere.
- Servern kör händelserna varje sekund och före varje förfrågan. Allt sker i transaktioner.
- Klienten (`public/`) är vanlig JavaScript utan byggsteg. Den räknar upp råvaror och nedräkningar lokalt och hämtar nytt läge när något blir klart.

## Grafik och ljud

All grafik är spelets egen och ritad som SVG, så den är skarp i alla storlekar och fungerar med den strikta innehållspolicyn.

- **Ikoner:** 54 ikoner i `public/icons.svg` (råvaror, byggnader, trupper, utrustning, kartmarkeringar och symboler), skapade av `tools/make-icons.py`. Klienten ritar dem med `<svg><use href="/icons.svg#id">`.
- **Byvy:** en isometrisk bild av gården på en upphöjd platå, med fjäll, skog och (vid vatten) hav i bakgrunden. Varje byggnad har en egen tecknad 3D-bild i tre utvecklingssteg (nivå 1–4, 5–9 och 10+), så att gården växer synligt: långhuset får sidobyggnad, sköldar och drakhuvuden, palissaden går från träpålar till pålar på vall och till sist en stenmur med porttorn. Byggnaderna har nivån på en sköld och kastar mjuka skuggor, och marken har en målad struktur. Det som byggs syns med en hammare, och skorstenarna ryker.
- **Årstider och dygn:** byn följer spelarens kalender och klocka. På vintern ligger snö på tak, mark och träd och det snöar; på hösten gulnar och rodnar lövträden. I skymning och natt mörknar bilden och facklor fladdrar vid porten och långhuset.
- **Liv i byn:** bybor vandrar längs vägarna (fler ju större byn är) och fåglar flyger förbi. Animationerna fortsätter när sidan uppdateras och stängs av för den som valt minskad rörelse i sitt system.
- Byggnader och byvyer skapas av `tools/make-buildings.py` (`python3 tools/make-buildings.py public/gfx`).
- **Karta:** ritade rutor för äng, skog, kullar, fjäll och sjö, i två varianter var. Byar visas som små långhus som växer med byns rykte, med en flagga i färgen för vad byn är för dig (egen, fölaget, förbund, krig eller andra).
- **Startsidan:** en bild av en fjord med ett långskepp.
- Landskapen skapas av `tools/make-gfx.py` (`python3 tools/make-gfx.py public/gfx`).
- **Ljud:** skapas i webbläsaren med Web Audio, utan ljudfiler. Det ljuder ett krigshorn när en fientlig här är på väg, en klocka vid nya rapporter och meddelanden och en knackning när ett bygge blir klart. Ljudet är avstängt tills spelaren slår på det.

Bara flikrubriken och webbläsarens aviseringar använder emoji, eftersom de inte kan visa SVG.

## Nästa steg

Klart sedan förra färdplanen: diplomati med förbund, krig, delade rapporter och forum; hamnar och långskepp; äventyr och utrustning för kämpen; varningar och aviseringar vid anfall; egen grafik.

Kvar:

1. **Driftsättning för riktiga spelare:** HTTPS, backup, övervakning och riktig webbpush (service worker) så att aviseringar når fram även när spelet är stängt.
2. **Balans och test med riktiga spelare**, och skydd mot fusk med flera konton.
3. **Mer liv i grafiken:** årstider i byvyn, trupper som syns i byn, en isometrisk karta och musik.
