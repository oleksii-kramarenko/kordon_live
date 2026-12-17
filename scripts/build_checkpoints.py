"""Build src/data/checkpoints.json: registry fields + ENRICHMENT below.

Usage:
    python3 scripts/build_checkpoints.py                 # re-apply ENRICHMENT to the current JSON
    python3 scripts/build_checkpoints.py path/to/ukr_border_crossings.xlsx   # rebuild from a registry

The source xlsx is not kept in the repository (removed in Stage 2; src/data/checkpoints.json is the
current registry). Without an argument the registry fields (names, coordinates, registry date) are
taken from the existing checkpoints.json, and vehicle categories, working hours, description,
notes and FAQ are regenerated from ENRICHMENT. Use this after editing ENRICHMENT.

With an xlsx argument only Ukrainian road (Type == "Road") checkpoints with Status == "Operational"
on the borders with PL, SK, HU, RO and MD are kept.

Requires openpyxl (pip install openpyxl) only when reading an xlsx.
"""

from __future__ import annotations

import json
import sys
import unicodedata
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "src" / "data" / "checkpoints.json"

COUNTRIES = {
    "Poland": ("PL", "ua-pl", "Польща", "Польщею"),
    "Slovakia": ("SK", "ua-sk", "Словаччина", "Словаччиною"),
    "Hungary": ("HU", "ua-hu", "Угорщина", "Угорщиною"),
    "Romania": ("RO", "ua-ro", "Румунія", "Румунією"),
    "Moldova": ("MD", "ua-md", "Молдова", "Молдовою"),
}

H24 = "24/7"
DAY = "08:00–20:00"

