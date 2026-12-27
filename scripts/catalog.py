"""Build the offline catalog. Requires Python 3.11+ and the five public source files."""
import collections
import hashlib
import json
from pathlib import Path
import sys
import xml.etree.ElementTree as ET
import zipfile
import zlib

data = Path(sys.argv[1])
output = Path("src-tauri/catalog")
output.mkdir(exist_ok=True)
zones = {iana: item.attrib["other"]
         for item in ET.parse(data / "windowsZones.xml").iter("mapZone")
         for iana in item.attrib["type"].split()}
for item in ET.parse(data / "timezone.xml").iter("type"):
    aliases = item.get("alias", "").split()
    zone = next((zones[k] for k in aliases if k in zones), None)
    if zone:
        for key in aliases:
            zones.setdefault(key, zone)

country = {}
languages = {}
for line in (data / "countryInfo.txt").read_text(encoding="utf8").splitlines():
    if line and not line.startswith("#"):
        fields = line.split("\t")
        country[fields[0]] = (fields[4], fields[16])
        languages[fields[0]] = {lang.split("-")[0] for lang in fields[15].split(",") if lang}

with zipfile.ZipFile(data / "cities5000.zip") as archive:
    rows = [line.decode().rstrip("\r\n").split("\t") for line in archive.open("cities5000.txt")]
wanted = {r[0].encode() for r in rows} | {c[1].encode() for c in country.values()}
names = collections.defaultdict(list)
local_languages = {row[0]: languages.get(row[8], set()) for row in rows}
with zipfile.ZipFile(data / "alternateNamesV2.zip") as archive:
    for line in archive.open("alternateNamesV2.txt"):
        if line.split(b"\t", 2)[1] not in wanted:
            continue
        _, gid, lang, name, preferred, short, colloquial, historic, *_ = line.decode().rstrip("\r\n").split("\t")
        if (lang in ("ru", "en") or lang in local_languages.get(gid, ())) and not historic and name.strip():
            names[gid, lang].append((not preferred, bool(colloquial), bool(short), name.strip()))
for values in names.values():
    values.sort()

def label(gid, lang, default):
    return names[gid, lang][0][-1] if names.get((gid, lang)) else default

# Freeze the migration table in source control after the initial import.
legacy_file = output / "legacy.json"
if not legacy_file.exists():
    legacy = {}
    for entry in Path("src-tauri/src/cities.tsv").read_text(encoding="utf8").splitlines():
        en, ru, old_zone = entry.split("\t")
        matches = [r for r in rows if en in r[1:3] or ru in r[3].split(",")]
        best = max(matches, key=lambda r: (r[0] == "6173331" and en == "Vancouver",
                                           zones.get(r[17]) == old_zone, int(r[14])))
        assert best[0] not in legacy, en
        legacy[best[0]] = [en, ru, old_zone]
    legacy_file.write_text(json.dumps(legacy, ensure_ascii=False, indent=2), encoding="utf8")
legacy = json.loads(legacy_file.read_text(encoding="utf8"))
lines, skipped, translated = [], collections.Counter(), 0
for row in sorted(rows, key=lambda r: (-int(r[14]), int(r[0]))):
    gid, local, ascii_name = row[:3]
    if row[17] not in zones:
        skipped[row[17]] += 1
        continue
    en = label(gid, "en", ascii_name or local)
    ru = label(gid, "ru", local)
    key, zone = "gn:" + gid, zones[row[17]]
    if gid in legacy:
        key, ru, _ = legacy[gid]
        en = key
    translated += int((gid, "ru") in names or gid in legacy)
    country_en, country_id = country.get(row[8], (row[8], ""))
    country_ru = label(country_id, "ru", country_en)
    variants = [en, ru, local, ascii_name]
    for lang in sorted(local_languages[gid] | {"ru", "en"}):
        variants += [v[-1] for v in names.get((gid, lang), [])]
    aliases = "|".join(dict.fromkeys(v.lower().replace("ё", "е") for v in variants if v))
    code = row[8]
    if code not in country or len(code) != 2 or not code.isascii() or not code.isalpha() or not code.isupper():
        raise ValueError(f"Unknown GeoNames country {code!r} for {gid}")
    values = [key, en, ru, zone, country_en, country_ru, code, row[14], aliases]
    assert all("\t" not in v and "\n" not in v for v in values)
    lines.append("\t".join(values))
assert len(legacy) == 95 and all(any(line.startswith(v[0] + "\t") for line in lines) for v in legacy.values())
blob = zlib.compress("\n".join(lines).encode(), 9)
(output / "cities.zlib").write_bytes(blob)
stats = dict(source=len(rows), imported=len(lines), skipped=dict(skipped), russian=translated,
             compressed_bytes=len(blob), legacy=len(legacy), sha256={
                 name: hashlib.file_digest((data / name).open("rb"), "sha256").hexdigest()
                 for name in ["cities5000.zip", "alternateNamesV2.zip", "countryInfo.txt", "windowsZones.xml", "timezone.xml"]})
(output / "import.json").write_text(json.dumps(stats, indent=2), encoding="utf8")
print(stats)
