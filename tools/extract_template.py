"""Remove the sample record from the supplied one-page InDesign reference."""

from argparse import ArgumentParser
from io import BytesIO
from pathlib import Path

import fitz
from pypdf import PdfWriter
from pypdf.generic import ContentStream, DecodedStreamObject, NameObject


def extract(source: Path, output: Path) -> None:
    writer = PdfWriter(clone_from=str(source))
    if len(writer.pages) != 1:
        raise ValueError("Expected the one-page PIBM design reference.")

    page = writer.pages[0]
    content = page.get_contents()
    resources = page["/Resources"]["/XObject"]
    artwork = resources["/Fm0"]
    backdrop = ContentStream(artwork, writer)

    # These are the identified drawing operations in the approved reference.
    # Verify their types and counts before deleting any sample content.
    page_text = {29, 30, 32, 35, 38, 40, 67, 77, 82, 87, 89, 91}
    artwork_text = {6164, 6166, 6168, 6174}
    image_ops = {12: "/Im0", 46: "/Im1"}
    text_operators = {b"Tj", b"TJ"}
    if (
        len(content.operations) != 107
        or len(backdrop.operations) != 6176
        or any(content.operations[i][1] not in text_operators for i in page_text)
        or any(backdrop.operations[i][1] not in text_operators for i in artwork_text)
        or any(content.operations[i][1] != b"Do" or str(content.operations[i][0][0]) != key
               for i, key in image_ops.items())
        or any(resources[key]["/Subtype"] != "/Image" for key in image_ops.values())
    ):
        raise ValueError("The reference layout changed. Identify its variable objects before extracting a new template.")

    content.operations = [op for i, op in enumerate(content.operations) if i not in page_text and i not in image_ops]
    page.replace_contents(content)
    for key in image_ops.values():
        del resources[NameObject(key)]

    backdrop.operations = [op for i, op in enumerate(backdrop.operations) if i not in artwork_text]
    replacement = DecodedStreamObject()
    replacement.update({k: v for k, v in artwork.items() if str(k) not in ("/Filter", "/DecodeParms", "/Length")})
    replacement.set_data(backdrop.get_data())
    resources[NameObject("/Fm0")] = writer._add_object(replacement.flate_encode())

    buf = BytesIO()
    writer.write(buf)
    with fitz.open(stream=buf.getvalue(), filetype="pdf") as doc:
        doc.set_metadata({"title": "PIBM placement page template"})
        doc.save(output, garbage=4, deflate=True)


if __name__ == "__main__":
    parser = ArgumentParser()
    parser.add_argument("source", type=Path)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    extract(args.source, args.output)
