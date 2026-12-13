# CAD and Revit exchange

## DXF import

LoadLens Preview reads ASCII DXF files up to 8 MB. It recognizes closed, straight 2D `LWPOLYLINE` and legacy `POLYLINE`/`VERTEX` boundaries in the model space. Choose the room layer, drawing units, and north direction, then review the preview. Imported spaces start excluded so they do not affect the load until checked.

Bulged/curved segments, 3D and mesh polylines, nonzero elevations or widths, paper-space entities, blocks, circles, hatches, holes, and open boundaries are skipped or unsupported. The importer treats each eligible boundary as an individual room; it does not infer spaces from wall lines or resolve overlaps. Confirm areas, layer selection, and orientation before including rooms. Unit conversion is explicit and is not inferred from DXF metadata.

## Revit room schedule

For a schedule exchange, export a Revit room schedule as CSV, TSV, or XLSX and import it in LoadLens. Include `Room Name`, `Room Number`, `Level`, and `Area (m2)`; `Height (m)` is optional. The schedule reader also accepts common Revit labels such as Room, Number, Name, Area, and Level, and recognizes area units when they appear in the header or cell.

`RevitRooms.py` is an optional Dynamo Python 3 node for Revit. Connect a new CSV destination path to `IN[0]` and the exact phase name to `IN[1]`. It exports placed rooms with positive area in that phase, preserving room names and numbers, and converts square feet and feet to square metres and metres. The file is opened in exclusive-create mode, so select a path that does not already exist. It reads the model and writes a schedule; it does not create or modify Revit elements.

The exporter assumes Revit's internal length and area units are feet and square feet. It has not been executed against a live Revit model in this preview; validate the output against a small project schedule before relying on it for a deliverable. Room schedules do not provide window area, façade orientation, exposed wall, or roof exposure, so those load inputs still need review in LoadLens.
