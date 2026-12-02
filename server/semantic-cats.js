// Gewone woorden per soort zaak, als extra bron voor het AI-zoeken (public/js/semantic.js).
// Het model vergelijkt een vraag met de naam van de soort én met deze woorden, en kiest de beste.
// Het model herkent zelf ook woorden die hier niet staan (synoniemen, Engels, typfouten): deze lijst
// helpt alleen bij dingen die je niet aan de naam van de soort kunt zien ("kiespijn" -> tandarts).
// Soorten die niet in deze lijst staan, doen gewoon mee met alleen hun naam.
export const CAT_PHRASES = {
  Kledingwinkel: ['kleding kopen', 'kleren', 'een broek kopen', 'jurk', 'jas kopen', 'shirt', 'mode', 'spijkerbroek'],
  Restaurant: ['uit eten', 'dineren', 'lunchen', 'avondeten', 'eten met de kinderen', 'iets eten'],
  Snackbar: ['patat halen', 'friet', 'frietje', 'frikandel', 'kroket', 'snackbar', 'fastfood', 'hamburger'],
  Kapper: ['haar knippen', 'kapsalon', 'barbier', 'haar laten doen'],
  Café: ['koffie drinken', 'kopje koffie', 'terras', 'lunchroom', 'thee drinken', 'koffietentje'],
  Kroeg: ['biertje drinken', 'borrel', 'kroeg', 'uitgaan'],
  Bar: ['cocktail', 'borrelen', 'uitgaan'],
  Supermarkt: ['boodschappen doen', 'boodschappen', 'eten kopen', 'supermarkt'],
  Buurtsuper: ['snel een boodschap', 'avondwinkel', 'kleine supermarkt'],
  Bakker: ['brood halen', 'brood kopen', 'broodjes', 'bakkerij'],
  Banketbakker: ['taart kopen', 'gebak', 'bossche bol'],
  Slager: ['vlees kopen', 'slagerij', 'gehakt'],
  Groenteboer: ['groente en fruit', 'groenteman'],
  Viswinkel: ['vis kopen', 'haring', 'visboer'],
  Kaaswinkel: ['kaas kopen'],
  Slijterij: ['drank kopen', 'wijn kopen', 'sterke drank'],
  Wijnhandel: ['wijn kopen', 'fles wijn'],
  Drogist: ['verzorgingsproducten', 'shampoo', 'tandpasta', 'drogisterij'],
  Apotheek: ['medicijnen ophalen', 'medicijnen', 'recept ophalen', 'pharmacy', 'pijnstillers'],
  Huisarts: ['naar de dokter', 'dokter', 'arts', 'huisartsenpraktijk', 'ik ben ziek'],
  Tandarts: ['kiespijn', 'gebit', 'tanden laten controleren', 'mondhygiënist', 'tandartspraktijk'],
  Fysiotherapeut: ['fysio', 'rugpijn', 'blessure laten behandelen'],
  Ziekenhuis: ['ziekenhuis', 'spoedeisende hulp', 'polikliniek', 'afspraak bij de specialist', 'eerste hulp'],
  Kliniek: ['kliniek', 'behandeling'],
  Dierenarts: ['dierenarts', 'mijn hond is ziek', 'met de kat naar de dokter'],
  Opticien: ['nieuwe bril', 'bril', 'lenzen', 'ogen laten meten'],
  Hoortoestellen: ['gehoorapparaat', 'slecht horen'],
  Bioscoop: ['film kijken', 'naar de film', 'bioscoop', 'cinema'],
  Theater: ['voorstelling', 'toneel', 'cabaret', 'musical', 'concert'],
  Museum: ['museum', 'tentoonstelling', 'kunst bekijken', 'expositie'],
  Bibliotheek: ['boeken lenen', 'boek lenen', 'bieb', 'bibliotheek'],
  Boekwinkel: ['boek kopen', 'boekhandel'],
  Sportschool: ['fitness', 'gym', 'sporten', 'trainen'],
  Sportcentrum: ['sporthal', 'zwembad', 'zwemmen', 'sportpark', 'sporten'],
  Bank: ['bank', 'pinnen', 'geld opnemen', 'geldautomaat'],
  Gemeentehuis: ['gemeente', 'paspoort aanvragen', 'rijbewijs verlengen', 'id-kaart', 'stadskantoor'],
  Postkantoor: ['pakketje versturen', 'pakket ophalen', 'post', 'brief versturen'],
  Hotel: ['overnachten', 'hotel', 'slapen', 'een nacht blijven'],
  'B&B': ['bed and breakfast', 'overnachten'],
  Cadeauwinkel: ['cadeau kopen', 'cadeautje', 'souvenir'],
  Bloemist: ['bloemen kopen', 'boeket', 'bos bloemen'],
  Fietsenwinkel: ['fiets kopen', 'fietsenmaker', 'fiets repareren', 'mijn fiets is kapot'],
  Wasstraat: ['auto wassen', 'carwash'],
  Tankstation: ['tanken', 'benzine', 'diesel'],
  Autogarage: ['auto repareren', 'apk', 'garage voor onderhoud'],
  IJssalon: ['ijsje', 'ijs eten'],
  Speelgoedwinkel: ['speelgoed', 'cadeau voor een kind'],
  Juwelier: ['sieraden', 'ring kopen', 'horloge'],
  Schoenenwinkel: ['schoenen kopen', 'sneakers'],
  Elektronicawinkel: ['elektronica', 'laptop kopen', 'televisie'],
  Telefoonwinkel: ['telefoon kopen', 'mobiel', 'smartphone', 'telefoon repareren'],
  Computerwinkel: ['computer kopen', 'laptop repareren'],
  Warenhuis: ['warenhuis', 'hema', 'huishoudspullen'],
  Bouwmarkt: ['klussen', 'gereedschap', 'verf kopen', 'bouwmarkt'],
  Tuincentrum: ['planten kopen', 'tuin'],
  Meubelzaak: ['meubels', 'bank kopen', 'tafel kopen'],
  Beddenwinkel: ['matras', 'bed kopen'],
  Woonwinkel: ['woonaccessoires', 'interieur'],
  Huishoudwinkel: ['pannen', 'keukenspullen'],
  Kinderopvang: ['kinderopvang', 'creche', 'kind ophalen'],
  School: ['kind naar school brengen', 'school'],
  'Hogeschool/mbo': ['hogeschool', 'mbo', 'studie', 'avans', 'koning willem i college'],
  Universiteit: ['universiteit', 'college'],
  Kerk: ['kerk', 'mis', 'dienst'],
  'Kerk/gebedshuis': ['kerk', 'moskee', 'gebedshuis'],
  Park: ['wandelen', 'park', 'picknicken', 'hond uitlaten'],
  Natuurgebied: ['natuur', 'wandelen in de natuur'],
  Dierentuin: ['dieren kijken', 'kinderboerderij'],
  Speelhal: ['gokkasten', 'arcade'],
  Casino: ['casino', 'gokken'],
  Bowlingbaan: ['bowlen'],
  Indoorspeeltuin: ['speeltuin', 'kinderen laten spelen'],
  Schoonheidssalon: ['nagels laten doen', 'schoonheidsbehandeling', 'beautysalon'],
  Massagesalon: ['massage'],
  Tattooshop: ['tattoo', 'piercing'],
  Stomerij: ['kleding laten reinigen', 'stomerij'],
  Wasserette: ['was doen', 'wasserette'],
  Reisbureau: ['vakantie boeken', 'reis boeken'],
  Makelaar: ['huis kopen', 'woning bezichtigen'],
  Advocaat: ['advocaat', 'juridisch advies'],
  Notaris: ['notaris', 'testament'],
  Politie: ['aangifte doen', 'politiebureau'],
  Rechtbank: ['rechtszaak', 'rechtbank'],
  Overheid: ['overheidsloket', 'belastingdienst', 'ind'],
  Kantoor: ['kantoor', 'werk', 'afspraak op kantoor'],
  Evenementenlocatie: ['evenement', 'feest', 'congres'],
  Beurshal: ['beurs', 'evenementenhal'],
  Congrescentrum: ['congres', 'vergadering'],
  Stadion: ['voetbalwedstrijd', 'stadion', 'fc den bosch'],
  Dansschool: ['dansles'],
  Rijschool: ['rijles'],
  Muziekwinkel: ['cd kopen', 'platen'],
  Muziekinstrumenten: ['gitaar kopen', 'muziekinstrument'],
  Dierenwinkel: ['dierenvoer', 'voer voor de hond'],
  Parfumerie: ['parfum kopen', 'make-up'],
  Cosmeticawinkel: ['make-up kopen', 'cosmetica'],
  Tweedehandswinkel: ['tweedehands', 'vintage'],
  Kringloopwinkel: ['kringloop', 'tweedehands spullen'],
  Fotozaak: ['foto\'s laten afdrukken', 'pasfoto'],
  Copyshop: ['printen', 'kopiëren'],
  Uitzendbureau: ['werk zoeken', 'uitzendbureau'],
  Coworking: ['flexplek', 'werkplek huren'],
  Uitvaartverzorger: ['uitvaart', 'begrafenis'],
  Golfbaan: ['golfen'],
  Jachthaven: ['boot', 'jachthaven'],
  Bootverhuur: ['boot huren', 'rondvaart'],
  Autoverhuur: ['auto huren'],
  Camping: ['kamperen', 'camping'],
  Sauna: ['sauna', 'wellness'],
  Winkelcentrum: ['winkelcentrum', 'shoppen'],
  Bezienswaardigheid: ['bezienswaardigheid', 'iets bekijken in de stad'],
  Toerisme: ['vvv', 'toeristische informatie'],
};

