"""Turn verified wall annotations into paired challenge images and reference masks."""
from hashlib import sha256
from pathlib import Path
import sys

import numpy as np
from PIL import Image, ImageDraw
from scipy.ndimage import label


def render(data, number, output, marked):
    rows = [r.split() for r in data.decode().splitlines() if len(r.split()) >= 5]
    points = np.array([row[:4] for row in rows], dtype=float).reshape(-1, 2)
    points -= points.min(0)
    xy = np.rint(points * (490 / points.max())).astype(int) + 25
    entries = [(row[4], p) for row, p in zip(rows, xy.reshape(-1, 4))]
    image = Image.new("L", tuple(xy.max(0) + 25), 255)
    draw = ImageDraw.Draw(image)

    def stroke(segment, value, pad):
        x, y, u, v = segment.tolist()
        if abs(x-u) < abs(y-v):
            x = u = round((x+u)/2)
        else:
            y = v = round((y+v)/2)
        draw.rectangle([min(x,u)-pad, min(y,v)-pad, max(x,u)+pad, max(y,v)+pad], fill=value)

    for kind, segment in entries:
        if kind == "wall":
            stroke(segment, 0, 3)

    # Derive the enclosed interiors before opening doors. Ignore exterior and slivers.
    regions, count = label(np.asarray(image) > 0)
    sizes = np.bincount(regions.ravel())
    keep = np.flatnonzero(sizes > regions.size * .001)
    keep = keep[(keep != 0) & (keep != regions[0, 0])]
    if not len(keep) or count > 255:
        raise ValueError(f"Invalid reference mask for {number}")
    mask = np.where(np.isin(regions, keep), regions, 0).astype("uint8")
    Image.fromarray(mask).save(output / f"r{number}.png")

    for kind, segment in entries:
        if kind == "door":
            stroke(segment, 255, 4)
            if marked or max(abs(segment[:2]-segment[2:])) > 65:
                stroke(segment, 115, 0)
    if number % 3 == 0:
        for kind, segment in entries:
            if kind not in ("wall", "door"):
                draw.text(tuple(segment[:2]), kind[:4], fill=60)
    image.save(output / f"p{number}.png")


source, output = map(Path, sys.argv[1:])
alternate = output / "alternate"
alternate.mkdir(parents=True, exist_ok=True)
for line in Path(__file__).with_name("layouts.tsv").read_text().splitlines():
    number, digest, path = line.split("\t")
    data = (source / path).read_bytes().replace(b"\r\n", b"\n")
    if sha256(data).hexdigest() != digest:
        raise ValueError(f"Unexpected annotation contents for {path}")
    render(data, int(number), output, int(number) % 2 == 1)
    render(data, int(number), alternate, int(number) % 2 == 0)