# vehicles: (car, truck_under_7_5t, truck_over_7_5t, bus, pedestrian)
# order: position inside the corridor (north → south / west → east), used for ids.
ENRICHMENT: dict[str, dict] = {
    # ---------------- Poland ----------------
    "Yahodyn - Dorohusk": dict(
        order=1, slug="yahodyn-dorohusk", v=(1, 1, 1, 1, 0), hours=H24,
        desc="Найпівнічніший автомобільний перехід на кордоні з Польщею у Волинській області, на трасі М-07 Київ — Ковель — Ягодин. "
             "Один із головних вантажних коридорів до Любліна та Варшави, тому черги фур тут формуються навіть у будні. "
             "Для вантажівок і автобусів діє електронна черга єЧерга.",
    ),
    "Ustyluh - Zosin": dict(
        order=2, slug="ustyluh-zosin", v=(1, 1, 0, 1, 0), hours=H24,
        desc="Перехід поблизу Володимира на Волині, на річці Західний Буг, з виходом на польський Грубешув. "
             "Орієнтований на легкові авто й автобуси, тому часто стає альтернативою завантаженому Ягодину. "
             "Важкі вантажівки понад 7,5 т тут не оформлюються.",
    ),
    "Uhryniv - Dołhobyczów": dict(
        order=3, slug="uhryniv-dolhobyczow", v=(1, 1, 0, 1, 0), hours=H24,
        desc="Пункт пропуску на півночі Львівщини, неподалік Шептицького (колишній Червоноград) та Сокаля. "
             "Зручний для мешканців Волині та півночі Львівщини, які прямують на Замостя і Люблін. "
             "Працює для легкових авто, автобусів і легких вантажівок; трафік зазвичай помірний.",
    ),
    "Rava-Ruska - Hrebenne": dict(
        order=4, slug="rava-ruska-hrebenne", v=(1, 1, 1, 1, 0), hours=H24,
        desc="Великий цілодобовий перехід на трасі М-09 Львів — Рава-Руська з виходом на польську швидкісну дорогу S17 до Любліна та Варшави. "
             "Пропускає всі категорії транспорту і є одним із ключових вантажних вузлів кордону з Польщею. "
             "У пікові дні черги легкових авто можуть сягати кількох годин.",
    ),
    "Hrushiv - Budomierz": dict(
        order=5, slug="hrushiv-budomierz", v=(1, 1, 0, 1, 0), hours=H24,
        desc="Один із наймолодших переходів на польському кордоні у Яворівському районі Львівщини, між Рава-Руською та Краківцем. "
             "Розрахований насамперед на легкові авто й автобуси, тому часто має меншу чергу за сусідні великі КПП. "
             "Підʼїзна дорога другорядна, тож варто враховувати її стан у негоду.",
    ),
    "Krakivets - Korczowa": dict(
        order=6, slug="krakivets-korczowa", v=(1, 1, 1, 1, 0), hours=H24,
        desc="Найпопулярніший перехід на кордоні з Польщею: траса М-10 зі Львова виходить прямо на польську автостраду A4 (E40) у напрямку Ряшева і Кракова. "
             "Пропускає легкові авто, автобуси та вантажівки усіх категорій цілодобово. "
             "Через великий потік у вихідні та свята тут часто найдовші черги на польському напрямку.",
    ),
    "Shehyni - Medyka": dict(
        order=7, slug="shehyni-medyka", v=(1, 1, 1, 1, 1), hours=H24,
        desc="Перехід на трасі М-11 Львів — Шегині з виходом на Перемишль, єдиний на польському кордоні з цілодобовим пішохідним рухом. "
             "Обслуговує легкові авто, автобуси та вантажівки, тому трафік тут стабільно високий. "
             "Пішохідна зона дозволяє перетнути кордон без авто і пересісти на транспорт у Медиці.",
    ),
    "Nyzhankovychi - Malhowice": dict(
        order=8, slug="nyzhankovychi-malhowice", v=(1, 0, 0, 0, 0), hours=H24,
        desc="Новий перехід у Самбірському районі Львівщини неподалік Перемишля, відкритий для розвантаження Шегинів. "
             "Призначений лише для легкових автомобілів, тому черги тут зазвичай коротші, ніж на сусідніх КПП. "
             "Зручний для мешканців Самбора, Старого Самбора та Мостиськ.",
    ),
    "Smilnytsia - Krościenko": dict(
        order=9, slug="smilnytsia-kroscienko", v=(1, 1, 0, 1, 0), hours=H24,
        desc="Найпівденніший перехід на кордоні з Польщею, у передгірʼї Карпат біля Старого Самбора, з виходом на Устрики-Долішні та Бещади. "
             "Пропускає легкові авто, автобуси й легкі вантажівки. "
             "Популярний серед туристів, які їдуть у польські Бещади, та мешканців Турківщини.",
    ),
    # ---------------- Slovakia ----------------
    "Malyi Bereznyi - Ubľa": dict(
        order=1, slug="malyi-bereznyi-ubla", v=(1, 1, 0, 1, 1), hours=H24,
        desc="Гірський перехід у Великоберезнянській громаді Закарпаття, на виході до словацької Ублі та Гуменного. "
             "Працює для легкових авто, автобусів і пішоходів; із вантажного транспорту пропускає лише легкі вантажні авто "
             "дозволеною масою до 3,5 т. Підʼїзд через перевали Карпат, тому взимку варто зважати на погоду.",
        truck_note="Діє вагове обмеження: оформлюються лише легкі вантажні автомобілі дозволеною масою до 3,5 тонни. "
                   "Вантажівки понад 3,5 т через цей КПП не пропускаються.",
    ),
    "Uzhhorod - Vyšné Nemecké": dict(
        order=2, slug="uzhhorod-vysne-nemecke", v=(1, 1, 1, 1, 1), hours=H24,
        desc="Головний перехід на кордоні зі Словаччиною на околиці Ужгорода, з виходом на дорогу E50 до Михайлівців і Кошиць. "
             "Обслуговує всі категорії транспорту, включно з вантажівками понад 7,5 т, та пішоходів. "
             "Це єдиний на словацькому напрямку КПП для важкого вантажного транзиту.",
    ),
    # ---------------- Hungary ----------------
    "Chop (Tysa) - Záhony": dict(
        order=1, slug="chop-zahony", v=(1, 1, 1, 1, 0), hours=H24,
        desc="Перехід «Тиса» біля Чопа на трасі М-06 Київ — Чоп — найбільший автомобільний КПП на кордоні з Угорщиною. "
             "Виходить на угорську дорогу №4 до Ньїредьгази та Будапешта і пропускає всі категорії транспорту. "
             "Головний вузол для вантажного транзиту в ЄС через Угорщину.",
    ),
    "Dzvinkove - Lónya": dict(
        order=2, slug="dzvinkove-lonya", v=(1, 0, 0, 0, 1), hours=DAY,
        desc="Невеликий перехід у Берегівському районі Закарпаття між Чопом і Косиним. "
             "Призначений для легкових авто та пішоходів і працює лише вдень. "
             "Підходить для місцевих поїздок у прикордонні громади Угорщини.",
    ),
    "Kosyno - Barabás": dict(
        order=3, slug="kosyno-barabas", v=(1, 0, 0, 1, 1), hours=H24,
        desc="Пункт пропуску біля Берегова, який часто обирають як альтернативу завантаженому Чопу. "
             "Обслуговує легкові авто, автобуси та пішоходів, але не приймає вантажівки. "
             "Поруч розташовані термальні курорти Косино та угорські туристичні міста.",
    ),
    "Luzhanka - Beregsurány": dict(
        order=4, slug="luzhanka-beregsurany", v=(1, 1, 1, 1, 1), hours=H24,
        desc="Цілодобовий перехід на південь від Берегова з виходом на угорську дорогу №41 до Вашарошнамені. "
             "Пропускає всі види транспорту, включно з вантажівками та пішоходами, тож є другим за значенням на угорському напрямку. "
             "Зручний для поїздок до Дебрецена та Будапешта в обхід Чопа.",
    ),
    "Vylok - Tiszabecs": dict(
        order=5, slug="vylok-tiszabecs", v=(1, 0, 0, 1, 1), hours=H24,
        desc="Перехід у Виноградівському районі Закарпаття через міст над Тисою. "
             "Обслуговує лише пасажирський рух (легкові авто, автобуси та пішоходів), вантажівки тут не оформлюються; зручний для жителів Виноградова, Хуста та Тячева. "
             "Виходить на угорське прикордоння біля Тисабеча та Сатмара.",
    ),
    "Velyka Palad - Nagyhódos": dict(
        order=6, slug="velyka-palad-nagyhodos", v=(1, 0, 0, 0, 1), hours=DAY,
        desc="Найпівденніший перехід на кордоні з Угорщиною, у селі Велика Паладь Виноградівського району. "
             "Працює вдень для легкових авто та пішоходів. "
             "Головне призначення — місцеві поїздки до сусідніх угорських сіл, тому потік тут невеликий.",
    ),
    # ---------------- Romania ----------------
    "Diakove - Halmeu": dict(
        order=1, slug="diakove-halmeu", v=(1, 1, 1, 1, 0), hours=H24,
        desc="Головний перехід на кордоні з Румунією на Закарпатті, у Виноградівському районі, з виходом на Сату-Маре. "
             "Пропускає легкові авто, автобуси та вантажівки цілодобово. "
             "Зручний для транзиту до Трансильванії та далі на Балкани.",
    ),
    "Solotvyno - Sighetu Marmației": dict(
        order=2, slug="solotvyno-sighetu-marmatiei", v=(1, 0, 0, 0, 1), hours=H24,
        desc="Перехід через міст над Тисою між Солотвином і історичним румунським містом Сигіту-Мармацієй. "
             "Через обмеження мосту оформлює лише легкові авто та пішоходів. "
             "Популярний серед туристів, які їдуть до Марамурешу та Веселого цвинтаря в Сепинце.",
    ),
    "Krasnoilsk - Vicovu de Sus": dict(
        order=3, slug="krasnoilsk-vicovu-de-sus", v=(1, 1, 1, 0, 0), hours=H24,
        desc="Перехід у Чернівецькій області на трасі через Сторожинець, у румунську Буковину. "
             "Працює для легкових автомобілів і часто має меншу чергу, ніж Порубне. "
             "Вантажівки понад 3,5 т пропускає лише порожніми і тільки за записом в електронній черзі єЧерга. "
             "Зручний для поїздок до Сучави та монастирів Південної Буковини.",
        truck_note="Пропуск вантажного транспорту понад 3,5 т здійснюється лише для порожніх вантажних транспортних "
                   "засобів і тільки за записом в електронній черзі єЧерга. Завантажені вантажівки через цей КПП не оформлюються.",
    ),
    "Porubne - Siret": dict(
        order=4, slug="porubne-siret", v=(1, 1, 1, 1, 1), hours=H24,
        desc="Найбільший перехід на кордоні з Румунією на трасі Чернівці — Серет — Сучава (E85). "
             "Пропускає всі категорії транспорту та пішоходів, тому є основним вантажним і туристичним коридором на Румунію й Болгарію. "
             "У сезон відпусток тут формуються найдовші черги на румунському напрямку.",
    ),
    "Diakivtsi - Racovăț": dict(
        order=5, slug="diakivtsi-racovat", v=(1, 0, 0, 1, 0), hours=H24,
        desc="Перехід на сході Чернівецької області, неподалік Новоселиці, з виходом у повіт Ботошань. "
             "Обслуговує легкові авто й автобуси та служить запасним варіантом для Порубного. "
             "Зручний для мешканців Новоселиці, Герци та Хотина.",
    ),
    # ---------------- Moldova (north, Chernivtsi & Vinnytsia) ----------------
    "Mamalyha - Criva": dict(
        order=1, slug="mamalyha-criva", v=(1, 1, 1, 1, 1), hours=H24,
        desc="Найзахідніший перехід на кордоні з Молдовою, у Новоселицькій громаді Чернівецької області, біля стику кордонів з Румунією. "
             "Пропускає всі категорії транспорту та пішоходів. "
             "Зручний для транзиту в Молдову та на Ясси через молдовську Бричень.",
    ),
    "Podvirivka - Lipcani": dict(
        order=2, slug="podvirivka-lipcani", v=(1, 0, 0, 0, 1), hours=DAY,
        desc="Місцевий перехід на Буковині через Прут, з виходом на молдовське містечко Липкани. "
             "Працює вдень для легкових авто та пішоходів. "
             "Використовується переважно мешканцями прикордонних сіл для коротких поїздок.",
    ),
    "Zelena - Medveja": dict(
        order=3, slug="zelena-medveja", v=(1, 0, 0, 0, 0), hours=DAY,
        desc="Невеликий пункт пропуску в Чернівецькій області між Мамалигою та Кельменцями. "
             "Працює у денний час лише для легкових автомобілів. "
             "Підходить для місцевих поїздок до Бричанського району Молдови.",
    ),
    "Kelmentsi - Larga": dict(
        order=4, slug="kelmentsi-larga", v=(1, 1, 1, 1, 0), hours=H24,
        desc="Цілодобовий перехід у Кельменцях на півночі Чернівецької області. "
             "Обслуговує легкові авто, автобуси та вантажівки і зручний для руху з Камʼянця-Подільського та Хотина в Молдову. "
             "Виходить на молдовську Ларгу та трасу до Бричень.",
    ),
    "Rossoshany - Briceni": dict(
        order=5, slug="rossoshany-briceni", v=(1, 1, 1, 1, 0), hours=H24,
        desc="Міжнародний перехід у Дністровському районі Чернівецької області з виходом на молдовську трасу M14 біля Бричень. "
             "Пропускає легкові авто, автобуси та вантажівки цілодобово. "
             "Найкоротший маршрут з Камʼянця-Подільського та Хмельницького до Кишинева.",
    ),
    "Vashkivtsi - Grimăncăuți": dict(
        order=6, slug="vashkivtsi-grimancauti", v=(1, 0, 0, 0, 0), hours=DAY,
        desc="Місцевий перехід у Дністровському районі Чернівецької області, поруч із Россошанами. "
             "Працює вдень лише для легкових автомобілів. "
             "Може стати запасним варіантом, коли на сусідньому міжнародному КПП черга.",
    ),
    "Sokyriany - Clocușna": dict(
        order=7, slug="sokyriany-clocusna", v=(1, 0, 0, 0, 0), hours=DAY,
        desc="Другий, місцевий перехід у Сокирянах, з виходом на молдовське село Клокушна. "
             "Працює у денний час для легкових авто. "
             "Зручний для мешканців Сокирянської громади, які їдуть у Окницький район Молдови.",
    ),
    "Sokyriany - Ocnița": dict(
        order=8, slug="sokyriany-ocnita", v=(1, 1, 1, 1, 0), hours=H24,
        desc="Міжнародний перехід біля Сокирян на сході Чернівецької області з виходом на молдовську Окницю. "
             "Пропускає легкові авто, автобуси та вантажівки цілодобово. "
             "Зручна альтернатива Могилеву-Подільському для руху на Бєльці.",
    ),
    "Mohyliv-Podilskyi - Otaci": dict(
        order=9, slug="mohyliv-podilskyi-otaci", v=(1, 1, 1, 1, 1), hours=H24,
        desc="Перехід через міст над Дністром у Могилеві-Подільському на Вінниччині, з виходом на молдовські Атаки. "
             "Обслуговує всі категорії транспорту та пішоходів і є головним КПП на Молдову для Вінницької та центральних областей. "
             "У місті є вся інфраструктура: заправки, кафе, страхування.",
    ),
    "Bronnytsia - Unguri": dict(
        order=10, slug="bronnytsia-unguri", v=(1, 0, 0, 0, 0), hours=DAY,
        desc="Місцевий перехід на Вінниччині, нижче за течією Дністра від Могилева-Подільського. "
             "Працює вдень для легкових автомобілів. "
             "Використовується переважно жителями прибережних сіл обох країн.",
    ),
    # ---------------- Moldova (south, Odesa oblast) ----------------
    "Maiaky-Udobne - Palanca": dict(
        order=11, slug="maiaky-udobne-palanca", v=(1, 1, 1, 1, 0), hours=H24,
        desc="Перехід на трасі М-15 Одеса — Рені, де дорога проходить коротку ділянку через молдовську Паланку. "
             "Пропускає всі категорії транспорту цілодобово і є ключовим для сполучення Одеси з Ізмаїлом та Бессарабією. "
             "Тут часто черги вантажівок, що прямують до дунайських портів.",
    ),
    "Starokozache - Tudora": dict(
        order=12, slug="starokozache-tudora", v=(1, 1, 1, 1, 0), hours=H24,
        desc="Перехід у Білгород-Дністровському районі Одещини з виходом на молдовську Тудору та Штефан-Воде. "
             "Обслуговує легкові авто, автобуси та вантажівки. "
             "Найкоротший шлях з Одеси до Кишинева в обхід Придністровʼя.",
    ),
    "Lisne - Săiți": dict(
        order=13, slug="lisne-saiti", v=(1, 0, 0, 1, 0), hours=H24,
        desc="Перехід на півночі Білгород-Дністровського району Одещини з виходом на молдовські Сеїць і Кеушени. "
             "Працює для легкових авто та автобусів. "
             "Зручна альтернатива Старокозачому для руху в центральну Молдову.",
    ),
    "Serpneve - Basarabeasca": dict(
        order=14, slug="serpneve-basarabeasca", v=(1, 1, 1, 1, 0), hours=H24,
        desc="Перехід у Тарутинській громаді на півдні Одещини з виходом на молдовську Басарабяску. "
             "Пропускає легкові авто, автобуси та вантажівки. "
             "Розташований у самому центрі бессарабського прикордоння, далеко від великих міст.",
    ),
    "Maloiaroslavets Pershyi - Ceadir-Lunga": dict(
        order=15, slug="maloiaroslavets-pershyi-ceadir-lunga", v=(1, 0, 0, 0, 0), hours=DAY,
        desc="Місцевий перехід у Болградському районі Одещини з виходом на Гагаузію в районі Чадир-Лунги. "
             "Працює вдень для легкових автомобілів. "
             "Обслуговує насамперед мешканців прикордонних сіл.",
    ),
    "Novi Troiany - Ceadîr-Lunga": dict(
        order=16, slug="novi-troiany-ceadir-lunga", v=(1, 1, 1, 1, 0), hours=H24,
        desc="Цілодобовий перехід у Болградському районі Одещини, на дорозі до гагаузької Чадир-Лунги. "
             "Обслуговує легкові авто, автобуси та вантажівки. "
             "Зручний для руху з Болграда до Комрата і Кишинева.",
    ),
    "Zaliznychne - Cairaclia": dict(
        order=17, slug="zaliznychne-cairaclia", v=(1, 0, 0, 0, 0), hours=DAY,
        desc="Невеликий перехід біля Болграда з виходом на молдовську Кайраклію в Тараклійському районі. "
             "Працює вдень лише для легкових авто. "
             "Підходить для місцевих поїздок болгарських громад обабіч кордону.",
    ),
    "Tabaky - Mirnoe": dict(
        order=18, slug="tabaky-mirnoe", v=(1, 0, 0, 1, 0), hours=H24,
        desc="Перехід у Болградському районі на березі озера Ялпуг, з виходом на молдовське село Мирне. "
             "Обслуговує легкові авто та автобуси. "
             "Часто використовується як запасний варіант до Виноградівки.",
    ),
    "Vynohradivka - Vulcănești": dict(
        order=19, slug="vynohradivka-vulcanesti", v=(1, 1, 1, 1, 0), hours=H24,
        desc="Міжнародний цілодобовий перехід у Болградському районі з виходом на гагаузькі Вулканешти. "
             "Пропускає всі категорії автотранспорту і є основним вантажним КПП на півдні Бессарабії. "
             "Звідси найкоротший шлях до Комрата і далі на Кишинів.",
    ),
    "Dolynske - Cișmichioi": dict(
        order=20, slug="dolynske-cismichioi", v=(1, 0, 0, 1, 0), hours=H24,
        desc="Перехід в Ізмаїльському районі поблизу Рені, з виходом на гагаузьке село Чишмікіой. "
             "Обслуговує легкові авто й автобуси. "
             "Корисна альтернатива переходу Рені — Джурджулешти для руху на Вулканешти.",
    ),
    "Reni - Giurgiulești": dict(
        order=21, slug="reni-giurgiulesti", v=(1, 1, 1, 1, 1), hours=H24,
        desc="Найпівденніший перехід на кордоні з Молдовою, на стику кордонів України, Молдови та Румунії біля Дунаю. "
             "Пропускає всі види транспорту та пішоходів і є частиною маршруту до румунського Галаца. "
             "Поруч порти Рені та Джурджулешти, тому тут високий вантажний потік.",
    ),
}

