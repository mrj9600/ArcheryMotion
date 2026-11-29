# Total Archer – plan for sammenlægning af ArcheryMotion og ArrowPlot

Skrevet 28. november 2026. Navnet er besluttet: **Total Archer** (med mellemrum). I kode, repo og URL skrives det `TotalArcher` / `total-archer`.

## 1. Udgangspunkt

| | ArcheryMotion | ArrowPlot |
|---|---|---|
| Formål | Formanalyse med sensorer | Score og pileplacering |
| Teknik | Angular 21, TS 5.9, Dexie, three.js | Angular 22, TS 6.0, Dexie, sql.js, jszip |
| Sprog i appen | Dansk | Engelsk |
| Data (IndexedDB) | `archery-motion`, string-id'er (UUID) | `arrowplot`, tal-id'er (auto) |
| Skytter | Flere skytteprofiler | Ingen (én bruger) |
| Udstyr | `EquipmentSetup` pr. skytte (fritekst for pile) | `Bow` med indstillinger, sigtemærker og billede, `Arrow`-sæt med diameter og numre |
| Platform | Kun Android/Chrome (Web Bluetooth) | Android og iOS |
| URL | mrj9600.github.io/ArcheryMotion/ | mrj9600.github.io/ArrowPlot/ |
| Aktivitet | 74 commits, seneste i dag | 44 commits, seneste 21.10.2026 |

Det, der gør sammenlægningen let:

