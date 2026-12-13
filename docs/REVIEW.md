LoadLens 2.0 · Local review build 2

Open http://127.0.0.1:4182/app.html while the preview is running.
To restart, extract the ZIP, open the extracted folder and run Start-LoadLens.cmd on Windows. Alternatively use node tools/preview.mjs 4182 and open the address above. Node.js 22 is recommended. If the port is occupied, use the existing preview or specify a different port. Browser drafts belong to one origin, including its port.

Explore the eight-room office sample or upload a PDF. In Overview select a mapped room. Review rooms and check the design basis before using the totals or exports. Projects saves named versions locally with the drawing. Download JSON to preserve inputs elsewhere. The PDF stays separate from the JSON. Use sample data for testing.

The preview serves local assets and uses browser parsing. Estimates need professional verification. The hourly model is an instantaneous cross-check with fixed occupancy. DXF import accepts simple straight closed polylines only. RevitRooms.py is an optional untested Dynamo Python 3 exporter. Reviewer handoff uses JSON. For team comments, open the same saved review copy in desktop Chrome or Edge and choose a dedicated synced directory under Projects. Use Refresh to receive new comments. Your provider controls sharing and retention. Reconnect after leaving Projects. See docs/CAD.md and docs/ENGINEERING.md for supported formats and calculation checks. Working-copy linking depends on browser support and requires a new file.

See docs/SAMPLE-CREDITS.md for the sample plan licences. Nothing in this package publishes to GitHub or AWS.
