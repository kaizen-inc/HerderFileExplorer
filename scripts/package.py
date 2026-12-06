"""Build the public ZIP, then verify that its installer works from an extraction."""
import hashlib
import json
import os
import re
import shutil
import subprocess
import tempfile
import zipfile
from pathlib import Path

version = Path("VERSION").read_text().strip()
if not re.fullmatch(r"(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)", version):
    raise SystemExit("Invalid VERSION")
out = Path(".dist")
out.mkdir(exist_ok=True)
name = f"herdr-file-explorer-v{version}"
archive = out / f"{name}.zip"
paths = [Path(f) for f in ("LICENSE", "LICENSE-Lucide.txt", "README.md", "RECIPE.md", "VERSION", "install.sh", "preview.png", "scripts/setup.mjs")]
paths += sorted(p for p in Path("mods").rglob("*") if p.is_file() and p.suffix in {".js", ".json", ".svg"})
with zipfile.ZipFile(archive, "w", zipfile.ZIP_DEFLATED) as bundle:
    for path in paths:
        bundle.writestr(f"{name}/{path.as_posix()}", path.read_bytes())
digest = hashlib.sha256(archive.read_bytes()).hexdigest()
archive.with_suffix(".zip.sha256").write_text(f"{digest}  {archive.name}\n", encoding="ascii")

with tempfile.TemporaryDirectory() as temp:
    home = Path(temp) / "app"
    (home / "layouts").mkdir(parents=True)
    (home / "layouts" / "mine.json").write_text(json.dumps({"id": "root", "type": "row", "children": [
        {"id": "work-body", "type": "row", "children": [{"id": "main", "type": "block", "content": {"tab": "active"}}]}]}))
    (home / "shared.json").write_text(json.dumps({"layout": "mine"}))
    with zipfile.ZipFile(archive) as bundle:
        bundle.extractall(temp)
    bash = Path(shutil.which("bash") or "bash")
    # Git for Windows' native launcher preserves argv and environment from Python.
    if os.name == "nt" and bash.parent.parent.name.lower() == "usr":
        bash = bash.parents[2] / "bin/bash.exe"
    subprocess.run([str(bash), "install.sh"], cwd=Path(temp) / name,
                   env={**os.environ, "HERDR_APP_HOME": home.as_posix()}, check=True)
    mod = home / "mods/file-explorer"
    for f in ("main.js", "model.js", "mod.json", "icons/folder.svg", "icons/LICENSE-Lucide.txt"):
        assert (mod / f).is_file(), f
    assert "file-explorer" in (home / "layouts/mine.json").read_text()

print(archive)
