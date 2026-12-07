#!/usr/bin/env python3
"""Genera el manifiesto normalizado para importar NAHU-prospectos.xlsx al CRM.

Lee el Excel, limpia telefonos/nombres, fusiona duplicados y clasifica cada
fila en una accion (create/update). NO toca la base de datos.

Uso:
    python3 scripts/prospectos-manifest.py
    python3 scripts/prospectos-manifest.py --out scripts/prospectos-manifest.json

Salida:
    - scripts/prospectos-manifest.json : manifiesto (lo consume prospectos-import.ts)
    - scripts/prospectos-reporte.txt   : reporte legible para revision fila por fila
"""
import json
import re
import sys
import unicodedata
from datetime import datetime, timezone

import openpyxl

SRC = "/Users/tiagofur/Desktop/NAHU-prospectos.xlsx"
DEFAULT_OUT = "scripts/prospectos-manifest.json"
DEFAULT_REPORT = "scripts/prospectos-reporte.txt"

# Grupos de filas que son el mismo negocio -> un solo registro.
# El primero de cada grupo es el registro base (el de mas datos).
MERGE_GROUPS = [[5, 86], [25, 79], [16, 77], [31, 32], [53, 71]]
# Fila que enriquece un cliente YA existente (se casa por telefono en la importacion)
UPDATE_ROW = 7
# Par ambiguo (distinta ciudad/direccion): dos fichas con notas cruzadas
PATIO_ROWS = (26, 59)


def s(v):
    return str(v).strip() if v is not None else ""


def strip_accents(t):
    return "".join(c for c in unicodedata.normalize("NFD", t) if unicodedata.category(c) != "Mn")


def norm(t):
    return re.sub(r"\s+", " ", strip_accents((t or "").lower())).strip()


def digits_of(t):
    return re.sub(r"\D", "", t or "")


PHONE_SPLIT = re.compile(r"[\n;,/|]+|\s+-\s+")


def extract_phones(cell):
    """Extrae numeros en orden de aparicion. Devuelve [(digitos, [etiquetas])]."""
    out = []
    if not (cell or "").strip():
        return out
    for chunk in PHONE_SPLIT.split(cell):
        chunk = chunk.strip(" .")
        d = digits_of(chunk)
        if len(d) < 7:
            continue
        low = chunk.lower()
        labels = []
        if "whatsapp" in low or "wpp" in low:
            labels.append("WhatsApp")
        if "celular" in low or re.search(r"\bcel\b", low):
            labels.append("celular")
        if "??" in chunk:
            labels.append("verificar")
        out.append((d, labels))
    seen, res = set(), []
    for d, lab in out:
        if d not in seen:
            seen.add(d)
            res.append((d, lab))
    return res


def format_phone(d):
    """Formato +52 AAA BBB CCCC (o +52 AA BBBB CCCC en ladas de 2 digitos).
    Devuelve (texto, aviso|None)."""
    core = d[2:] if (d.startswith("52") and len(d) == 12) else None
    assumed = False
    if core is None and len(d) == 10:
        core, assumed = d, True
    if core is None:
        return "+" + d, f"formato inesperado ({len(d)} digitos)"
    if core[:2] in ("33", "55", "56", "81"):
        text = f"+52 {core[0:2]} {core[2:6]} {core[6:10]}"
    else:
        text = f"+52 {core[0:3]} {core[3:6]} {core[6:10]}"
    return text, ("sin lada de pais; se asumio +52" if assumed else None)


ANNOTATION_PARENS = re.compile(r"\s*\((menos|interesante|furniture store)\)\s*", re.I)


def clean_name(raw, rowno):
    """Devuelve (nombre_limpio|None, notas). None = el nombre sale del contacto (F63)."""
    notes = []
    name = (raw or "").strip()
    if rowno == 63:
        return None, ["En Excel figura como \u201cSin empresa registrada\u201d."]
    m = ANNOTATION_PARENS.search(name)
    if m:
        notes.append(f"Anotaci\u00f3n del listado: ({m.group(1).strip()}).")
        name = re.sub(r"\s{2,}", " ", ANNOTATION_PARENS.sub("", name)).strip()
    if name.endswith("???"):
        notes.append(f"Nombre por confirmar (en Excel: \u201c{raw.strip()}\u201d).")
        name = name[:-3].strip()
    return name, notes


