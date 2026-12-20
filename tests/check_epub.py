#!/usr/bin/env python3
"""Structural checks for generated EPUBs (Python 3 standard library only).

    python3 tests/check_epub.py tests/out/*.epub

This is not a replacement for EPUBCheck. It checks the things most likely to
break reading systems: ZIP layout, well-formed XML, manifest/spine
consistency, unique ids, resolvable internal links, and absence of scripts
or remote resources.
"""
import posixpath
import struct
import sys
import xml.etree.ElementTree as ET
import zipfile
from urllib.parse import urldefrag, unquote

NS = {
    "c": "urn:oasis:names:tc:opendocument:xmlns:container",
    "opf": "http://www.idpf.org/2007/opf",
    "dc": "http://purl.org/dc/elements/1.1/",
    "x": "http://www.w3.org/1999/xhtml",
}
XHTML = "{http://www.w3.org/1999/xhtml}"
EPUB_NS = "{http://www.idpf.org/2007/ops}"
FORBIDDEN_TAGS = {"script", "iframe", "object", "embed", "form", "input", "audio", "video", "style"}


def check(path):
    errors = []
    raw = open(path, "rb").read()
    z = zipfile.ZipFile(path)
    infos = z.infolist()

    # 1. mimetype first, stored, no extra field, exact content.
    first = infos[0]
    if first.filename != "mimetype":
        errors.append("first entry is not mimetype")
    if first.compress_type != zipfile.ZIP_STORED:
        errors.append("mimetype is compressed")
    sig, = struct.unpack("<I", raw[:4])
    extra_len, = struct.unpack("<H", raw[28:30])
    if sig != 0x04034B50 or extra_len != 0:
        errors.append("mimetype local header has an extra field")
    if z.read("mimetype") != b"application/epub+zip":
        errors.append("bad mimetype content")

    names = set(z.namelist())
    # 2. Container and OPF.
    container = ET.fromstring(z.read("META-INF/container.xml"))
    opf_path = container.find(".//c:rootfile", NS).get("full-path")
    base = posixpath.dirname(opf_path)
    opf = ET.fromstring(z.read(opf_path))
    if opf.get("version") != "3.0":
        errors.append("OPF version is not 3.0")
    md = opf.find("opf:metadata", NS)
    for req in ("identifier", "title", "language"):
        if md.find("dc:" + req, NS) is None:
            errors.append("missing dc:" + req)
    if not any(m.get("property") == "dcterms:modified" for m in md.findall("opf:meta", NS)):
        errors.append("missing dcterms:modified")

    manifest = {}
    nav_items = 0
    for item in opf.find("opf:manifest", NS):
        href = posixpath.normpath(posixpath.join(base, item.get("href")))
        manifest[item.get("id")] = (href, item.get("media-type"))
        if href not in names:
            errors.append("manifest item missing from zip: " + href)
        if "nav" in (item.get("properties") or "").split():
            nav_items += 1
    if nav_items != 1:
        errors.append("expected exactly one nav item")
    listed = {h for h, _ in manifest.values()}
    for n in names:
        if n in ("mimetype", "META-INF/container.xml") or n.endswith("/"):
            continue
        if n not in listed and n != opf_path:
            errors.append("file in zip but not in manifest: " + n)
    spine = opf.find("opf:spine", NS)
    for ref in spine:
        if ref.get("idref") not in manifest:
            errors.append("spine idref not in manifest: " + ref.get("idref"))

    # 3. Content documents: well-formed, unique ids, links resolve, nothing unsafe.
    ids = {}
    docs = {}
    for href, mt in manifest.values():
        if mt != "application/xhtml+xml":
            continue
        try:
            root = ET.fromstring(z.read(href))
        except ET.ParseError as e:
            errors.append(f"{href}: not well-formed: {e}")
            continue
        docs[href] = root
        seen = set()
        for el in root.iter():
            tag = el.tag.replace(XHTML, "") if isinstance(el.tag, str) else ""
            if tag in FORBIDDEN_TAGS:
                errors.append(f"{href}: forbidden element <{tag}>")
            for attr, val in el.attrib.items():
                if attr.startswith("on") or attr == "style":
                    errors.append(f"{href}: forbidden attribute {attr}")
                if attr in ("href", "src") and val.strip().lower().startswith(("javascript:", "data:")):
                    errors.append(f"{href}: unsafe URL {val[:40]}")
            if tag == "img" and el.get("src", "").startswith(("http:", "https:")):
                errors.append(f"{href}: remote image {el.get('src')}")
            i = el.get("id")
            if i is not None:
                if i in seen:
                    errors.append(f"{href}: duplicate id {i}")
                seen.add(i)
        ids[href] = seen

    for href, root in docs.items():
        for el in root.iter():
            for attr in ("href", "src"):
                val = el.get(attr)
                if not val or val.startswith(("http:", "https:", "mailto:")):
                    continue
                target, frag = urldefrag(val)
                target = posixpath.normpath(posixpath.join(posixpath.dirname(href), unquote(target))) if target else href
                if target not in names:
                    errors.append(f"{href}: broken link {val}")
                elif frag and target in ids and frag not in ids[target]:
                    errors.append(f"{href}: link to missing id {val}")

    return errors, len(docs), len(raw)


def main(paths):
    failed = 0
    for p in paths:
        errors, ndocs, size = check(p)
        status = "OK  " if not errors else "FAIL"
        print(f"{status} {p} ({ndocs} XHTML documents, {size / 1024:.0f} KB)")
        for e in errors[:30]:
            print("     - " + e)
        failed += bool(errors)
    print(f"\n{len(paths) - failed} of {len(paths)} EPUBs passed structural checks")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
