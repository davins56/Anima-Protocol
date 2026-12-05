"""Build one rigged MakeHuman character headless and export a GLB."""
import sys, json, os, traceback
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import boot  # registers MPFB
import bpy
from mpfb.services.humanservice import HumanService
from mpfb.services.targetservice import TargetService

A = os.path.join(os.environ["MPFB_HOME"], "data")
cfg = json.loads(sys.argv[1]) if len(sys.argv) > 1 else {}
rig_name = cfg.get("rig", "cmu_mb")
out = cfg.get("out", "human.glb")

bpy.ops.wm.read_factory_settings(use_empty=True)
macro = TargetService.get_default_macro_info_dict()
macro.update(cfg.get("macro", {"gender": 0.0, "age": 0.5, "muscle": 0.5, "weight": 0.45, "height": 0.55}))
if "race" in cfg: macro["race"] = cfg["race"]

body = HumanService.create_human(macro_detail_dict=macro)
rig = HumanService.add_builtin_rig(body, rig_name)
HumanService.set_character_skin(f"{A}/skins/{cfg.get('skin','young_caucasian_female')}/{cfg.get('skin','young_caucasian_female')}.mhmat", body, skin_type="GAMEENGINE")

def clo(kind, folder, name=None):
    name = name or folder
    p = f"{A}/{kind.lower()}/{folder}/{name}.mhclo"
    if not os.path.exists(p):
        print("MISSING", p); return None
    return HumanService.add_mhclo_asset(p, body, asset_type=kind, subdiv_levels=0, material_type="GAMEENGINE")

clo("Eyes", "low-poly")
clo("Eyebrows", cfg.get("eyebrows", "eyebrow001"))
clo("Eyelashes", "eyelashes01")
# One hair or several ("hairs": every style the runtime can switch between;
# each lands as its own mesh "Human.<folder>", the app shows one at a time).
hairs = list(cfg.get("hairs") or [])
if cfg.get("hair") and cfg["hair"] not in hairs: hairs.insert(0, cfg["hair"])
for h in hairs: clo("Hair", h)
for c in cfg.get("clothes", []):
    clo("Clothes", c)

TargetService.bake_targets(body)

# Drop MakeHuman helper geometry (joint cubes, tights/skirt/hair helpers) and
# the mask modifiers that only hid it, so the exported mesh is the skin alone.
import bmesh
helper_groups = {g.index for g in body.vertex_groups if g.name.lower().startswith(("helper", "joint", "mhmask"))}
bm = bmesh.new(); bm.from_mesh(body.data)
deform = bm.verts.layers.deform.active
kill = [v for v in bm.verts if deform and any(k in helper_groups for k in v[deform].keys())]
bmesh.ops.delete(bm, geom=kill, context="VERTS"); bm.to_mesh(body.data); bm.free()
# The remaining MASK modifiers hide skin under clothes; make that permanent.
bpy.context.view_layer.objects.active = body
for m in list(body.modifiers):
    if m.type == "MASK":
        print("MASK", m.name, m.vertex_group, m.invert_vertex_group)
        with bpy.context.temp_override(object=body, active_object=body):
            try:
                bpy.ops.object.modifier_apply(modifier=m.name)
            except Exception as e:
                print("APPLY FAIL", m.name, e); body.modifiers.remove(m)

# Report
objs = [o for o in bpy.data.objects]
for o in objs:
    info = o.type
    if o.type == "MESH":
        info += f" verts={len(o.data.vertices)} mods={[m.type for m in o.modifiers]} mats={[m.name for m in o.data.materials if m]}"
    if o.type == "ARMATURE":
        info += f" bones={len(o.data.bones)}"
    print("OBJ", o.name, info)

bpy.ops.export_scene.gltf(filepath=out, export_format="GLB", export_apply=True,
                          export_animations=False, export_morph=False, export_yup=True,
                          export_image_format="AUTO")
print("WROTE", out, os.path.getsize(out))
if rig:
    print("BONES", [b.name for b in rig.data.bones])
