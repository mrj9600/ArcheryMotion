# Mantis' skudmodel (MantisX Archery-appen)

Beskrivelse af, hvordan MantisX Archery-appen behandler, gemmer og viser et skud. Den er grundlaget for ArcheryMotions nye trace view (planen af 29. november 2026: trace view og skudlagring som Mantis, analysebænken og BLE-laget som nu).

Kilde: MantisX Archery-appen (`com.roberts.croberts.mantis.archery`, `mantis-base.apk`), udpakket med jadx 1.5.7 til eget brug for interoperabilitet, 29. november 2026. Alt er beskrevet med egne ord; appens kode er ikke kopieret ind i projektet. Pakkeformatet står i [mantisx-protocol.md](mantisx-protocol.md), som også har faserne og Stability Score i kort form.

Kun én kilde (appens kode), men det er den kode, der faktisk kører. Steder, hvor koden var for rodet at læse sikkert efter udpakningen, er markeret **uafklaret**.

## 1. Input pr. sample

Appen bruger pakketype `'H'`: 2 samples pr. blok, 12 pr. pakke, regnet som **400 Hz**. Pr. sample:

| Navn | Indhold | Mantis' enhed |
|------|---------|---------------|
| jm | accelerationsstørrelse uden tyngde | `|F(v)| · 16/32768` g |
| gx | gyro x (buens sideakse, + = buen drejer op) | `F(v) · 2000/32768` °/s |
| gz | gyro z (buens lodrette akse, + = buen drejer til højre) | `F(v) · 2000/32768` °/s |
| absPitch | sensorens pitch | `−p` (p fra felt 7), + = buen peger **op** |
| cant | sensorens roll | `−r` (r fra felt 8): Archery-appen vender roll |

ArcheryMotion gemmer de samme felter, men i andre enheder og med andre fortegn. Sådan regnes de om:
- jm = `accMagnitude`.
- gx = `gyro[0] · k` og gz = `gyro[2] · k`, hvor k = (2000/32768)/0,07 = 0,8719.
- absPitch = `−euler[1]` og cant = `−euler[0]`.

**Mantis' tal er ikke rigtige grader.** Der er to grunde:
- Gyroskalaen 2000/32768 giver 13–17 % for lidt, målt mod en WitMotion den 25. november.
- Appen integrerer med fast dt = 1/400 s pr. sample, men MantisX sender kun ca. 340 Hz (målt 28,3 pakker/s).

Tilsammen viser et Mantis-spor ca. 0,87 · 0,85 ≈ 0,74 af den rigtige drejning. ArcheryMotion regner i rigtige grader og har regnet Mantis' grænser om (se "I ArcheryMotion").

Monteringen: appen kender BOTTOM, TOP, LEFT og RIGHT og om sensoren vender på hovedet. Til nogle hardwaretyper lægger den 15° til pitch, og ved LEFT/RIGHT også 0,3·pitch til cant. Hvornår det gælder (`r.L()`), er **uafklaret**. Ved BOTTOM uden vending er der ingen ændring, og det antager kernen.

## 2. Gyro-bias ved start (software-kalibrering)

Gyroen viser ikke 0, når sensoren ligger stille. Gyro z viser for eksempel ca. −0,3 °/s, og over et 15 s langt spor bliver det til flere graders falsk bevægelse. Appen fjerner det én gang pr. forbindelse:

- Der køres to målere samtidig:
  - **fin:** gx og gz skal holde sig inden for ±0,4 °/s af deres løbende middel i **600** samples i træk (1,5 s);
  - **grov:** ±0,8 °/s i **850** samples (2,1 s).
- Et sample uden for båndet starter måleren forfra fra det sample.
- Den første måler, der bliver færdig, giver bias: middel af gx, gy og gz. Derefter er sensoren "kalibreret", og bias trækkes fra alle senere samples. Bias måles ikke igen, før der forbindes på ny.
- Før kalibreringen trækkes der 0 fra.
- Nulstilling af cant og elevation ("Zero") kan først bruges, når kalibreringen er færdig.

## 3. Spor, buffer og live-værdier