// Details uit OpenStreetMap in gewone woorden. Gebruikt in de AI-index (een zaak met cuisine=sushi
// krijgt "sushi" in zijn tekst) en als trainingsvoorbeelden (scripts/train-intent.js).
export const CUISINE_NL = {
  pizza: ['pizza'], friture: ['friet', 'patat'], asian: ['aziatisch eten'], cafetaria: ['cafetaria'], coffee_shop: ['koffie'], sandwich: ['broodjes'], burger: ['hamburgers'], italian: ['italiaans eten', 'pasta'], kebab: ['kebab', 'döner'], sushi: ['sushi'], snackbar: ['snacks'], french: ['frans eten'], greek: ['grieks eten', 'gyros'], chicken: ['kip', 'chicken wings'], regional: ['brabants eten'], fish: ['vis', 'kibbeling'], mediterranean: ['mediterraan eten'], japanese: ['japans eten'], turkish: ['turks eten'], lunch: ['lunch'], thai: ['thais eten'], ice_cream: ['ijs'], chinese: ['chinees eten'], wok: ['wok'], spanish: ['spaans eten', 'tapas'], bubble_tea: ['bubble tea'], surinamese: ['surinaams eten', 'roti'], indonesian: ['indonesisch eten', 'rijsttafel'], steak: ['steak'], vlaai: ['vlaai'], arab: ['arabisch eten', 'falafel'], seafood: ['zeevruchten', 'mosselen'], breakfast: ['ontbijt'], indian: ['indiaas eten', 'curry'], afghan: ['afghaans eten'], grill: ['grill', 'spareribs'], mexican: ['mexicaans eten', 'taco’s'], tosti: ['tosti'], shawarma: ['shoarma'], shoarma: ['shoarma'], ramen: ['ramen'], pasta: ['pasta'], tapas: ['tapas'], argentinian: ['argentijns eten'], barbecue: ['barbecue'], cantonese: ['kantonees eten'], loaded_fries: ['loaded fries'], egyptian: ['egyptisch eten'], flemish: ['vlaams eten'], diner: ['diner'], bread: ['brood'],
};
export const SPORT_NL = {
  soccer: ['voetbal'], football: ['voetbal'], tennis: ['tennis'], padel: ['padel'], fitness: ['fitness'], swimming: ['zwemmen'], field_hockey: ['hockey'], archery: ['handboogschieten'], skateboard: ['skaten'], gymnastics: ['turnen'], running: ['hardlopen'], boxing: ['boksen'], yoga: ['yoga'], basketball: ['basketbal'], billiards: ['biljarten'], golf: ['golf'], rowing: ['roeien'], climbing: ['klimmen', 'boulderen'], pilates: ['pilates'], spinning: ['spinning'], zumba: ['zumba'], kickboxing: ['kickboksen'], cycling: ['wielrennen'], baseball: ['honkbal'], ice_skating: ['schaatsen'], equestrian: ['paardrijden'], handball: ['handbal'], athletics: ['atletiek'], rugby: ['rugby'], bmx: ['bmx'], motocross: ['motorcross'], squash: ['squash'], badminton: ['badminton'], volleyball: ['volleybal'],
};
export const RELIGION_NL = { christian: ['kerk'], muslim: ['moskee'], jewish: ['synagoge'], buddhist: ['tempel'], hindu: ['tempel'] };

const wordsOf = (value, table) =>
  String(value || '')
    .split(';')
    .map((v) => v.trim())
    .flatMap((v) => table[v] ?? []);

// De tekst waarmee een zaak in de AI-index staat: naam, soort en (als bekend) keuken, sport of geloof.
export function placeText(p) {
  const extra = [...new Set([...wordsOf(p.cuisine, CUISINE_NL), ...wordsOf(p.sport, SPORT_NL), ...wordsOf(p.religion, RELIGION_NL)])];
  return [`${p.name}, ${p.cat}`, ...extra].join(', ');
}
export { wordsOf };
