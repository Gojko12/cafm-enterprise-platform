# Novosti v aplikaciji CAFM

## 21-12-2026 · V157 · Spletni portal

- Portal zdaj lokalne kopije posameznih lokacij shranjuje v IndexedDB. Tako lahko hrani tudi podatke, ki presegajo približno 5 MiB prostora v `localStorage`.
- Ob prvem odprtju lokacije portal samodejno prenese obstoječo lokalno kopijo in preveri zapis. Veljavne nesinhronizirane spremembe ohranijo avtorja in številko revizije.
- Portal podatke in oznake čakajočih sprememb shrani skupaj. Če zapis ne uspe ali drug zavihek spremeni osnutek, portal prikaže opozorilo.
- Skrbniki lahko v **Administration → Sync Control → Local cache → Inspect cache** preverijo velikost lokalnih kopij, revizije, čakajoče osnutke in deset največjih podatkovnih polj na lokacijo.

Če se pojavi opozorilo o neuspelem lokalnem zapisu, pusti zavihek odprt do potrditve sinhronizacije. Pred nadgradnjo počakaj, da se spremembe iz stare različice sinhronizirajo, še posebej če je bila shramba polna.

Mobilna aplikacija ostaja na V52. Podatki na strežniku in način prijave ostajajo enaki.