- **Spor:** `yaw[i] = yaw[i−1] + gz[i]·dt` og `pitch[i] = pitch[i−1] + gx[i]·dt` med dt = 1/400 s, regnet ud fra gyroen efter bias. Sporet er i sensorens faste akser uden cant-kompensation, og det nulstilles aldrig under en session.
- **Buffer:** de sidste 18 s (7200 samples) af jm, yaw, pitch, absPitch og cant.
- **Live-cant:** middel af de sidste 21 samples cant.
- **Live-elevation:** eksponentiel udglatning af absPitch, 5 % nyt pr. sample (tidskonstant ca. 50 ms).
- **Live-sporet:** de sidste 400 punkter (yaw, pitch). Zoom og centrum sættes efter punkternes udbredelse og regnes om for hvert 12. sample.

## 4. Slip-detektion (archery-algoritmen)

Tjekket for hvert nyt sample, på det sample der ligger **12 samples** bag det nyeste (index i):
1. Bufferen skal have mindst 100 samples.
2. Der skal være gået mindst **800 samples (2 s)** siden forrige skud. Det første skud er altid tilladt.
3. **Bue-stilling:** middel af absPitch og af cant over samples i−40 … i−11 skal begge ligge inden for **±50°**. Ellers afvises skuddet. Grænserne for cant er læst som ±50, men deres fortegn er **uafklaret**.
4. **Ryk:** `jm[i] < 7 g` og `jm[i+1] > 7 g`.
5. **Start på rykket:** det første k i i−20 … i−1 med `jm[k] < 1` og `jm[k+1] > 1`. Findes intet, bruges i.
6. **Finjustering** omkring k ud fra sporets retning og fart i samples k−10 … k+3:
   - For hvert sample regnes skridtets længde (·1000) og vinklen mellem dette og forrige skridt.
   - Tredje forskel af farten og første forskel af vinklen bruges til at finde det første sted fra k−4 til k+2, hvor farten pludselig springer (mere end 2 × spændet over de 6 forrige), eller hvor vinklen krydser 20°.
   - Slippet er dér.

## 5. Det skud, der gemmes

**Udsnit**
- Fra højst **15 s** før slippet til **5 samples** efter. To skud kan overlappe: appen klipper kun ved det forrige skud i timer-øvelser. I archery klipper afskæringen ved −25° (afsnit 6) normalt det forrige skud væk.
- **1 s** efter slippet lægges samples fra slip+5 til nu til. Det er efterfølgen.

**Gemt pr. skud**
- Fire kurver: `pitch` og `yaw` (sporet), `absolute_pitch` og `cant`.
- `shot_index` (slippet), `hold_index` (slip − 0,75 s), `pull_index` (slip − 0,15 s).
- `trigger_hold` og `trigger_pull`: halv diagonal af sporets udbredelse (pitch og yaw) i hold_index … pull_index og i pull_index … slippet.
- `sample_rate` (400), tidsstempel, score.
- `extras` (JSON) med fase-indeks, fasetider, problemretning med mere (se 6).

**Nedsampling**
- Kun hver 4. sample gemmes (absolut index deleligt med 4, regnet fra `shot_index mod 4`).
- Undtagelse: fra 20 samples før slippet til 50 samples efter gemmes alle samples.
- Indeksene regnes om. Der sættes `downsample_rate = 4`, `archery_version = 2`, `before_full_sample_rate = 20` og `arfter_full_sample_rate = 50` (sic, med appens stavefejl; ved læsning bruges `after_full_sample_rate`, der så får standarden 50).

**Rå data:** gemmes ikke. Appen har en rå log (krypterede tekstlinjer `jm, gx, gz, abp, abr`), men den er slået fra som standard og bruges kun til fejlsøgning.

**Grænse:** en session stopper ved 100 skud.

## 6. Analyse af et gemt skud

Punkter laves af de gemte kurver.

**Punkter**
- x = yaw − yaw(slip), y = pitch − pitch(slip), i grader.
- Inde i fuld-rate-området er kun hvert 4. punkt "synligt". De andre er skjulte ekstra punkter: de tegnes, men tæller ikke med i score og fasetider.
- Efter slippet tages 100 punkter med.
- Hvert synligt punkt får sit skridt: Δx og Δy til forrige punkt.

