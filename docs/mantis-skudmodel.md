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

Tilsammen viser et Mantis-spor ca. 0,87 · 0,85 ≈ 0,74 af den rigtige drejning. For at ramme Mantis' visning og tærskler præcist regner kernen i Mantis' enheder (`MANTIS_GYRO_FACTOR`, `MANTIS_DT`).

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
- **Cant:** to streger ved slippet, drejet med cant + nulpunkt.
- **Sammenligning:** et tidligere skud kan vises svagt bag det nye.
- **Uafklaret:** hvordan grader regnes om til skivens mål, og hvordan sigtepunktet forskydes. Det læses i trin 3.

## Afprøvet på optagelserne (29. november 2026)

Kernen ligger i `src/app/mantis/mantis-core.ts` og køres på .amrec-filer med `node tools/mantis-check.mjs <fil eller mappe>`. Den blev kørt på alle MantisX-optagelser fra 23.–29. november (ArcheryMotion fandt 178 skud; tre kopier af samme optagelse fra 24. november er talt én gang):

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

- Modellen kører i optageren (`recorder.service.ts`) på den MantisX, der er hovedsensor på buen, ved siden af ArcheryMotions egen slip-detektion. Den får de samme samples (`fromArcheryMotion`, gyroen skaleret med `2000 / gyroFullScale`) og kører også under pauser, ligesom Mantis-appen ikke holder pause.
- Kalibreringen starter forfra ved hver optagelse. Buen skal ligge stille i ca. 2 s, før sporene er rigtige; `calibrated` på sporet siger, om det nåede at ske.
- Hvert skud, modellen finder, gemmes 1 s efter slippet som et skudspor (`ShotTrace`) i tabellen `traces`: nedsamplet og analyseret som i afsnit 5–6. Det sidste skud gemmes, når optagelsen stoppes, også hvis der ikke er gået 1 s.
- Et spor kobles til ArcheryMotions skud, hvis slippene ligger under 400 ms fra hinanden. På optagelserne lå Mantis' slip fra 38 ms før til 7 ms efter ArcheryMotions.
- Rå målinger gemmes som før, men det kan slås fra på optagesiden ("Gem rå målinger til analysebænken", husket på enheden). Slået fra gemmes kun skud og skudspor, som i Mantis-appen, og `session.rawSaved` er false.
- Skudsporene kommer med i eksport og import (`traces` i headeren, se [optagelsesformat.md](optagelsesformat.md)).
