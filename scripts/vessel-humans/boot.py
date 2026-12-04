"""Load the MPFB2 add-on inside Blender-as-a-Python-module (pip `bpy`), headless.

Env:
  MPFB_SRC   path to mpfb2/src/mpfb (git clone of makehumancommunity/mpfb2)
  MPFB_HOME  writable MPFB user home; its data/ holds the CC0 MakeHuman system
             assets (skins, eyes, eyebrows, eyelashes, hair, clothes, ...)
"""
import os
import sys

import bpy  # must come first: it puts addon_utils on sys.path
import addon_utils  # noqa: E402

MPFB_SRC = os.environ["MPFB_SRC"]
MPFB_HOME = os.environ["MPFB_HOME"]

# MPFB asks Blender for its extension user dir; a legacy add-on has none.
bpy.utils.extension_path_user = lambda pkg, path="", create=False: MPFB_HOME

addons = bpy.utils.user_resource("SCRIPTS", path="addons", create=True)
link = os.path.join(addons, "mpfb")
if not os.path.exists(link):
    os.symlink(MPFB_SRC, link)
if addons not in sys.path:
    sys.path.append(addons)
if addon_utils.enable("mpfb", default_set=True, handle_error=lambda e: print("MPFB enable error:", e)) is None:
    raise SystemExit("MPFB did not load")