**Slippunktet flyttes til det sidste stille punkt**
- Baglæns fra slippet, højst 49 punkter: det første sted, hvor 5 punkter i træk ligger inden for et område på under 0,025 grad².
- Fra det punkt og frem til det oprindelige slip hører punkterne til "efter slippet".
- Hvornår pilen forlader buen (`archery_arrow_index`, fasen RELEASE), regnes ud fra retningsskift i de næste 60 punkter. Den del er **uafklaret**, fordi koden var for rodet efter udpakningen.

**Faser, baglæns fra slippunktet**
1. **HOLD:** den sammenhængende periode lige før slippet, hvor punktet er under **2°** fra slippunktet.
2. **TARGET:** før det, indtil punktet første gang er **5°** eller mere væk.
3. Fra det punkt og baglæns, så længe punktet ikke er mere end **30°** under slippunktet (højst 500 punkter): det **højeste** punkt findes. **DRAW** går fra det højeste punkt til 5°-grænsen.
4. **SETUP:** alt før.
5. **Afskæring:** baglæns fra slippet findes det første SETUP/DRAW-punkt med absPitch under **−25°** (buen peger mere end 25° ned). Skuddet starter dér.

**Gemt i extras**
- `archery_draw_index`, `archery_target_index`, `archery_hold_index`, `archery_release_index`, `archery_arrow_index`.
- Fasetiderne `archery_setup_time`, `archery_draw_time`, `archery_target_time`, `archery_hold_time`. De er antal synlige punkter (100 pr. sekund), talt til slippet.

**Stability Score:** som i [mantisx-protocol.md](mantisx-protocol.md):
- Den regnes over HOLD-start til slippet, højst 300 punkter, for Δy (op/ned) og Δx (højre/venstre) hver for sig.
- Kun skridt under 0,1° tages med. Grænsen fordobles op til 10 gange, hvis der ingen er.
- De største 25 % bruges, vægtet med nærheden til slippet, og summen deles med antallet.
- Score = 100 − 1200·middel. Under 10 bliver det (score + 50)/6.
- Skuddets score er middel af de to, der er over 0.

**Problemretning**
- Fra punktet 50 synlige punkter før slippet til slippunktet: vinklen `atan2(Δy, Δx)` i 0–360° og afstanden.
- Navnet: inden for 0,2° lodret hedder det Left/Right, inden for 0,2° vandret Top/Bottom, ellers Top Left, Bottom Right osv.
- Gemmes som `problem_degrees`, `problem_distance` og `problem_direction`. Teksterne til hver retning er appens egne og bruges ikke.

## 7. Nulpunkter ("Zero")

- Kan kun bruges, når gyro-kalibreringen er færdig.
- **Cant-nulpunkt:** −(den viste, udglattede cant). Elevationens nulpunkt er −(den viste elevation), men kun hvis "juster pitch" er slået til, ellers 0.
- **Gemmes permanent** som `CANT_ADJUST` og `PITCH_ADJUST`. Det er én værdi for hele appen, ikke pr. bue.
- **Bruges kun i visningen:** værdierne lægges til cant og elevation, når de vises. De gemte kurver er uden nulpunkt.

## 8. Visningen af et skud (til trin 3)

