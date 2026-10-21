"""Document library: import PDFs and images, extract text per page, chunk it, retrieve passages.

Imported files are copied into <data dir>/library under a name made from their SHA-256, so
later file access never uses a path that came from outside. PDFs are read with PDFium, which
does not run JavaScript or other active content.
"""
from __future__ import annotations

import base64
import hashlib
import re
import shutil
import struct
import zlib
from pathlib import Path

MAX_PDF_BYTES = 200 * 2**20
MAX_IMAGE_BYTES = 50 * 2**20
MAX_PAGES = 2000
MIN_TEXT_CHARS = 20  # fewer characters than this on a page means "probably scanned": OCR it
CHUNK_CHARS = 1000

PDF_MAGIC = b"%PDF-"
PNG_MAGIC = bytes([0x89]) + b"PNG" + bytes([13, 10, 26, 10])
JPEG_MAGIC = bytes([0xFF, 0xD8, 0xFF])
KINDS = {".pdf": "pdf", ".png": "image", ".jpg": "image", ".jpeg": "image"}
MIME = {".pdf": "application/pdf", ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg"}
STOPWORDS = set("the a an and or of to in on for is are was were be by with what which who how why when "
                "does do did this that these those it its from as at about into explain describe find".split())


class ImportError_(ValueError):
    """A file that can't be imported, with a message for the user."""


def library_dir(data_dir: Path) -> Path:
    d = data_dir / "library"
    d.mkdir(parents=True, exist_ok=True)
    return d


def sha256_of(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for block in iter(lambda: f.read(2**20), b""):
            h.update(block)
    return h.hexdigest()


def check_file(path: Path) -> str:
    """Validate a file picked for import and return its suffix. Raises ImportError_."""
    if not path.is_absolute() or not path.is_file():
        raise ImportError_(f"{path.name}: file not found.")
    suffix = path.suffix.lower()
    if suffix not in KINDS:
        raise ImportError_(f"{path.name}: unsupported file type. Import PDF, PNG or JPEG files.")
    size = path.stat().st_size
    limit = MAX_PDF_BYTES if suffix == ".pdf" else MAX_IMAGE_BYTES
    if size == 0:
        raise ImportError_(f"{path.name}: the file is empty.")
    if size > limit:
        raise ImportError_(f"{path.name}: the file is larger than {limit // 2**20} MB.")
    with path.open("rb") as f:
        head = f.read(8)
    magic_ok = {".pdf": head.startswith(PDF_MAGIC), ".png": head.startswith(PNG_MAGIC)}.get(suffix, head.startswith(JPEG_MAGIC))
    if not magic_ok:
        raise ImportError_(f"{path.name}: the contents don't match the {suffix} extension. The file may be damaged.")
    return suffix


def open_pdf(path: Path):
    import pypdfium2 as pdfium
    try:
        return pdfium.PdfDocument(str(path))
    except pdfium.PdfiumError as e:
        if "password" in str(e).lower():
            raise ImportError_(f"{path.name}: the PDF is password-protected. Remove the password, then import it again.") from e
        raise ImportError_(f"{path.name}: the PDF could not be opened. It may be damaged. ({e})") from e


def pdf_page_texts(path: Path) -> list[str]:
    doc = open_pdf(path)
    try:
        if len(doc) > MAX_PAGES:
            raise ImportError_(f"{path.name}: the PDF has {len(doc)} pages; the limit is {MAX_PAGES}.")
        texts = []
        for i in range(len(doc)):
            page = doc[i]
            texts.append(page.get_textpage().get_text_bounded().replace("\r\n", "\n").strip())
        return texts
    finally:
        doc.close()


def png_bytes(width: int, height: int, channels: int, rows) -> bytes:
    """Minimal PNG encoder for 8-bit RGB or RGBA rows."""
    def chunk(kind: bytes, data: bytes) -> bytes:
        return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data) & 0xFFFFFFFF)
    raw = b"".join(b"\0" + bytes(r) for r in rows)
    header = struct.pack(">IIBBBBB", width, height, 8, {3: 2, 4: 6}[channels], 0, 0, 0)
    return PNG_MAGIC + chunk(b"IHDR", header) + chunk(b"IDAT", zlib.compress(raw, 6)) + chunk(b"IEND", b"")


def render_pdf_page(path: Path, page_no: int, scale: float) -> bytes:
    doc = open_pdf(path)
    try:
        if not 1 <= page_no <= len(doc):
            raise ValueError("No such page.")
        bmp = doc[page_no - 1].render(scale=scale, rev_byteorder=True)  # RGB(A) byte order
        w, h, stride, n = bmp.width, bmp.height, bmp.stride, bmp.n_channels
        buf = memoryview(bytes(bmp.buffer))
        return png_bytes(w, h, n, (buf[y * stride: y * stride + w * n] for y in range(h)))
    finally:
        doc.close()


def chunk_text(text: str, size: int = CHUNK_CHARS) -> list[str]:
    """Split page text into passages of about `size` characters at paragraph or word breaks."""
    out, cur = [], ""
    for para in re.split(r"\n\s*\n|\n", text):
        para = para.strip()
        while len(para) > size:
            cut = para.rfind(" ", 0, size)
            cut = cut if cut > size // 2 else size
            if cur:
                out.append(cur)
                cur = ""
            out.append(para[:cut].strip())
            para = para[cut:].strip()
        if not para:
            continue
        if cur and len(cur) + len(para) + 1 > size:
            out.append(cur)
            cur = para
        else:
            cur = f"{cur}\n{para}" if cur else para
    if cur:
        out.append(cur)
    return out


def search_terms(text: str) -> list[str]:
    seen, out = set(), []
    for w in re.findall(r"\w+", (text or "").lower()):
        if len(w) > 2 and w not in STOPWORDS and w not in seen:
            seen.add(w)
            out.append(w)
    return out[:30]


def fts_or(terms: list[str]) -> str:
    return " OR ".join(f'"{t}"' for t in terms)


def store_file(data_dir: Path, src: Path, sha: str, suffix: str) -> str:
    name = f"{sha}{suffix}"
    dest = library_dir(data_dir) / name
    if not dest.exists():
        tmp = dest.with_suffix(dest.suffix + ".part")
        shutil.copyfile(src, tmp)
        tmp.replace(dest)
    return name


def stored_path(data_dir: Path, file_name: str) -> Path:
    if not re.fullmatch(r"[0-9a-f]{64}\.(pdf|png|jpg|jpeg)", file_name):
        raise ValueError("Invalid stored file name.")
    return library_dir(data_dir) / file_name


def page_image(data_dir: Path, doc: dict, page_no: int, scale: float = 1.6) -> dict:
    path = stored_path(data_dir, doc["file_name"])
    if doc["kind"] == "image":
        if page_no != 1:
            raise ValueError("No such page.")
        data, mime = path.read_bytes(), MIME[path.suffix]
    else:
        data, mime = render_pdf_page(path, page_no, max(0.5, min(float(scale), 4.0))), "image/png"
    return {"mime": mime, "image": base64.b64encode(data).decode()}