VEHICLE_KEYS = ("car", "truck_under_7_5t", "truck_over_7_5t", "bus", "pedestrian")


def slugify(text: str) -> str:
    text = text.replace("ł", "l").replace("Ł", "L")
    text = unicodedata.normalize("NFKD", text).encode("ascii", "ignore").decode()
    out = []
    for ch in text.lower():
        out.append(ch if ch.isalnum() else "-")
    return "-".join(p for p in "".join(out).split("-") if p)


def hours_text(h: str) -> str:
    return "цілодобово" if h == H24 else f"щодня з {h.replace('–', ' до ')}"


def build_faq(title: str, country_ins: str, v: dict, hours: str, truck_note: str | None = None) -> list[dict]:
    if truck_note and v["truck_over_7_5t"]:
        trucks = f"Так, але з обмеженнями. {truck_note}"
    elif truck_note:
        trucks = (f"Ні, вантажівки понад 7,5 т через КПП {title} не оформлюються. {truck_note} "
                  f"Для важчих вантажівок оберіть найближчий вантажний КПП на кордоні з {country_ins}.")
    elif v["truck_over_7_5t"]:
        trucks = (f"Так, КПП {title} оформлює вантажівки понад 7,5 т. "
                  "Для виїзду вантажного транспорту з України діє реєстрація в електронній черзі єЧерга, тому перевірте свій слот перед поїздкою.")
    elif v["truck_under_7_5t"]:
        trucks = (f"Ні, вантажівки понад 7,5 т через КПП {title} не оформлюються. "
                  "Перехід приймає лише вантажні авто масою до 7,5 т; для важких вантажівок оберіть найближчий вантажний КПП на кордоні з "
                  f"{country_ins}.")
    else:
        trucks = (f"Ні, КПП {title} не пропускає вантажний транспорт. "
                  f"Для вантажівок оберіть один із вантажних пунктів пропуску на кордоні з {country_ins}.")

    hours_a = (f"Так, пункт пропуску {title} працює цілодобово, без перерв і вихідних."
               if hours == H24 else
               f"Ні, КПП {title} працює {hours_text(hours)} за київським часом. Плануйте приїзд із запасом, щоб устигнути до закриття.")

    if v["pedestrian"]:
        ped = (f"Так, на КПП {title} можна перетнути кордон пішки. "
               "Пішохідний рух оформлюється в окремих смугах, тож не потрібно стояти в черзі разом з авто.")
    else:
        ped = (f"Ні, пішохідний перехід на КПП {title} не передбачено. "
               "Перетнути кордон тут можна лише на транспортному засобі дозволеної категорії.")

    return [
        {"q": f"Чи можуть вантажівки понад 7,5 т перетинати КПП {title}?", "a": trucks},
        {"q": f"Чи працює КПП {title} цілодобово?", "a": hours_a},
        {"q": f"Чи можна перетнути кордон пішки на КПП {title}?", "a": ped},
    ]