- **Skive:** sporet tegnes på en skive (type, størrelse og afstand er indstillinger), med slippunktet på skivens midte eller på et valgt sigtepunkt.
- **Farver og markører:** faserne har hver sin farve. Efterfølgen er tegnet efter slippet. Der er markører ved udtræk, sigte og slip.
- **Sammenligning:** et tidligere skud kan vises svagt bag det nye.
- **Afspilning:** skuddet kan afspilles langsomt. På archery-skærmen rykker afspilningen 1 punkt (1/100 s) frem hvert 35. ms, ca. 0,3 gange normal hastighed. Kun de seneste 25 punkter (0,25 s) tegnes, udsnittet følger det, og cant-stregerne sidder på punktet og drejer med dets cant. Et tidligere skud afspilles svagt med, med slippene samtidig. Afspilningen stopper ved enden. Nær slippet er alle samples gemt, så dér går den langsommere. (Den fælles sporvisning har 4 punkter pr. 70 ms og 100 punkter som standard, men archery-skærmen sætter de tal.)
- **Udsnit:** visningen tegner i grader og viser en boks på ±5° om slippet, plus ±1° om punktet, hvor pilen forlod buen (ARROW_LEFT). Opsætningen, der kommer nedefra, ligger derfor næsten altid uden for billedet. Uden de punkter tilpasses visningen til sporet, dog kun med op til 25° af det. Mantis' markører er klikker, "pilen forlod buen" og slip.
- **Gradnet:** bag sporet ligger altid koncentriske ringe om slippunktet. Grå ringe ved 0,2°, 0,5°, 1°, 1,5° … 4,5°, svagere og svagere udad, og røde ringe for hver 5° (5°–55°).
- **Rigtig skive:** tegnes kun, når skivetype, størrelse og afstand er sat. Skivens størrelse i grader er atan(størrelse / afstand), og afstanden gemmes i cm (standard 20 m). Med et sigtepunkt flyttes skiven, så sigtepunktet ligger på slippunktet; forskydningen regnes også om med atan(forskydning / afstand). Et gråt trådkors går gennem skivens midte.
- **Cant-streger:** to streger ved slippunktet, 75–100 dp over og under det, drejet med cant + nulpunkt.

## Afprøvet på optagelserne (29. november 2026)

Første afprøvning, med Mantis' egen slip-detektion og Mantis' enheder. Kernen bruger nu ArcheryMotions slip og rigtige grader (se "I ArcheryMotion"); tallene herunder er fra før den ændring.

Kernen blev kørt på alle MantisX-optagelser fra 23.–29. november (ArcheryMotion fandt 178 skud; tre kopier af samme optagelse fra 24. november er talt én gang):

- **Skud:** Modellen fandt alle ArcheryMotions skud på nær 4, og den fandt ingen ekstra skud. Slippet lå mellem 38 ms før og 7 ms efter ArcheryMotions. De 4, den ikke fandt, følger Mantis' regler:
  - 2 skud med 67° og 74° cant (afvises over 50°);
  - 1 skud med et ryk på kun 4,5 g;
  - 1 skud, hvor buen pegede 55° ned, og rykket var 6,6 g.
- **Gyro-kalibreringen** blev færdig efter 1,7–1,9 s i de fleste optagelser. Bias var gz ca. −0,2 til −0,5 °/s, som i [mantisx-protocol.md](mantisx-protocol.md). To ting at være opmærksom på:
  - I tre optagelser lå sensoren ikke stille i starten. Dér blev den først færdig efter 16–254 s, og bias blev en anden (fx gx +0,30 °/s), sandsynligvis fordi buen blev holdt i hånden. Mantis-appen beder om, at sensoren ligger stille på et bord.
  - I to korte optagelser blev den aldrig færdig.
- **Score og faser:** Stability Score lå på 72–88. Hold-fasen varede 1,5–5 s, og efterfølgen og problemretningen ser rimelige ud.
  - Fasetiderne er antal punkter. Mantis regner dem som 100 pr. sekund, men med de målte 270–340 Hz er et punkt 12–15 ms.
  - Ved optagelser med tabte data (162–204 Hz) bliver tiderne endnu mere forkerte.

## Forskelle fra ArcheryMotion i dag

- **Gyro-bias:** ArcheryMotion trækker ikke bias fra. Analysebænken mærker det kun lidt, fordi den lægger gyroen sammen over korte stykker.
- **Faste akser i sporet:** ArcheryMotion regner med cant (`bowMotion`) og i grader (0,07 °/s og rigtige tider). Mantis bruger rå, faste sensorakser og Mantis' enheder.
- **Slip-detektion:** ArcheryMotion kræver en hold-fase og 6 g mod et løbende middel. Mantis bruger 7 g som et rent spring, plus kravet om, at buen ikke står over 50° skævt.

