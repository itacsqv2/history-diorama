"""The region table of the clothing harvest (issue #280, design "Matching" rule 1).

A museum object names its place in free text: the Met's `Country`, `Culture` and `Region` columns, Cleveland's `culture`
list. `region_of` maps that text to one of DIORAMA's ten macro-regions (`pipeline.fetch.regions.REGIONS`) by whole-word
keyword match, and never guesses:

- the first field with a match decides, in the order the caller gives (country, then culture, then region);
- a field that matches two regions ("Iran|present-day Uzbekistan") is dropped, not resolved;
- a field with no match falls through to the next field, and no match at all returns None, so the object is dropped.

`KEYWORDS` is the reviewed table. Its country names agree with `regions.SUBREGION_TO_REGION` over Natural Earth admin-0
(a test checks every country there); the demonyms and culture names were reviewed by hand against the Met and Cleveland
values on 2026-12-21. The regions follow the pipeline's table, which follows the UN M49 geoscheme: Iran and Afghanistan are
in South Asia, Cyprus and the Caucasus in West Asia, Mongolia in East Asia. A keyword is a lower-case word or phrase and matches only on word boundaries. A culture that spans
regions (Roman, Ottoman, Mongol, Islamic, Byzantine, Hellenistic) has no keyword on purpose.
"""

import re

from pipeline.fetch.regions import REGIONS