ISO_TO_COUNTRY = {v[0]: k for k, v in COUNTRIES.items()}


def registry_from_xlsx(xlsx_path: str) -> list[dict]:
    import openpyxl  # only needed for a full rebuild from the registry

    wb = openpyxl.load_workbook(xlsx_path, read_only=True)
    rows = list(wb["Border Crossings"].iter_rows(values_only=True))
    idx = {name: i for i, name in enumerate(rows[0])}
    out = []
    for r in rows[1:]:
        country = r[idx["Country"]]
        if country not in COUNTRIES or r[idx["Type"]] != "Road" or r[idx["Status"]] != "Operational":
            continue
        out.append({
            "country": country,
            "name_en": r[idx["NameEN"]],
            "name_uk": r[idx["NameUK"]],
            "lat": float(r[idx["Lat"]]),
            "lon": float(r[idx["Lon"]]),
            "status_date": r[idx["StatusDate"]].date().isoformat(),
        })
    return out


def registry_from_json() -> list[dict]:
    """Registry fields of the current checkpoints.json (the xlsx is not kept in the repo)."""
    return [{
        "country": ISO_TO_COUNTRY[c["country_to"]],
        "name_en": c["name_en"],
        "name_uk": f"{c['name_ua']} - {c['name_neighbor_ua']}",
        "lat": c["lat"],
        "lon": c["lon"],
        "status_date": c["source"]["status_date"],
    } for c in json.loads(OUT.read_text(encoding="utf-8"))]