## I ArcheryMotion

Besluttet 29. november 2026: sporet bruger ArcheryMotions slip og rigtige grader, og det virker også med en WitMotion på buen. Resten følger Mantis' model.

**Rigtige grader**
- Mantis viser ca. 74 % af buens drejning. Det skyldes to forenklinger i appen, ikke en bevidst skalering:
  - gyroskalaen 2000/32768 i stedet for chippens 0,07 °/s pr. enhed (87 %);
  - en fast tid på 1/400 s pr. sample, selv om MantisX sender ca. 340 Hz (85 %).
- Kernen sampler derfor om til ægte 400 Hz (lineært mellem målingerne) og bruger gyroen i rigtige °/s. Et hul på over 100 ms (tabte data) fyldes ikke ud; sporet fortsætter bare derfra. Fasetiderne bliver dermed rigtige: et punkt er 10 ms.
- Mantis' grænser er regnet om, så faser og score opfører sig som i appen:
  - Afstande i sporet (hold 2°, mål 5°, træk 30° under) divideres med 0,74. Hold-grænsen er altså 2,7 rigtige grader.
  - Skridt fra punkt til punkt (stilhed ved slippet, Stability Score, problemretningens 0,2°) regnes kun om med gyroskalaen 0,87. Mantis' punkter varer også længere (4 samples ved 340 Hz), så den tidsfejl går ud pr. punkt.
  - Kalibreringens bånd (±0,4 og ±0,8) divideres med 0,87.
  - Buens egen vinkel (afskæringen ved 25° ned) er allerede rigtige grader hos Mantis.
- Omregningen bygger på de målte 340 Hz og er derfor ikke helt præcis. Konstanterne er `MANTIS_TRACE_SCALE` og `MANTIS_STEP_SCALE` i kernen.

**ArcheryMotions slip**
- Optageren siger til kernen, når ArcheryMotion har fundet et slip (også et manuelt skud), og skuddet klippes ud ved den sample. Mantis' egen detektion (afsnit 4) bruges ikke.
- Kommer næste slip, før der er gået 1 s, gemmes det forrige skud med den efterfølgen, der nåede at komme.

**I optageren**
- Modellen kører i `recorder.service.ts` på hovedsensoren på buen (MantisX eller WitMotion), i buens koordinater (`toBowSample`). En WitMotion sender ikke accelerationens størrelse uden tyngdekraft, så den regnes ud fra vektoren. Den bruges ikke af modellen nu, hvor slippet kommer fra ArcheryMotion.
- Modellen kører også under pauser, ligesom Mantis-appen ikke holder pause.
- Kalibreringen starter forfra ved hver optagelse. Buen skal ligge stille i ca. 1,5 s, før sporene er rigtige; `calibrated` på sporet siger, om det nåede at ske.
- Hvert skud gemmes 1 s efter slippet som et skudspor (`ShotTrace`) i tabellen `traces`: nedsamplet og analyseret som i afsnit 5–6, og koblet til skuddet med `shotId`. Det sidste skud gemmes, når optagelsen stoppes, også hvis der ikke er gået 1 s.
- Rå målinger gemmes som før, men det kan slås fra på optagesiden ("Gem rå målinger til analysebænken", husket på enheden). Slået fra gemmes kun skud og skudspor, som i Mantis-appen, og `session.rawSaved` er false.
- Skudsporene kommer med i eksport og import (`traces` i headeren, se [optagelsesformat.md](optagelsesformat.md)).