def classify_kind(name):
    n = norm(name)
    if "carpinter" in n or "taller" in n or "carponteria" in n:
        return "CARPINTERO"
    if "mueble" in n:
        return "DISTRIBUIDOR"
    if ("interiorismo" in n or "interior" in n or "decor" in n or "design" in n
            or "diseno" in n or n.startswith("jj ") or n == "jj"):
        return "OTRO"
    return "CARPINTERO"


NAY_KEYS = ["nayarit", "bahia de banderas", "mezcales", "bucer", "valle dorado",
            "san vicente", "mezcalitos", "jarretadera", "nuevo vallarta", "la cruz",
            "sayulita", "san pancho", "punta de mita", "costa coral"]
TOWN_FIX = {"bucerias": "Bucer\u00edas"}


def extract_city(address, name):
    """Devuelve (ciudad|None, tentativa: bool).
    El CP manda: 48xxx = Puerto Vallarta, 63xxx = Bahia de Banderas
    (algunas direcciones mezclan textos, ej. 'Valle Dorado, 63735 Puerto Vallarta, Nay.')."""
    a = norm(address)
    if re.search(r"\b48\d{3}\b", a):
        return "Puerto Vallarta", False
    if re.search(r"\b63\d{3}\b", a):
        return "Bah\u00eda de Banderas", False
    if "puerto vallarta" in a:
        return "Puerto Vallarta", False
    if any(k in a for k in NAY_KEYS):
        return "Bah\u00eda de Banderas", False
    m = re.search(r"\(([^)]+)\)", name or "")
    if m and not (address or "").strip():
        inner = m.group(1).strip()
        if len(digits_of(inner)) >= 7:
            return None, False  # es un telefono, no una poblacion
        town = norm(inner)
        if town in TOWN_FIX:
            return TOWN_FIX[town], False
        return None, False  # anotacion desconocida: mejor sin ciudad
    return None, False


def split_addresses(addr):
    if not (addr or "").strip():
        return None, []
    parts = [p.strip() for p in re.split(r"\s*\|\s*|\s+/\s+", addr) if p.strip() and len(p.strip()) > 8]
    if not parts:
        return addr.strip(), []
    return parts[0], parts[1:]


def split_email_site(cell):
    """Devuelve (email|None, notas)."""
    c = (cell or "").strip()
    if not c:
        return None, []
    if re.match(r"^[^@\s]+@[^@\s]+\.[^@\s]+$", c):
        return c, []
    if c.lower().startswith("http"):
        return None, [f"Sitio web: {c}"]
    if "google maps" in c.lower():
        return None, ["Fuente: Google Maps."]
    if "no tiene whatsapp" in c.lower():
        return None, ["Sin WhatsApp disponible."]
    return None, [c]


def label_suffix(labels):
    return f" ({', '.join(labels)})" if labels else ""


def load_rows():
    wb = openpyxl.load_workbook(SRC, read_only=True, data_only=True)
    ws = wb.active
    rows = {}
    for n, r in enumerate(ws.iter_rows(min_row=5, max_col=8, values_only=True), start=5):
        v = [s(c) for c in r]
        if not any(v):
            continue
        rows[n] = {"n": n, "empresa": v[0], "seg": v[1], "contacto": v[2],
                   "tel": v[3], "email": v[4], "dir": v[5], "espec": v[6], "estado": v[7]}
    return rows