KEYWORDS: dict[str, tuple[str, ...]] = {
    "europe": (
        "europe", "european", "western european", "northern european", "southern european", "eastern european",
        "albania", "albanian", "andorra", "austria", "austrian", "belarus", "belgium", "belgian", "flemish", "bosnia",
        "bulgaria", "bulgarian", "croatia", "croatian", "czech", "czech republic", "czechia", "czechoslovakian", "yugoslavian", "montenegrin", "maltese", "netherlandish", "southern netherlandish", "iberian", "slavonic", "bratislava", "bohemia", "bohemian",
        "denmark", "danish", "england", "english", "estonia", "finland", "finnish", "france", "french", "germany",
        "german", "greece", "greek", "hungary", "hungarian", "iceland", "icelandic", "ireland", "irish", "italy",
        "italian", "venice", "venetian", "florence", "florentine", "tuscan", "tuscany", "sicily", "sicilian", "naples",
        "neapolitan", "lombardy", "latvia", "liechtenstein", "lithuania", "luxembourg", "malta", "moldova", "monaco",
        "montenegro", "netherlands", "dutch", "holland", "north macedonia", "macedonia", "norway", "norwegian",
        "poland", "polish", "portugal", "portuguese", "romania", "romanian", "russia", "russian", "serbia", "serbian",
        "slovakia", "slovak", "slovenia", "slovenian", "spain", "spanish", "sweden", "swedish", "switzerland", "swiss",
        "ukraine", "ukrainian", "united kingdom", "british", "britain", "great britain", "scotland", "scottish",
        "wales", "welsh", "kosovo", "etruscan", "minoan", "mycenaean", "cycladic", "celtic", "gaul", "frankish",
        "carolingian", "merovingian", "anglo-saxon", "viking", "scandinavian", "norman", "bavarian", "saxon",
        "prussian", "silesian", "tyrolean", "alsace", "burgundy", "burgundian", "brittany", "normandy", "provence",
        "catalan", "catalonia", "castile", "castilian", "andalusian", "basque", "habsburg", "swabian", "rhenish",
        "genoa", "genoese", "milan", "milanese", "lucca", "bologna", "siena", "sienese", "padua", "paduan", "umbrian",
        "tyrol", "jutland", "dalmatia", "transylvania", "wallachia", "crete", "cretan", "sardinia", "corsica",
        "paris", "london", "lyon", "lyons", "vienna", "nuremberg", "augsburg", "antwerp", "bruges", "brussels",
        "amsterdam", "madrid", "lisbon", "rome", "athens", "berlin", "munich", "dresden", "prague", "warsaw",
    ),
    "west-asia-north-africa": (
        "egypt", "egyptian", "coptic", "byzantine egypt", "nubia", "nubian", "sudan", "libya", "libyan", "tunisia",
        "tunisian", "algeria", "algerian", "morocco", "moroccan", "western sahara", "turkey", "turkish", "anatolia",
        "anatolian", "syria", "syrian", "lebanon", "lebanese", "israel", "israeli", "palestine", "palestinian",
        "jordan", "jordanian", "cyprus", "cypriot", "northern cyprus", "middle east", "middle eastern", "iraq", "iraqi", "mesopotamia", "mesopotamian", "babylonian", "assyrian", "sumerian",
        "akkadian", "hittite", "phoenician",
        "saudi arabia", "arabia", "arabian", "yemen", "yemeni", "oman", "omani",
        "united arab emirates", "qatar", "bahrain", "kuwait", "armenia", "armenian", "azerbaijan", "georgia",
        "georgian", "caucasus", "caucasian", "levant", "levantine", "near east", "near eastern", "west asia",
        "western asia", "north africa", "north african", "maghreb", "fatimid", "mamluk", "ayyubid", "umayyad",
        "abbasid", "cairo", "damascus", "baghdad",
        "istanbul", "constantinople", "bursa", "iznik", "alexandria",
        "tunis", "fez", "jerusalem", "ottoman turkey",
    ),
    "sub-saharan-africa": (
        "africa", "african", "sub-saharan", "nigeria", "nigerian", "yoruba", "igbo", "benin", "benin kingdom", "ghana", "ghanaian",
        "asante", "ashanti", "akan", "ewe", "mali", "malian", "dogon", "bamana", "bambara", "senegal", "senegalese",
        "gambia", "guinea", "sierra leone", "liberia", "ivory coast", "cote d'ivoire", "baule", "burkina faso", "togo",
        "niger", "chad", "cameroon", "cameroonian", "bamileke", "gabon", "fang", "congo", "kongo", "luba", "kuba",
        "ethiopia", "ethiopian", "amhara", "kenya", "kenyan", "masai", "maasai", "tanzania", "tanzanian", "uganda",
        "rwanda", "burundi", "somalia", "eritrea", "djibouti", "angola", "zambia", "zimbabwe", "malawi", "mozambique",
        "madagascar", "malagasy", "namibia", "botswana", "south africa", "south african", "zulu", "xhosa", "ndebele",
        "swaziland", "eswatini", "lesotho", "central african republic", "equatorial guinea", "cape verde", "south sudan", "somaliland",
        "mauritania", "kuba", "ndebele", "tuareg", "swahili", "hausa", "fulani", "mende", "senufo", "lobi",
    ),
    "central-asia": (
        "central asia", "central asian", "kazakhstan", "kazakh", "uzbekistan", "uzbek", "turkmenistan", "turkmen",
        "tajikistan", "tajik", "kyrgyzstan", "kyrgyz", "bukhara", "bukharan", "samarkand",
        "khiva", "sogdian", "sogdiana", "khorezm", "turkestan", "kushan", "transoxiana",
        "tibet", "tibetan",
    ),
    "south-asia": (
        "india", "indian", "mughal", "pakistan", "pakistani", "bangladesh", "bengal", "bengali", "sri lanka", "ceylon",
        "nepal", "nepalese", "nepali", "bhutan", "maldives", "gujarat", "gujarati", "rajasthan", "rajasthani", "kashmir",
        "kashmiri", "punjab", "punjabi", "sindh", "sindhi", "deccan", "deccani", "gandhara", "gandharan", "indus valley",
        "south asia", "south asian", "iran", "iranian", "persia", "persian", "achaemenid", "sasanian", "parthian", "elamite", "safavid", "qajar", "zand", "isfahan", "tabriz", "kashan", "nishapur", "rayy", "afghanistan", "afghan", "tamil nadu", "tamil", "kerala", "orissa", "odisha", "assam", "varanasi", "benares",
        "delhi", "lahore", "lucknow", "mysore", "hyderabad", "himachal", "mathura", "chola", "vijayanagara",
    ),
    "east-asia": (
        "china", "chinese", "mongolia", "mongolian", "han dynasty", "tang dynasty", "song dynasty", "yuan dynasty", "ming dynasty",
        "qing dynasty", "zhou dynasty", "shang dynasty", "liao dynasty", "jin dynasty", "japan", "japanese", "edo period",
        "meiji", "heian", "kamakura", "muromachi", "momoyama", "korea", "korean", "joseon", "goryeo", "silla",
        "taiwan", "taiwanese", "hong kong", "macau", "manchu", "manchurian", "beijing", "peking", "nanjing", "suzhou",
        "hangzhou", "canton", "kyoto", "tokyo", "osaka", "east asia", "east asian", "ryukyu", "okinawa", "okinawan",
    ),
    "southeast-asia": (
        "indonesia", "indonesian", "java", "javanese", "sumatra", "sumatran", "bali", "balinese", "borneo", "sulawesi",
        "thailand", "thai", "siam", "siamese", "vietnam", "vietnamese", "cambodia", "cambodian", "khmer", "laos",
        "lao", "myanmar", "burma", "burmese", "malaysia", "malaysian", "malay", "singapore", "philippines",
        "philippine", "filipino", "brunei", "timor", "east timor", "southeast asia", "southeast asian", "south-east asia",
        "toraja", "batak", "dayak", "sumba", "flores", "lombok", "sumbawa", "tanimbar", "angkor", "champa",
    ),
    "northern-america": (
        "united states", "new mexico", "new jersey", "american", "america", "usa", "u.s.", "canada", "canadian", "alaska", "alaskan", "greenland",
        "inuit", "iroquois", "navajo", "hopi", "lakota", "sioux", "cheyenne", "apache", "cherokee", "chippewa",
        "ojibwe", "algonquian", "pueblo", "zuni", "tlingit", "haida", "kwakwaka'wakw", "kwakiutl",
        "north america", "north american", "new england", "new york", "pennsylvania", "virginia",
        "massachusetts", "philadelphia", "boston", "california", "texas", "shaker", "amish", "quebec", "newfoundland",
        "cree", "blackfoot", "comanche", "kiowa", "osage", "seminole", "mohawk", "oneida", "seneca",
    ),
    "latin-america-caribbean": (
        "mexico", "mexican", "aztec", "maya", "mayan", "olmec", "zapotec", "mixtec", "teotihuacan", "toltec",
        "huastec", "guatemala", "guatemalan", "belize", "honduras", "honduran", "el salvador", "nicaragua",
        "nicaraguan", "costa rica", "costa rican", "panama", "panamanian", "cuba", "cuban", "jamaica", "jamaican",
        "haiti", "haitian", "dominican republic", "puerto rico", "caribbean", "bahamas", "trinidad", "barbados",
        "colombia", "colombian", "venezuela", "venezuelan", "ecuador", "ecuadorian", "peru", "peruvian", "inca",
        "incan", "nasca", "nazca", "paracas", "moche", "mochica", "chimu", "chancay", "wari", "huari", "tiwanaku",
        "tiahuanaco", "chavin", "lambayeque", "sican", "chincha", "recuay", "vicus", "bolivia", "bolivian",
        "chile", "chilean", "mapuche", "argentina", "argentine", "uruguay", "paraguay", "brazil", "brazilian",
        "guyana", "suriname", "falkland islands", "french guiana", "latin america", "latin american", "south america", "south american",
        "central america", "central american", "andean", "amazon", "amazonian", "tairona", "muisca", "quimbaya",
        "calima", "tolima", "nariño", "narino", "diquis", "chiriqui", "coclé", "cocle", "veraguas", "guanacaste",
        "nicoya", "shipibo", "guarani", "kuna", "guna", "cuzco", "cusco", "lima", "oaxaca", "yucatan", "michoacan",
        "veracruz", "guerrero", "jalisco", "colima", "nayarit",
    ),
    "oceania": (
        "oceania", "oceanic", "australia", "australian", "aboriginal", "new zealand", "maori", "papua new guinea",
        "papuan", "new guinea", "melanesia", "melanesian", "micronesia", "micronesian", "polynesia", "polynesian",
        "fiji", "fijian", "samoa", "samoan", "tonga", "tongan", "tahiti", "tahitian", "hawaii", "hawaiian",
        "vanuatu", "new caledonia", "solomon islands", "marquesas", "marquesan", "cook islands", "kiribati", "palau",
        "marshall islands", "nauru", "tuvalu", "easter island", "rapa nui", "sepik", "asmat", "trobriand",
        "new ireland", "new britain", "massim", "marind", "abelam", "iatmul", "kanak", "kanaka",
    ),
}

