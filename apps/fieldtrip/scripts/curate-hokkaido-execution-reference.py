#!/usr/bin/env python3
"""Create a small, provenance-preserving source slice from a V16.71 ZIP."""

from __future__ import annotations

import argparse
import csv
import hashlib
import io
import json
import sys
from collections import Counter
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo

SELECTED_FILES = {
    "README_V16_71.md": set(),
    "booking_action71.csv": {"slot_id", "date", "window", "target", "deadline", "source", "state"},
    "route_query_queue71.csv": {"day", "row", "activity", "planned_mode", "origin", "destination", "v1671_fact", "v1671_source", "v1671_geometry"},
    "route_endpoints69.csv": {"id", "origin", "destination", "origin_lat", "origin_lon", "dest_lat", "dest_lon", "quality", "origin_source", "destination_source"},
}
MANIFEST_NAME = "V16_71_SOURCE_MANIFEST.json"
MAX_ENTRY_BYTES = 5_000_000
MAX_TOTAL_BYTES = 20_000_000
MAX_ROWS = 2_000


def sha256(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def file_sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def validate_csv(name: str, content: bytes, required_headers: set[str]) -> int:
    if not required_headers:
        return 0
    try:
        reader = csv.DictReader(io.StringIO(content.decode("utf-8-sig", errors="strict")))
        raw_headers = reader.fieldnames or []
        headers = set(raw_headers)
        if len(headers) != len(raw_headers) or any(not field.strip() for field in raw_headers):
            raise ValueError(f"{name} has duplicate or empty column names.")
        if not required_headers <= headers:
            raise ValueError(f"{name} is missing required columns.")
        count = 0
        for _row in reader:
            count += 1
            if count > MAX_ROWS:
                raise ValueError(f"{name} contains too many rows.")
        if count == 0:
            raise ValueError(f"{name} has no data rows.")
        return count
    except (UnicodeDecodeError, csv.Error) as error:
        raise ValueError(f"{name} is not a readable UTF-8 CSV.") from error


def read_entry_limited(archive: ZipFile, info: ZipInfo) -> bytes:
    if info.file_size > MAX_ENTRY_BYTES:
        raise ValueError(f"{info.filename} exceeds the 5 MB source-entry limit")
    content = bytearray()
    with archive.open(info) as stream:
        while chunk := stream.read(64 * 1024):
            if len(content) + len(chunk) > MAX_ENTRY_BYTES:
                raise ValueError(f"{info.filename} expands beyond the 5 MB source-entry limit")
            content.extend(chunk)
    return bytes(content)


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source_zip", type=Path, help="Original owner-supplied V16.71 execution-release ZIP")
    parser.add_argument("output_zip", type=Path, help="Private output ZIP to attach in Fieldtrip")
    args = parser.parse_args()

    source = args.source_zip.expanduser().resolve()
    output = args.output_zip.expanduser().resolve()
    if not source.is_file():
        parser.error("source ZIP does not exist")
    if source == output:
        parser.error("output path must differ from the source ZIP")
    if output.exists():
        parser.error("output already exists; remove it or choose another path")

    try:
        with ZipFile(source) as archive:
            names = archive.namelist()
            duplicates = {name for name, count in Counter(names).items() if count > 1}
            if duplicates:
                raise ValueError("source ZIP contains duplicate entry names")

            contents: dict[str, bytes] = {}
            for name, required_headers in SELECTED_FILES.items():
                info = archive.getinfo(name)
                content = read_entry_limited(archive, info)
                if len(content) != info.file_size:
                    raise ValueError(f"{name} has an incomplete source read")
                row_count = validate_csv(name, content, required_headers)
                contents[name] = content
                if row_count:
                    print(f"validated {name}: {row_count} rows")

        selected_total = sum(map(len, contents.values()))
        if selected_total > MAX_TOTAL_BYTES:
            raise ValueError("selected source entries exceed the 20 MB attachment limit")

        manifest = {
            "sourceArchive": source.name,
            "sourceArchiveBytes": source.stat().st_size,
            "sourceArchiveSha256": file_sha256(source),
            "selection": "Release README, booking-action rows, route-query rows, and route-endpoint source coordinates. Original values remain source-only; no itinerary, reservation, place pin, or route geometry is merged.",
            "selectedFiles": [
                {"file": name, "bytes": len(contents[name]), "sha256": sha256(contents[name])}
                for name in SELECTED_FILES
            ],
        }
        contents[MANIFEST_NAME] = (json.dumps(manifest, ensure_ascii=False, indent=2) + "\n").encode()
        output.parent.mkdir(parents=True, exist_ok=True)
        with ZipFile(output, "x", ZIP_DEFLATED, compresslevel=6) as archive:
            for name, content in contents.items():
                archive.writestr(name, content)

        print(f"created private Fieldtrip source slice: {output.name}")
        print(f"original archive bytes: {source.stat().st_size}; SHA-256: {manifest['sourceArchiveSha256']}")
        print(f"source slice bytes: {output.stat().st_size}; SHA-256: {file_sha256(output)}")
        print("Attach this ZIP with More → Current trip → Add source file. The plan remains unchanged.")
        return 0
    except (KeyError, OSError, ValueError) as error:
        print(f"source slice not created: {error}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
