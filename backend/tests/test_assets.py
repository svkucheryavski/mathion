from mathion.assets import sanitize_filename, validate_extension, get_mime_type


def test_sanitize_lowercase():
    assert sanitize_filename("MyFile.PDF") == "myfile.pdf"


def test_sanitize_spaces_to_hyphens():
    assert sanitize_filename("my file name.png") == "my-file-name.png"


def test_sanitize_special_chars_removed():
    assert sanitize_filename("hello@world#1.jpg") == "helloworld1.jpg"


def test_sanitize_unicode_normalized():
    assert sanitize_filename("cafe\u0301.pdf") == "cafe.pdf"


def test_sanitize_multiple_hyphens_collapsed():
    assert sanitize_filename("a---b.png") == "a-b.png"


def test_sanitize_leading_trailing_hyphens_stripped():
    assert sanitize_filename("-test-.pdf") == "test.pdf"


def test_sanitize_underscores_to_hyphens():
    assert sanitize_filename("my_file_name.png") == "my-file-name.png"


def test_sanitize_empty_base_uses_fallback():
    assert sanitize_filename("!!!.png") == "file.png"


def test_sanitize_no_extension():
    assert sanitize_filename("README") == "readme"


def test_validate_extension_allowed():
    assert validate_extension("diagram.png") == "png"
    assert validate_extension("slides.PDF") == "pdf"
    assert validate_extension("data.csv") == "csv"
    assert validate_extension("app.js") == "js"
    assert validate_extension("analysis.r") == "r"
    assert validate_extension("script.py") == "py"
    assert validate_extension("code.m") == "m"


def test_validate_extension_blocked():
    assert validate_extension("hack.svg") is None
    assert validate_extension("virus.exe") is None
    assert validate_extension("page.html") is None
    assert validate_extension("noext") is None


def test_get_mime_type():
    assert get_mime_type("png") == "image/png"
    assert get_mime_type("jpg") == "image/jpeg"
    assert get_mime_type("pdf") == "application/pdf"
    assert get_mime_type("js") == "application/javascript"
    assert get_mime_type("unknown") == "application/octet-stream"


def test_looks_like_pdf():
    from mathion.assets import looks_like_pdf
    assert looks_like_pdf(b"%PDF-1.4 stuff") is True
    assert looks_like_pdf(b"%PDF") is False        # 4 bytes, no hyphen
    assert looks_like_pdf(b"MZ\x90\x00") is False
    assert looks_like_pdf(b"") is False
    assert looks_like_pdf(b"%PD") is False


def test_sanitize_cap_trims_dash():
    assert sanitize_filename("a" * 250 + "-b.png") == "a" * 250 + ".png"


def test_sanitize_is_idempotent():
    import random
    rng = random.Random(20261124)
    names = ["a" * 250 + "-b.png", "x." + "e" * 254, "ß" * 300 + ".png", "é-" * 130 + ".png"]
    for _ in range(500):
        size = rng.randint(245, 300)
        base = [rng.choice("ab-") for _ in range(size)]
        base[rng.randint(240, min(size, 252) - 1)] = "-"   # a dash near the cut
        for _ in range(rng.randint(0, 3)):
            base[rng.randrange(size)] = rng.choice(" .")
        names.append("".join(base) + rng.choice([".png", ".pdf", ""]))
    for name in names:
        once = sanitize_filename(name)
        assert sanitize_filename(once) == once, name


NEW_TYPES = {
    "ipynb": "application/x-ipynb+json", "txt": "text/plain", "md": "text/markdown",
    "json": "application/json", "zip": "application/zip", "doc": "application/msword",
    "docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    "odt": "application/vnd.oasis.opendocument.text",
    "ods": "application/vnd.oasis.opendocument.spreadsheet",
    "odp": "application/vnd.oasis.opendocument.presentation",
    "rmd": "text/plain", "qmd": "text/plain", "tex": "text/plain", "bib": "text/plain",
    "mat": "application/octet-stream",
}


def test_new_teaching_types_allowed_with_their_mime():
    for ext, mime in NEW_TYPES.items():
        assert validate_extension(f"x.{ext.upper()}") == ext
        assert get_mime_type(ext) == mime
