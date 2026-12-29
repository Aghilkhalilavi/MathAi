"""Optional local math OCR worker. Reads one base64 image from stdin."""
import base64
import contextlib
import io
import json
import sys


def main():
    engine = sys.argv[1]
    raw = sys.stdin.buffer.read(8 * 1024 * 1024 + 1)
    if len(raw) > 8 * 1024 * 1024:
        raise ValueError("Image too large")
    with contextlib.redirect_stdout(sys.stderr):
        from PIL import Image, ImageOps

        with Image.open(io.BytesIO(base64.b64decode(raw, validate=True))) as source:
            if source.width * source.height > 16_000_000:
                raise ValueError("Image dimensions too large")
            image = ImageOps.exif_transpose(source).convert("RGB")
        if engine == "pix2text":
            from pix2text import Pix2Text

            model = Pix2Text.from_config(enable_table=False, device="cpu")
            text = model.recognize_text_formula(image, resized_shape=768, return_text=True)
        elif engine == "pix2tex":
            from pix2tex.cli import LatexOCR

            formula = LatexOCR()(image).strip()
            text = r"\(" + formula + r"\)" if formula else ""
        else:
            raise ValueError("Unknown OCR engine")
    print(json.dumps({"text": text.strip(), "pageCount": 1}))


if __name__ == "__main__":
    main()