def build_record(rows, members, primary_no):
    """Arma un registro create fusionando members (primary_no manda)."""
    warnings = []
    prim = rows[primary_no]
    ordered = sorted(members)

    # --- nombre ---
    base_name, name_notes = clean_name(prim["empresa"], primary_no)
    if base_name is None:  # F63: el nombre es el contacto
        base_name = prim["contacto"].strip()
        warnings.append("nombre tomado del contacto (empresa sin registrar)")
    variants = []
    for m in ordered:
        if m == primary_no:
            continue
        other, _ = clean_name(rows[m]["empresa"], m)
        if other and norm(other) != norm(base_name) and norm(other) not in [norm(x) for x in variants]:
            variants.append(other)

    # --- telefonos: el primero del base es principal, el resto a notas ---
    phones = []  # (digitos, etiquetas, fila_origen)
    for m in [primary_no] + [x for x in ordered if x != primary_no]:
        for d, lab in extract_phones(rows[m]["tel"]):
            if d not in [p[0] for p in phones]:
                phones.append((d, lab, m))
    phone = None
    if phones:
        phone, w = format_phone(phones[0][0])
        if w:
            warnings.append(f"telefono principal: {w}")
    alt_phones = []
    for d, lab, m in phones[1:]:
        f, w = format_phone(d)
        alt_phones.append((f, lab, m))
        if w:
            warnings.append(f"telefono adicional {f}: {w}")

    # --- email / sitio ---
    email = None
    site_notes = []
    for m in [primary_no] + [x for x in ordered if x != primary_no]:
        e, notes = split_email_site(rows[m]["email"])
        if e and email is None:
            email = e
        elif e and norm(e) != norm(email or ""):
            site_notes.append(f"Otro correo: {e}")
        site_notes.extend(notes)

    # --- direcciones ---
    address, address2 = split_addresses(prim["dir"])
    for m in ordered:
        if m == primary_no:
            continue
        a1, a2 = split_addresses(rows[m]["dir"])
        for a in ([a1] if a1 else []) + a2:
            if norm(a) != norm(address or "") and norm(a) not in [norm(x) for x in address2]:
                address2.append(a)
    if not address and address2:
        address, address2 = address2[0], address2[1:]  # la fusionada pasa a principal

    # --- ciudad ---
    city, _tent = extract_city(prim["dir"], prim["empresa"])
    if not city:
        for m in ordered:
            if m == primary_no:
                continue
            city, _tent = extract_city(rows[m]["dir"], rows[m]["empresa"])
            if city:
                break
    if (prim["dir"] or "").strip() and not city:
        warnings.append("no se pudo extraer ciudad de la direccion")

    # --- contacto / especialidad / seguimiento (relleno + resto a notas) ---
    def collect(key):
        vals = []
        for m in [primary_no] + [x for x in ordered if x != primary_no]:
            v = rows[m][key].strip()
            if v and norm(v) not in [norm(x) for x in vals]:
                vals.append(v)
        return vals

    contactos = collect("contacto")
    if primary_no == 63:  # el contacto ya es el nombre
        contactos = [c for c in contactos if norm(c) != norm(base_name)]
    # un "contacto" sin letras que solo repite digitos de telefono no aporta nada
    def is_just_digits(c):
        return len(digits_of(c)) >= 7 and not re.search(r"[A-Za-z\u00c0-\u024f]", c)
    dropped = [c for c in contactos if is_just_digits(c)]
    contactos = [c for c in contactos if not is_just_digits(c)]
    for c in dropped:
        tail = digits_of(c)[-10:]
        if tail not in {p[0][-10:] for p in phones}:
            warnings.append(f"contacto numerico no capturado como telefono: {c}")
    especs = collect("espec")
    segs = collect("seg")

    notes = []
    notes.extend(name_notes)
    if contactos:
        notes.append(f"Contacto: {contactos[0]}")
        for c in contactos[1:]:
            notes.append(f"Otro contacto: {c}")
    for f, lab, m in alt_phones:
        notes.append(f"Tel\u00e9fono adicional: {f}{label_suffix(lab)}")
    notes.extend(site_notes)
    for a in address2:
        notes.append(f"Otra direcci\u00f3n: {a}")
    if especs:
        notes.append(f"Especialidad: {especs[0]}")
        for e in especs[1:]:
            notes.append(f"Especialidad (otro registro): {e}")
    if segs:
        notes.append(f"Seguimiento: {segs[0]}")
        for g in segs[1:]:
            notes.append(f"Seguimiento (otro registro): {g}")
    for v in variants:
        notes.append(f"Tambi\u00e9n registrado como: \u201c{v}\u201d.")

    return {
        "action": "create",
        "rows": ordered,
        "name": base_name,
        "kind": classify_kind(base_name),
        "stage": "NUEVO",
        "phone": phone,
        "phoneDigits": digits_of(phone),
        "email": email,
        "address": address,
        "city": city,
        "notes": "\n".join(notes) if notes else None,
        "warnings": warnings,
    }


