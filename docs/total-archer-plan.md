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

- Opgradér ArcheryMotion-delen til Angular 22 og TypeScript 6.
- Én navigation. Forslag til faner: **Optag**, **Skydninger** (sessioner med score og/eller sensordata), **Analyse**, **Udstyr**, **Mere** (import, backup, timer, BLE-værktøj).
- Én designbase: tema, farver, app-bar og ikoner. ArrowPlot har den mest færdige brugerflade (`ui/`, lys/mørk tema), så den er nok den bedste basis. Det skal vurderes på telefonen.
- Ny manifest: navn "Total Archer", nyt logo og ikoner (`npm run icons`).
- Bluetooth-delen skjules pænt på iPhone, så score og plot stadig virker der.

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

### Fase 6 – De gamle apps

- Et banner i ArcheryMotion og ArrowPlot: "Appen hedder nu Total Archer" med et link.
- De bliver liggende online nogle måneder, så ingen data går tabt, og arkiveres derefter på GitHub.

## 4. Åbne beslutninger

1. **Sprog.** Min anbefaling: dansk nu, da træningsteksterne er skrevet og tjekket på dansk. Engelsk kan komme senere med Angular i18n. Det betyder, at ArrowPlots tekster skal oversættes.
2. **Designbase.** ArrowPlots brugerflade som udgangspunkt (anbefalet) eller ArcheryMotions.
3. **ArrowPlot som open source.** ArrowPlot har MIT-licens, ArcheryMotion har ingen. Hvad skal Total Archer have?
4. **iPhone.** Skal Total Archer fortsat virke på iPhone (kun score og plot), som ArrowPlot gør nu? Anbefalet: ja.

## 5. Ikke med i første omgang

- Video (ArcherFormReplay).
- Synkronisering mellem enheder.
- Engelsk udgave.

## 6. Risici

- **Datamodellen** er det største stykke arbejde, og fejl her er dyre. Derfor flyttes data kun ved at kopiere, og de gamle databaser bevares.
- **Lagring på tværs af stier.** At den nye app kan læse de gamle databaser bygger på, at IndexedDB deles pr. origin og ikke pr. sti. Det er sådan browsere virker, men det skal testes med en installeret PWA på Android.
- **Navnet** ligner "Total Archery Challenge" (amerikansk 3D-serie). Varemærker og domæner er ikke tjekket.
