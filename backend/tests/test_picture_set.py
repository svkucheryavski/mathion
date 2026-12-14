"""The server's picture reader on the set the browser's reader is tested on too."""
import json
from pathlib import Path

from mathion.image_size import Picture, file_image_size, file_picture_info, picture_info

SET = Path(__file__).parent / "fixtures" / "pictures"


def test_server_reader_matches_the_shared_set():
    expected = json.loads((SET / "expected.json").read_text("utf-8"))
    assert len(expected) == 59
    for name, want in expected.items():
        got = picture_info((SET / name).read_bytes())
        assert (None if got is None else [got.width, got.height, got.rotated]) == want, name


def test_file_reader_and_old_pair_agree():
    assert file_picture_info(str(SET / "exif-6-mm.jpg")) == Picture(1656, 451, True)
    assert file_image_size(str(SET / "exif-6-mm.jpg")) == (1656, 451)
    assert file_picture_info(str(SET / "missing.png")) is None
