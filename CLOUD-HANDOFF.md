# LoadLens cloud handover

Use branch `codex/loadlens-development`. Main deploys automatically. Keep changes on a development branch until approved. Read AGENTS.md for the application contracts.

## Setup

Use Node 22 and run `npm ci` during environment setup. Run `npm test` and report any skipped suites. The saved-project browser suite requires a local server and Windows Edge. For quick checks run `node tests/test-enclosures.mjs` and `node tests/test-room-recovery.mjs`. Start the app with `npm start`. No AWS credentials or visitor data are needed.

## Checkpoint 24

Room detection work is paused pending user direction. Aim for 100% correct room outlines on varied drawings. Keep proposals out of load totals until reviewed. The Drawings action “Find rooms on page” uses js/boundary-pick.js and js/enclosed-spaces.js. Vector recovery also uses js/autotrace.js and js/boundary-consensus.js. Test both PDF and raster routes. Measure one-to-one matches at IoU >= 0.5, strong overlap >= 0.8, matched area within 10%, misses, unmatched predictions, potential merges and fully matched pages. Never equate a 0.5 match with a correct area.

* Floorplans Diff via https://huggingface.co/datasets/peaceAsh/floorplan-room-segmentation . Rows 0–239 used for development. Rows 240–319 evaluated once after isolated lettering removal. 399 of 834 matched, 435 misses, 205 unmatched proposals, 44 possible merges, 301 matched within 10% area. For future independent tests reserve fresh rows. Save the dataset server rows response and corresponding image files as case{row_idx}.jpg. Run the benchmark from that directory with the rows JSON path.
* CubiCasa5K skv4 via https://huggingface.co/datasets/Tristan12138/cubicasa5k-skv4 . Research evaluation only. Observe dataset terms. Download images.tar and val.jsonl into an external scratch directory. Extract the images there and run `node /path/to/repo/tools/benchmark-enclosures.mjs val.jsonl` from that directory. Set EDGE=1080 to approximate the page rasterization size. Native validation matched 1249/1696 across 318 scans with 1148 unmatched predictions and 60 possible merges. The graph-derived labels use wall centerlines. Keep these metrics separate. The first 60 pages gave 215 native matches vs 193 enlarged, but 20 vs 7 possible merges. Next investigate how to preserve native detail without increasing merges. Freeze changes before evaluating test.jsonl. Compare against the current branch at the same resolution.
* For a PDF run `node tools/benchmark-rooms.mjs sample.pdf@1@100` with the actual page and scale denominator. Printed area mode uses PRINTED=1. Benchmark files and raw logs stay outside Git. Do not publish customer drawings or analytics.