def main(xlsx_path: str | None) -> None:
    registry = registry_from_xlsx(xlsx_path) if xlsx_path else registry_from_json()

    result = []
    for r in registry:
        country = r["country"]
        name_en = r["name_en"]
        e = ENRICHMENT.get(name_en)
        if e is None:
            raise SystemExit(f"No enrichment for {name_en!r}")
        iso, corridor, country_ua, country_ins = COUNTRIES[country]
        ua_side, nb_side_ua = [s.strip() for s in r["name_uk"].split(" - ", 1)]
        en_ua_side, nb_side = [s.strip() for s in name_en.split(" - ", 1)]
        # slugs are explicit (stable URLs), but must match the transliterated English name
        expected = slugify(name_en.replace("(Tysa)", ""))
        if e["slug"] != expected:
            raise SystemExit(f"Slug {e['slug']!r} does not match {expected!r}")
        vehicles = dict(zip(VEHICLE_KEYS, (bool(x) for x in e["v"])))
        title = f"{ua_side} — {nb_side_ua}"
        result.append({
            "id": f"{corridor}-{e['order']:02d}",
            "slug": e["slug"],
            "corridor_slug": corridor,
            "name_ua": ua_side,
            "name_neighbor": nb_side,
            "name_neighbor_ua": nb_side_ua,
            "name_en": name_en,
            "title_ua": title,
            "country_from": "UA",
            "country_to": iso,
            "lat": round(r["lat"], 6),
            "lon": round(r["lon"], 6),
            "vehicles": vehicles,
            "working_hours": e["hours"],
            "description_ua": e["desc"],
            # Restrictions on a vehicle category (e.g. empty trucks only), shown as «Примітка» in the passport.
            **({"notes_ua": e["truck_note"]} if e.get("truck_note") else {}),
            "faq": build_faq(title, country_ins, vehicles, e["hours"], e.get("truck_note")),
            "source": {
                "registry": "ukr_border_crossings.xlsx",
                "status_date": r["status_date"],
                "vehicles_verified": False,
                "hours_verified": False,
            },
        })

    # Exact post coordinates of both sides (scripts/discover_osm_data.py --apply-ua, or set by hand with
    # source "verified") are not part of the registry: carry them over from the current file by slug.
    try:
        current = {c["slug"]: c for c in json.loads(OUT.read_text(encoding="utf-8"))}
    except (FileNotFoundError, json.JSONDecodeError):
        current = {}
    for c in result:
        old = current.get(c["slug"], {})
        for key in ("side_a", "side_b", "side_pair_distance_m"):
            if key in old:
                c[key] = old[key]

    corridor_order = ["ua-pl", "ua-sk", "ua-hu", "ua-ro", "ua-md"]
    result.sort(key=lambda c: (corridor_order.index(c["corridor_slug"]), c["id"]))
    unused = set(ENRICHMENT) - {c["name_en"] for c in result}
    if unused:
        raise SystemExit(f"Enrichment entries not found in registry: {sorted(unused)}")

    OUT.write_text(json.dumps(result, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(f"Wrote {len(result)} checkpoints to {OUT.relative_to(ROOT)}")


if __name__ == "__main__":
    main(sys.argv[1] if len(sys.argv) > 1 else None)