- **Samme teknik.** Begge er Angular-PWA'er med Dexie og standalone-komponenter.
- **Samme origin.** Begge ligger på `mrj9600.github.io`, så en ny app på `mrj9600.github.io/TotalArcher/` kan læse begge gamle databaser direkte. Brugeren slipper for at eksportere og importere på den samme telefon. (Skal testes på telefonen, også for installerede PWA'er.)
- **Koblingen er allerede tænkt ind.** `ShotRecord.impact` (`ShotImpact`) i ArcheryMotion har felter i ArrowPlots format (`face`, `ring`), og ArrowPlots `CourseLog` har afstand og vinkel pr. mål.

## 2. Hvad den samlede app giver

Det er den egentlige grund til at lægge dem sammen. Hvert skud får både **hvordan det blev skudt** (sensorer) og **hvor pilen ramte** (plot):

- Du plotter pilene på skiven, mens optagelsen kører. Hver pil kobles til skuddet i sensordata.
- Analysen kan så vise, hvad du gør, når pilen går til højre, lavt osv. (fx "buen faldt til venstre i slippet på 7 af 9 pile til venstre").
- Felt og 3D: ét mål = én endeserie i ArrowPlot. Vinklen op/ned måles af MantisX og udfylder `CourseLog.angle` automatisk, og afstanden indtastes kun ét sted.
- Ét sæt udstyr: sigtemærker, pile og buens opsætning bruges både i scoren og i formanalysen.

## 3. Faser

### Fase 0 – Beslutninger (før kode)

Se afsnit 4. Det vigtigste er sproget og hvilken apps brugerflade, der bliver basis.

### Fase 1 – Nyt repo med begge historikker

1. Opret `github.com/mrj9600/TotalArcher`.
2. Tag ArcheryMotions historik som basis (den mest aktive).
3. Flet ArrowPlots historik ind med `git merge --allow-unrelated-histories`, efter at dens filer er flyttet til deres nye plads i en gren. Så virker `git log` og `git blame` stadig for begge apps.
4. De gamle repoer bliver stående uændret indtil fase 6.

### Fase 2 – Fælles fundament

- Opgradér til nyeste Angular 22 (22.3.0 pr. 29.11.2026; ArrowPlot har 22.2.3 og ArcheryMotion 21.2.26) og TypeScript 6.
- Én navigation. Forslag til faner: **Optag**, **Skydninger** (sessioner med score og/eller sensordata), **Analyse**, **Udstyr**, **Mere** (import, backup, timer, BLE-værktøj).
- Én designbase: ArrowPlots tema, farver, app-bar og ikoner (`ui/`, lys/mørk tema).
- Oversættelse sættes op her, før skærmbillederne flyttes, så alle tekster går gennem den fra start.
- Ny manifest: navn "Total Archer", nyt logo og ikoner (`npm run icons`).
- Bluetooth-delen skjules pænt på iPhone, så score, plot og analyse af optagelser stadig virker der (se afsnit 4, punkt 4).

### Fase 3 – Fælles datamodel (den svære del)

Én Dexie-database, `total-archer`:

- **Skytte** ejer alt. ArrowPlots data hører til den skytteprofil, du vælger ved flytningen.
- **Id'er:** UUID-strenge overalt. ArrowPlots tal-id'er oversættes ved flytningen. Det gør også senere synkronisering mellem enheder lettere.
- **Bue:** Én type, der samler `Bow` (indstillinger efter buetype, sigtemærker, billede) og `EquipmentSetup` (håndsektion, ben, trækvægt, træklængde, vægte, tiller). Buetyperne lægges sammen: recurve, barebow, compound, langbue, traditionel, horsebow, yumi.
- **Pile:** ArrowPlots `Arrow`-sæt erstatter fritekstfeltet `arrows`. `ShotRecord.arrow` peger på pilens nummer i sættet.
- **Session:** Én session kan have runder/ender med score, en sensoroptagelse eller begge dele. `source` bevarer, hvor data kom fra.
- **Kobling af skud:** Et skud i plottet (`End.shots[i]`) får et link til `ShotRecord` og omvendt. Koblingen sker automatisk ud fra rækkefølge og tid (`End.saveTime` mod `releaseTime`), og du kan rette den, hvis en pil blev skudt uden at blive opfanget.
- **Format:** `.amrec` og ArrowPlots backup-zip skal kunne læses som før. En ny fælles backup indeholder begge dele.

### Fase 4 – Flytning af data

- Første gang Total Archer starter, ser den efter `archery-motion` og `arrowplot` i IndexedDB og tilbyder at kopiere dem over. **De gamle databaser røres ikke.**
- På andre enheder (eller hvis det ikke virker) importerer man som nu: ArrowPlot-backup og `.amrec`-filer.
- Det testes på din S20 FE med en kopi af rigtige data, før de gamle apps får beskeden i fase 6.

### Fase 5 – Den nye kobling

- Under optagelse: et skærmbillede til at plotte enden (skiven fra ArrowPlot) efter hver serie eller hvert mål, med pilene koblet til skuddene.
- Felt/3D: vinkel fra MantisX og afstand udfyldes i `CourseLog`.
- Analyse: sensordata grupperet efter hvor pilen ramte (venstre/højre, højt/lavt, i/uden for gruppen).
- Skudsporet (trace view, `src/app/mantis/shot-trace.ts`) får den rigtige skive bag sporet fra ArrowPlots skiver, som i MantisX-appen (se [mantis-skudmodel.md](mantis-skudmodel.md), afsnit 8):
  - Skivens størrelse i grader er atan(størrelse / afstand). Afstanden tages fra skuddet eller målet (`distance`, `CourseLog`).
  - Et valgt sigtepunkt flytter skiven, så sigtepunktet ligger på slippunktet. Forskydningen regnes også om med atan(forskydning / afstand).
  - Gradnettet om slippunktet bliver ved med at være der. Indtil da viser skudsporet kun gradnettet.

### Fase 6 – De gamle apps

- Et banner i ArcheryMotion og ArrowPlot: "Appen hedder nu Total Archer" med et link.
- De bliver liggende online nogle måneder, så ingen data går tabt, og arkiveres derefter på GitHub.

## 4. Åbne beslutninger

1. **Sprog – besluttet 29.11.2026:** engelsk er grundsprog, og dansk oversættelse er med fra start.
   - Alle tekster i koden skrives på engelsk. Dansk ligger i en oversættelsesfil, der holdes komplet fra første udgivelse: en tekst må ikke komme med uden dansk.
   - ArcheryMotions danske tekster (fokusområder, øvelser, træningsråd) oversættes til engelsk, og det danske beholdes som oversættelse. De er tjekket for fagsprog og beskriver bevægelser og stillinger, ikke spænding i musklerne, så de må ikke skrives om.
   - Sproget følger telefonen og kan vælges under Mere.
   - **Teknik – besluttet 29.11.2026: Transloco** (`@jsverse/transloco`, version 8.4.0 i dag, kræver Angular 16 eller nyere). Den oversætter, mens appen kører, så der er ét build og én installation, og skift af sprog sker uden genindlæsning. Angulars indbyggede i18n blev fravalgt, fordi den laver ét build pr. sprog på hver sin sti (`/en/`, `/da/`).
   - Oversættelserne ligger som JSON (`assets/i18n/en.json`, `da.json`) og bliver gemt af service workeren, så de virker offline. En test fejler, hvis en nøgle findes på engelsk, men mangler på dansk.
   - Fagord: i dansk bruges de rigtige bueskydningsord (ben, håndsektion, træklængde, op/ned set bagfra), i engelsk de tilsvarende (limbs, riser, draw length).
2. **Designbase – besluttet 29.11.2026:** ArrowPlots brugerflade er basis: tema (lys/mørk), farver, app-bar, ikoner og komponenterne i `ui/`. ArcheryMotions skærmbilleder (Optag, Analyse, Skytter, BLE) bygges om til den stil, når de flyttes. Det, der er særligt for felten, bevares: store tal og knapper, læselighed i sol og lommetilstand.
3. **Licens – besluttet 29.11.2026:** MIT, som ArrowPlot. ArrowPlots `LICENSE` flyttes med til det nye repo og dækker nu også ArcheryMotion-koden. Afhængighederne (Angular, Dexie, three.js, sql.js, jszip, Material Symbols) har licenser, der passer til MIT. Det tjekkes, når de er flyttet.
4. **iPhone – besluttet 29.11.2026:** Total Archer skal virke på iPhone og iPad, som ArrowPlot gør nu.
   - Score, plot, statistik, udstyr, timer, import og backup virker på alle platforme.
   - Optagelse med sensorer kræver Web Bluetooth (Android/Chrome eller PC). På iPhone vises de dele ikke, eller de vises med en kort forklaring, så appen ikke har knapper, der ikke virker.
   - Analyse af en `.amrec`-optagelse kræver ikke Bluetooth og bør også virke på iPhone, så en træner kan se optagelserne.
   - Det testes i Safari på iOS, før en udgave udgives.

## 5. Ikke med i første omgang

- Video (ArcherFormReplay).
- Synkronisering mellem enheder.
- Flere sprog end engelsk og dansk.

## 6. Risici

- **Datamodellen** er det største stykke arbejde, og fejl her er dyre. Derfor flyttes data kun ved at kopiere, og de gamle databaser bevares.
- **Lagring på tværs af stier.** At den nye app kan læse de gamle databaser bygger på, at IndexedDB deles pr. origin og ikke pr. sti. Det er sådan browsere virker, men det skal testes med en installeret PWA på Android.
- **Navnet** ligner "Total Archery Challenge" (amerikansk 3D-serie). Varemærker og domæner er ikke tjekket.
