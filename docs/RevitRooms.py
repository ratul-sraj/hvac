# Optional Dynamo Python 3 node inside Revit. Read-only model access.
# IN[0] = new .csv destination path. IN[1] = exact project phase name.
# CSV columns match the LoadLens schedule importer. Area and height use SI units.
import clr
import csv
import os
clr.AddReference("RevitAPI")
clr.AddReference("RevitServices")
from Autodesk.Revit.DB import BuiltInCategory, BuiltInParameter, FilteredElementCollector
from RevitServices.Persistence import DocumentManager

doc = DocumentManager.Instance.CurrentDBDocument
destination = os.path.abspath(str(IN[0]))
phase = str(IN[1]).strip()
if not destination.lower().endswith(".csv") or not phase:
    raise ValueError("Choose a new CSV path and a Revit phase name.")

items = FilteredElementCollector(doc).OfCategory(BuiltInCategory.OST_Rooms).WhereElementIsNotElementType()
records = []
for room in items:
    if room.Area <= 0:
        continue
    phase_param = room.get_Parameter(BuiltInParameter.ROOM_PHASE_ID)
    phase_element = doc.GetElement(phase_param.AsElementId()) if phase_param else None
    if not phase_element or phase_element.Name != phase:
        continue
    level = doc.GetElement(room.LevelId)
    # Room.Name and Number retain the model's actual text so the receiving schedule
    # parser sees the same values (formula escaping changes room names on import).
    records.append([room.Name, room.Number, level.Name if level else "",
                    round(room.Area * 0.09290304, 3),
                    round(room.UnboundedHeight * 0.3048, 3)])
if not records:
    raise ValueError("No enclosed rooms matched that phase. No file was created.")
with open(destination, "x", encoding="utf-8-sig", newline="") as f:
    writer = csv.writer(f)
    writer.writerow(["Room Name", "Room Number", "Level", "Area (m2)", "Height (m)"])
    writer.writerows(records)
OUT = (destination, len(records))