def main():
    out_path = sys.argv[sys.argv.index("--out") + 1] if "--out" in sys.argv else DEFAULT_OUT
    rows = load_rows()
    print(f"Filas con datos: {len(rows)} (rango F{min(rows)}-F{max(rows)})")

    member_of = {}
    for g in MERGE_GROUPS:
        for m in g[1:]:
            member_of[m] = g[0]

    actions = []
    for n in sorted(rows):
        if n == UPDATE_ROW:
            continue
        if n in member_of:
            continue
        group = [n] + [m for m, p in member_of.items() if p == n]
        rec = build_record(rows, group, n)
        # notas cruzadas Patio Madera
        if n == 26:
            extra = ("Posible duplicado: \u201cPatio Madera\u201d (Puerto Vallarta, "
                     "patiomadera.com) \u2014 validar si es la misma empresa.")
            rec["notes"] = (rec["notes"] + "\n" + extra) if rec["notes"] else extra
        if n == 59:
            extra = ("Posible duplicado: \u201cCarpinteria Patio Madera\u201d (Nuevo Nayarit, "
                     "+52 33 3190 8247) \u2014 validar si es la misma empresa.")
            rec["notes"] = (rec["notes"] + "\n" + extra) if rec["notes"] else extra
        actions.append(rec)

    # --- F7 -> actualiza cliente existente (casa por telefono) ---
    r7 = rows[UPDATE_ROW]
    upd_notes = []
    _e, site = split_email_site(r7["email"])
    upd_notes.extend(site)
    if r7["seg"].strip():
        upd_notes.append(f"Seguimiento: {r7['seg'].strip()}")
    if r7["contacto"].strip():
        upd_notes.append(f"Contacto: {r7['contacto'].strip()}")
    actions.append({
        "action": "update",
        "rows": [UPDATE_ROW],
        "match": {"phoneDigits": digits_of("+52 322 318 2534"), "nameNorm": norm(r7["empresa"])},
        "excelName": r7["empresa"],
        "notesAppend": upd_notes,
        "warnings": [],
    })

    # --- colisiones de telefono entre registros finales ---
    by_phone = {}
    for a in actions:
        if a["action"] != "create" or not a.get("phoneDigits"):
            continue
        by_phone.setdefault(a["phoneDigits"], []).append(a)
    for d, lst in by_phone.items():
        if len(lst) > 1:
            names = ", ".join(f"F{a['rows'][0]} \u201c{a['name']}\u201d" for a in lst)
            for a in lst:
                a["warnings"].append(f"COLISION: telefono {a['phone']} tambien en {names}")
    # alternos que chocan con un principal de otro registro -> marcar verificar
    primaries = {a["phoneDigits"]: a["name"] for a in actions
                 if a["action"] == "create" and a.get("phoneDigits")}
    for a in actions:
        if a["action"] != "create" or not a.get("notes"):
            continue
        lines = []
        for line in a["notes"].split("\n"):
            if line.startswith("Tel\u00e9fono adicional:"):
                d = digits_of(line)
                if d in primaries and primaries[d] != a["name"] and "verificar" not in line:
                    line = line + f" (verificar: coincide con el de \u201c{primaries[d]}\u201d)"
                    a["warnings"].append(f"telefono alterno {d} coincide con otro registro")
            lines.append(line)
        a["notes"] = "\n".join(lines)

    # --- colisiones de nombre normalizado ---
    by_name = {}
    for a in actions:
        if a["action"] != "create":
            continue
        by_name.setdefault(norm(a["name"]), []).append(a)
    for k, lst in by_name.items():
        if len(lst) > 1:
            for a in lst:
                a["warnings"].append(f"COLISION de nombre con F{lst[0]['rows'][0]}")

    creates = [a for a in actions if a["action"] == "create"]
    updates = [a for a in actions if a["action"] == "update"]
    summary = {
        "source": "Hoja1 A5:H89 de NAHU-prospectos.xlsx",
        "generatedAt": datetime.now(timezone.utc).isoformat(),
        "excelRows": len(rows),
        "creates": len(creates),
        "updates": len(updates),
        "mergedGroups": len(MERGE_GROUPS),
        "noPhone": sum(1 for a in creates if not a["phone"]),
        "noAddress": sum(1 for a in creates if not a["address"]),
        "byKind": {k: sum(1 for a in creates if a["kind"] == k)
                   for k in ("CARPINTERO", "DISTRIBUIDOR", "OTRO")},
        "withWarnings": sum(1 for a in actions if a["warnings"]),
    }
    manifest = {"summary": summary, "actions": actions}
    with open(out_path, "w", encoding="utf-8") as f:
        json.dump(manifest, f, ensure_ascii=False, indent=2)

    # --- reporte legible ---
    rep = [f"MANIFIESTO DE IMPORTACION — prospectos CRM",
           f"Fuente: {summary['source']} | {summary['generatedAt']}",
           f"Filas Excel: {summary['excelRows']} -> creates: {summary['creates']}, "
           f"updates: {summary['updates']} (grupos fusionados: {summary['mergedGroups']})",
           f"Tipos: {summary['byKind']} | sin telefono: {summary['noPhone']} | "
           f"sin direccion: {summary['noAddress']} | con avisos: {summary['withWarnings']}",
           ""]
    for a in actions:
        tag = "CREATE" if a["action"] == "create" else "UPDATE(existente)"
        fils = "+".join(f"F{n}" for n in a["rows"])
        if a["action"] == "create":
            rep.append(f"[{tag}] {fils} | {a['name']} | {a['kind']}/{a['stage']} | "
                       f"{a['phone'] or '(sin telefono)'} | {a['city'] or '(sin ciudad)'}"
                       + (f" | {a['email']}" if a.get("email") else ""))
            if a.get("address"):
                rep.append(f"    dir: {a['address']}")
            if a.get("notes"):
                for line in a["notes"].split("\n"):
                    rep.append(f"    nota: {line}")
        else:
            rep.append(f"[{tag}] {fils} | Excel: \u201c{a['excelName']}\u201d -> "
                       f"casa por tel {a['match']['phoneDigits']}")
            for line in a["notesAppend"]:
                rep.append(f"    agrega: {line}")
        for w in a["warnings"]:
            rep.append(f"    AVISO: {w}")
        rep.append("")
    with open(DEFAULT_REPORT, "w", encoding="utf-8") as f:
        f.write("\n".join(rep))

    print(f"creates={summary['creates']} updates={summary['updates']} "
          f"sinTelefono={summary['noPhone']} tipos={summary['byKind']} "
          f"conAvisos={summary['withWarnings']}")
    print(f"Manifiesto: {out_path}")
    print(f"Reporte: {DEFAULT_REPORT}")
    bad = [a for a in actions if any("COLISION" in w for w in a["warnings"])]
    for a in bad:
        print(f"  COLISION en F{a['rows'][0]} {a.get('name', '')}: {a['warnings']}")
    if not bad:
        print("Sin colisiones de nombre/telefono principal entre registros finales.")


if __name__ == "__main__":
    main()
