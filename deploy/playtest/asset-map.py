"""Write the Nginx case-insensitive URL map for a hosted game install."""
import argparse
from pathlib import Path


def generate(root: Path) -> str:
    files = [root / name for name in (
        "rezmap.ltb", "rezmap.lta", "rez_events.ltb", "rez_preload.ltb", "rezalloc_profile.ltb"
    )]
    for name in ("resource", "packmaps"):
        directory = root / name
        if not directory.is_dir():
            raise ValueError(f"Missing {directory}")
        files.extend(sorted(path for path in directory.rglob("*") if path.is_file()))

    lines = ["map_hash_max_size 8192;", "map_hash_bucket_size 256;",
             "map $uri $mxo_asset {", "    default /__unknown_asset__;"]
    seen = set()
    for path in files:
        if not path.is_file() or not path.resolve().is_relative_to(root):
            raise ValueError(f"Invalid asset path: {path}")
        key = "/install/" + path.relative_to(root).as_posix()
        if any(c in key for c in '\r\n"$\\') or key.lower() in seen:
            raise ValueError(f"Unsafe or duplicate asset path: {key}")
        seen.add(key.lower())
        lines.append(f'    "{key}" "{key}";')
    return "\n".join([*lines, "}", ""])


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("install", type=Path)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    args.output.write_text(generate(args.install.resolve()), encoding="utf-8", newline="\n")