# Phrases that name no region but hold a word that does: "indigenous american" is not the United States.
NEUTRAL = ("indigenous american", "native american", "american or european", "british or american", "american or british")
_ALL = [(w, r) for r, words in KEYWORDS.items() for w in words]
_REGION_OF_WORD = {**dict(_ALL), **{w: None for w in NEUTRAL}}
# One pattern over every keyword, longest first, so "papua new guinea" is Oceania and not "guinea", and "south africa"
# is one match. Whole words only, so "indiana" is not "india".
_PATTERN = re.compile(r"(?<![a-z0-9])(?:" + "|".join(re.escape(w) for w in sorted(_REGION_OF_WORD, key=lambda w: (-len(w), w))) + r")(?![a-z0-9])")


def check_table() -> list[str]:
    """Problems in `KEYWORDS`: an unknown region, or a keyword listed under two regions. Empty when the table is sound."""
    problems = [f"unknown region {r}" for r in KEYWORDS if r not in REGIONS]
    seen: dict[str, str] = {}
    for word, region in _ALL:
        if word != word.lower():
            problems.append(f"{word!r} is not lower case")
        if seen.get(word, region) != region:
            problems.append(f"{word!r} is listed under {seen[word]} and {region}")
        seen[word] = region
    return problems


def regions_in(text: str) -> set[str]:
    """The regions whose keywords occur in `text`; the longest keyword at each place wins."""
    return {r for m in _PATTERN.finditer(re.sub(r"\s+", " ", text.casefold())) if (r := _REGION_OF_WORD[m.group(0)])}


def region_of(*fields: str) -> str | None:
    """The one region of an object, from its place fields in priority order; None when there is none or when the
    deciding field names two regions. Never a guess."""
    for text in fields:
        if not text or not text.strip():
            continue
        found = regions_in(text)
        if len(found) == 1:
            return next(iter(found))
        if len(found) > 1:
            return None
    return None