**Visningen (trin 3)**
- `ShotTraceView` (`src/app/mantis/shot-trace.ts`) tegner et skud som i afsnit 8: gradnet om slippunktet, sporet farvet efter fase (opsætning, træk, sigte, hold, efter slip), markører ved træk, hold og slip, og to cant-streger. Ringe og cant-streger sidder på slippet, som analysen placerede det (det sidste stille øjeblik).
- Under sporet står Stability Score (samlet, op/ned og venstre/højre), fasetiderne, hvilken vej sigtet gik ind i slippet, og buens cant og højde ved slippet.
- "Slip ±5°" er standard, som Mantis viser et skud. Punktet, hvor pilen forlod buen, måles ikke her, så boksen er kun slip ±5°. "Sigte" viser fra sigtet til slippet, og "Hele skuddet" viser hele sporet med opsætningen. Mantis har knibezoom i stedet for de to sidste. Vores markører er træk, hold og slip, hvor Mantis har klikker, "pilen forlod buen" og slip.
- Det forrige skud vises svagt bagved, med slippene oven i hinanden.
- "Afspil" afspiller skuddet som i afsnit 8 (1 punkt pr. 35 ms, de seneste 0,25 s), men starter højst 2 s før trækket. Det er vores egen grænse: Mantis afspiller hele den opsætning, den har gemt (op til 15 s, klippet ved −25°), og det bliver langt, når buen ikke sænkes så meget før trækket. Analysen, fasetiderne og "Hele skuddet" har stadig hele opsætningen. Uret i hjørnet viser tiden fra slippet, regnet ud fra de rigtige samples.
- Zero gemmes på enheden (én for alle skud) og lægges kun til de viste tal. Indtil live-visningen findes (trin 4), sættes Zero fra et skuds slip.
- Skudsporene ses på optagesiden under optagelsen og under Optagelser → Skudspor. Ældre optagelser med rå målinger kan få skudspor bagefter ("Lav skudspor fra optagelsen", `replay.ts`).
- Den rigtige skive (type, størrelse, afstand og sigtepunkt) kommer med ArrowPlots skiver ved sammenlægningen (se [total-archer-plan.md](total-archer-plan.md), fase 5). Gradnettet er der altid.
- **Uafklaret:** fortegnet for venstre/højre. [mantisx-protocol.md](mantisx-protocol.md) siger gyro z + = buen drejer til højre (afprøvet 25. november), men kommentaren i `bow-frame.ts` siger det modsatte. Visningen bruger + = højre. Tjekkes ved felttesten.

**Afprøvet 29. november 2026** med `node --no-warnings tools/mantis-check.mjs <fil eller mappe>`, som kører optagelserne igennem som optageren: alle skud på optagelserne fra 23.–29. november fik et skudspor (181 skud, kasserede medregnet, når tre kopier af samme optagelse fra 24. november tælles én gang). Stability Score lå på 47–90 (median 79), og hold-fasen varede typisk 3,5 s. 
**WitMotion, afprøvet samme dag** på de to optagelser fra 29. november med både MantisX og WitMotion på buen (12:19 og 12:42). Værktøjet tager WitMotion'en med `--wit`.
- **12:42** (Wit'en sad lodret): Wit'ens data kom 1,3–1,7 s senere end MantisX'ens, og forsinkelsen varierede. Skuddene er fundet på MantisX'en, så sporene skal klippes ved Wit'ens eget ryk for at kunne sammenlignes. Gjort sådan:
  - Stability Score lå inden for ca. 3 point af MantisX'ens på næsten alle skud.
  - Op/ned fulgte MantisX'ens spor på de fleste skud (korrelation 0,7–0,96 over de sidste 3 s).
  - Venstre/højre passede, når buen bevægede sig mere end ca. 0,3°. Ved de mindste bevægelser i holdet passede det ikke.
  - Hold-fasen blev kortere end med MantisX (typisk 1–2 s), og problemretningen var ofte en anden.
  - Mulig årsag: Wit'ens gyro viser 0, når den ligger stille, så kalibreringen finder ingen bias (0,00 °/s), og en lille drift under skuddet bliver ikke trukket fra. Ikke afklaret.
- **12:19:** Wit'en sad vandret med vilje, for at afprøve akserne. Venstre/højre lå derfor på Wit'ens akse 0 og ikke på −akse 1 som i `bow-frame.ts` (der regner med lodret), så optagelsen kan ikke bruges til at afprøve sporet. Op/ned passede (korrelation ca. 0,85).
- **Forsinkelsen** betyder ikke noget for sporet, når Wit'en er alene på buen, for så findes slippet i dens egne data. Men den betyder noget for live-visningen (trin 4) og for alt, der bruger begge sensorer samtidig.
