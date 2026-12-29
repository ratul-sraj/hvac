# PDF window hints

Download the pinned public URLs in cases.json to an external folder using the
listed filenames. Run `node tests/window-benchmark/run.mjs /path/to/folder`.
The runner checks each digest before extracting page 1 with PDF.js. Keep the
drawings outside Git.

These are regression cases with manually supplied axis-aligned test outlines
and approximate scales. The ring follows selected wall faces and can close
across a building to isolate a test area. Each reference is an edge index and
an interval in PDF points along that edge's varying axis. Count a continuous
blue run once when its interval overlaps a reference on the same edge at
intersection over union of at least 0.5. Require no misses or extra runs.

Five cases cover two scheduled residential plans (82 and 84),
two CAD plans (5 and 11), and a schematic with no visible windows (14).
They informed development. The additional case (81) checks five openings in the
bedroom wing after the detector was frozen. It shares a repository with
82 and 84. These small examples test location only. They do not establish
general accuracy, automatic perimeter extraction, glass type, height, area,
or the reliability of raster scans. Check vents and doors manually.
