# Room boundary regression set

The 89 layouts come from the public [FloorplanTransformation annotations](https://github.com/art-programmer/FloorplanTransformation/tree/929e7a309e300fbf1d8c77fb2277e5744cdca43e/data/floorplan_representation)
by Liu et al., Raster-to-Vector (ICCV 2017). Only paths, SHA-256 digests and measurements
are stored here. Original LIFULL images are unavailable. These layouts were used in previous
detector evaluation. Treat them as regression cases, never a fresh holdout.

From the repository root with Node 22, npm ci, Python 3.12 and a local checkout of
that repository at the linked commit, run the following in a Python virtual environment.

    python -m pip install numpy==2.3.5 scipy==1.17.0 pillow==13.0.0
    python tests/room-benchmark/render.py /path/to/FloorplanTransformation .cache/layouts
    node tests/room-benchmark/scorer.mjs
    node tests/room-benchmark/run.mjs .cache/layouts

The renderer uses axis-aligned walls, 490 pixels across the drawing and 25 pixels of margin.
References are connected enclosed spaces before opening doors, excluding exterior and
components up to 0.1% of the canvas. Odd cases have thin door markers. Even cases have
open gaps except at wide doors. Every third case adds text. The resulting interiors can
include closets and shafts. They have not been individually verified as HVAC rooms.

The production unlabelled two-scan path receives only the challenge raster. Matches are
greedy by descending intersection over union, one proposal per reference at 0.50 or higher.
Strong matches reach 0.80. Close areas differ by at most 10% among matched rooms.
Possible merges cover more than half of each of at least two interiors. A perfect page
has no misses or extras at the matching threshold. Timing covers detection and combination
only and is informational. Scores exclude PDF parsing, text recognition, scale and HVAC loads.

The initial baseline uses detector ad4a4f3. Any per-page count change fails the check,
including improvements. Inspect both images for each changed ID and check for newly
merged rooms before accepting a revision. To generate a candidate without overwriting
the baseline, append `--csv > .cache/candidate.csv` to the final command.

The renderer also produces a paired variant. Run the same command with `--alternate`
to check alternate.csv. Only the door-marker parity changes. Openings wider than 65 pixels
always have markers. Compare odd baseline plus even alternate rows (all markers) with
even baseline plus odd alternate rows (gaps). Each group contains the same 89 layouts.
The two renderings are paired measurements and must never be counted as 178 independent plans.

The first doorway repair revision changed only gap cases 1192 and 1276.
It recovered three and one additional matches respectively, removed one
possible merge on 1276 and left the extra proposal count unchanged.
All 89 alternate rows stayed identical. The original CSV is available at
commit 1abe86e for comparison.

Append `--envelope` to either non-CSV run to check exterior candidates against
the room masks. The diagnostic uses the first ring of each proposal and treats
each pixel as one PDF point at 1:100. It weights by candidate length. A sample
agrees when the mask contains a room four pixels inward and no room along the
outward ray starting five pixels away. This measures agreement with a silhouette
proxy only. The masks cannot verify windows, shared walls, true exposure, scale
or solar gains. Missing rooms and courtyards need manual review.
