# The GetWreckedAds logo as a 3D scene: a pop-up window that lost the fight.
#
#   blender -b --factory-startup --python tools/logo/scene.py -- [cut ...]
#
# Cuts: big (with stars), medium, small, off, off-small. Each one is written to
# .build/logo-masters/<cut>.png; tools/logo/icons.py turns those into the icon sizes.
#
# Needs Blender 5.2 and the studio light "studio_small_08" (1k .hdr, CC0) from
# https://polyhaven.com/a/studio_small_08, with LOGO_HDRI set to its path.
# LOGO_CPU=1 draws on the processor at idle priority instead of on the graphics card;
# LOGO_CORES can then limit it to some cores (a mask such as 0x0FFF0000).
#
# The camera looks along +Y, X is right, Z is up. Flat shapes are drawn in (x, z) and
# get their depth in Y.
import math
import os
import sys

import bmesh
import bpy
from mathutils import Matrix, Vector

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
OUT = os.path.join(ROOT, ".build", "logo-masters")
CPU = os.environ.get("LOGO_CPU") == "1"
if CPU and os.name == "nt":
    import ctypes
    k32 = ctypes.windll.kernel32
    k32.GetCurrentProcess.restype = ctypes.c_void_p
    me = ctypes.c_void_p(k32.GetCurrentProcess())
    k32.SetPriorityClass(me, 0x40)  # idle
    if os.environ.get("LOGO_CORES"):
        k32.SetProcessAffinityMask(me, ctypes.c_size_t(int(os.environ["LOGO_CORES"], 0)))


# ------------------------------------------------------------------ stage
def colour(h):
    c = [int(h[i:i + 2], 16) / 255 for i in (1, 3, 5)]
    return tuple(x / 12.92 if x <= 0.04045 else ((x + 0.055) / 1.055) ** 2.4 for x in c)


def stage(size, samples, view, view_z, cam_dir, lens=60, env=0.70, env_turn=2.6):
    bpy.ops.wm.read_factory_settings(use_empty=True)
    sc = bpy.context.scene
    sc.render.engine = "CYCLES"
    if CPU:
        sc.cycles.device = "CPU"
        sc.render.threads_mode = "FIXED"
        sc.render.threads = 12
    else:
        prefs = bpy.context.preferences.addons["cycles"].preferences
        prefs.compute_device_type = "OPTIX"
        prefs.get_devices()
        for d in prefs.devices:
            d.use = d.type != "CPU"
        sc.cycles.device = "GPU"
    sc.cycles.samples = samples
    sc.cycles.use_adaptive_sampling = True
    sc.cycles.adaptive_threshold = 0.03
    sc.cycles.use_denoising = True
    sc.cycles.denoiser = "OPENIMAGEDENOISE"
    sc.cycles.denoising_use_gpu = not CPU
    sc.cycles.max_bounces = 8
    sc.render.resolution_x = sc.render.resolution_y = size
    sc.render.film_transparent = True
    sc.render.image_settings.file_format = "PNG"
    sc.render.image_settings.color_mode = "RGBA"
    sc.view_settings.view_transform = "Khronos PBR Neutral"  # keeps the colours as picked

    world = sc.world = bpy.data.worlds.new("studio")
    world.use_nodes = True
    N, L = world.node_tree.nodes, world.node_tree.links
    bg = N.get("Background") or N.new("ShaderNodeBackground")
    out = N.get("World Output") or N.new("ShaderNodeOutputWorld")
    where, turn, photo = N.new("ShaderNodeTexCoord"), N.new("ShaderNodeMapping"), N.new("ShaderNodeTexEnvironment")
    turn.inputs["Rotation"].default_value = (0, 0, env_turn)
    photo.image = bpy.data.images.load(os.environ["LOGO_HDRI"])
    L.new(where.outputs["Generated"], turn.inputs[0])
    L.new(turn.outputs[0], photo.inputs[0])
    L.new(photo.outputs[0], bg.inputs[0])
    L.new(bg.outputs[0], out.inputs[0])
    bg.inputs["Strength"].default_value = env

    cam = bpy.data.objects.new("cam", bpy.data.cameras.new("cam"))
    sc.collection.objects.link(cam)
    cam.data.lens = lens
    d = Vector(cam_dir).normalized()
    cam.location = Vector((0, 0, view_z)) + d * (view / 2 / (18 / lens))
    cam.rotation_euler = (-d).to_track_quat("-Z", "Y").to_euler()
    sc.camera = cam

    def lamp(loc, energy, col, wide):
        ld = bpy.data.lights.new("lamp", "AREA")
        ld.energy, ld.color, ld.size = energy, colour(col), wide
        ob = bpy.data.objects.new("lamp", ld)
        sc.collection.objects.link(ob)
        ob.location = loc
        ob.rotation_euler = (-Vector(loc)).to_track_quat("-Z", "Y").to_euler()

    lamp((-2.6, -5.2, 4.6), 430, "#fff6ea", 2.4)
    lamp((3.4, -5.6, -1.6), 170, "#dfe8ff", 4.0)
    lamp((-4.2, 2.6, 1.6), 420, "#8ad8ff", 1.6)
    lamp((4.2, 2.8, 2.2), 420, "#ffb27a", 1.6)


def paint(name, base, rough=0.3, coat=0.5, soft=0.0, shine=None):
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    i = m.node_tree.nodes["Principled BSDF"].inputs
    i["Base Color"].default_value = (*colour(base), 1)
    i["Roughness"].default_value = rough
    i["Coat Weight"].default_value = coat
    i["Coat Roughness"].default_value = 0.06
    if soft:
        i["Subsurface Weight"].default_value = soft
        i["Subsurface Radius"].default_value = (0.1, 0.05, 0.03)
        i["Subsurface Scale"].default_value = 0.3
    if shine:
        i["Emission Color"].default_value = (*colour(shine), 1)
        i["Emission Strength"].default_value = 0.22
    return m


# ------------------------------------------------------------------ shapes
def link(ob):
    bpy.context.scene.collection.objects.link(ob)
    return ob


def evaluated(ob):
    bpy.context.view_layer.update()
    return bpy.data.meshes.new_from_object(ob.evaluated_get(bpy.context.evaluated_depsgraph_get()))


def smooth(me, angle=180):
    for p in me.polygons:
        p.use_smooth = True
    me.set_sharp_from_angle(angle=math.radians(angle))


def solid(name, bm, mat, angle=180):
    me = bpy.data.meshes.new(name)
    bm.to_mesh(me)
    bm.free()
    if mat:
        me.materials.append(mat)
    smooth(me, angle)
    return link(bpy.data.objects.new(name, me))


def ball(r, mat, seg):
    bm = bmesh.new()
    bmesh.ops.create_uvsphere(bm, u_segments=seg, v_segments=seg // 2, radius=r)
    return solid("ball", bm, mat)


def egg(centre, radii, mat):
    ob = ball(1.0, mat, 48)
    ob.matrix_world = Matrix.Translation(centre) @ Matrix.Diagonal((*radii, 1))
    return ob


def rod(a, b, r, mat):
    a, b = Vector(a), Vector(b)
    bm = bmesh.new()
    bmesh.ops.create_uvsphere(bm, u_segments=20, v_segments=12, radius=1.0)
    for v in bm.verts:
        top = v.co.z > 1e-6
        v.co = v.co * r
        if top:
            v.co.z += (b - a).length
    ob = solid("rod", bm, mat)
    ob.matrix_world = Matrix.Translation(a) @ (b - a).to_track_quat("Z", "Y").to_matrix().to_4x4()
    return ob


def tube(points, r, mat):
    cu = bpy.data.curves.new("tube", "CURVE")
    cu.dimensions = "3D"
    cu.bevel_depth, cu.bevel_resolution, cu.use_fill_caps = r, 6, True
    sp = cu.splines.new("POLY")
    sp.points.add(len(points) - 1)
    for p, c in zip(sp.points, points):
        p.co = (*c, 1)
    sp.use_smooth = True
    cu.materials.append(mat)
    tmp = link(bpy.data.objects.new("tube", cu))
    ob = link(bpy.data.objects.new("tube", evaluated(tmp)))
    bpy.data.objects.remove(tmp)
    return ob


def rounded(pts, radii, seg):
    """a polygon with its corners rounded; one radius, or one per corner."""
    out = []
    for i in range(len(pts)):
        p0, p1, p2 = Vector(pts[i - 1]), Vector(pts[i]), Vector(pts[(i + 1) % len(pts)])
        r = radii[i] if isinstance(radii, (list, tuple)) else radii
        a, b = p0 - p1, p2 - p1
        if r <= 0 or a.angle(b) > math.pi - 0.02:
            out.append(p1[:])
            continue
        t = min(r / math.tan(a.angle(b) / 2), a.length * 0.49, b.length * 0.49)
        q0, q1 = p1 + a.normalized() * t, p1 + b.normalized() * t
        for k in range(seg + 1):
            u = k / seg
            out.append((q0 * (1 - u) ** 2 + p1 * 2 * u * (1 - u) + q1 * u ** 2)[:])
    return out


def box(w, h, r, z, seg=12):
    """a rectangle with truly round corners."""
    x, y, pts = w / 2, h / 2, []
    for cx, cy, a0 in ((x - r, y - r, 0), (r - x, y - r, 90), (r - x, r - y, 180), (x - r, r - y, 270)):
        for k in range(seg + 1):
            a = math.radians(a0 + 90 * k / seg)
            pts.append((cx + math.cos(a) * r, z + cy + math.sin(a) * r))
    return pts


def star(r, inner=0.55):
    return [((r if i % 2 == 0 else r * inner) * math.cos(math.radians(90 + i * 36)), (r if i % 2 == 0 else r * inner) * math.sin(math.radians(90 + i * 36))) for i in range(10)]


def slab(ring, depth, mat, edge=0.0, res=3, y=0.0):
    """a flat outline given depth and a rounded edge."""
    cu = bpy.data.curves.new("slab", "CURVE")
    cu.dimensions = "2D"
    cu.fill_mode = "BOTH"
    cu.extrude = max(depth / 2 - edge, 0.0)
    cu.bevel_depth, cu.bevel_resolution, cu.offset = edge, res, -edge
    sp = cu.splines.new("POLY")
    sp.points.add(len(ring) - 1)
    for p, (x, z) in zip(sp.points, ring):
        p.co = (x, z, 0, 1)
    sp.use_cyclic_u = True
    tmp = link(bpy.data.objects.new("slab", cu))
    me = evaluated(tmp)
    bpy.data.objects.remove(tmp)
    bm = bmesh.new()
    bm.from_mesh(me)
    bmesh.ops.remove_doubles(bm, verts=bm.verts[:], dist=1e-5)
    bmesh.ops.transform(bm, matrix=Matrix.Rotation(math.pi / 2, 4, "X"), verts=bm.verts[:])
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces[:])
    ob = solid("slab", bm, mat, 32)
    ob.location.y = y
    return ob


def bendable(ob):
    """a dense mesh whose flat faces stay flat, so it can be dented."""
    md = ob.modifiers.new("r", "REMESH")
    md.mode, md.octree_depth, md.scale, md.use_remove_disconnected = "SHARP", 7, 0.95, False
    me = evaluated(ob)
    ob.modifiers.clear()
    ob.data = me
    smooth(me, 40)
    return ob


def melt(ob, grain, passes):
    """one soft skin over everything in the mesh."""
    md = ob.modifiers.new("r", "REMESH")
    md.mode, md.voxel_size = "VOXEL", grain
    s = ob.modifiers.new("s", "SMOOTH")
    s.iterations, s.factor = passes, 0.5
    me = evaluated(ob)
    ob.modifiers.clear()
    ob.data = me
    for p in me.polygons:
        p.use_smooth = True
    return ob


def fuse(obs, grain, passes, mat):
    bpy.context.view_layer.update()
    bm = bmesh.new()
    for o in obs:
        me = o.data.copy()
        me.transform(o.matrix_world)
        bm.from_mesh(me)
        bpy.data.objects.remove(o)
    return melt(solid("fused", bm, mat), grain, passes)


def cut(ob, ring, mat):
    """cut the outline right through ob."""
    tool = slab(ring, 1.4, mat)
    md = ob.modifiers.new("b", "BOOLEAN")
    md.operation, md.solver, md.material_mode, md.object = "DIFFERENCE", "MANIFOLD", "TRANSFER", tool
    me = evaluated(ob)
    ob.modifiers.clear()
    ob.data = me
    bpy.data.objects.remove(tool)


def sliver(path, widths):
    """a zigzag that gets narrower."""
    left, right = [], []
    for i, q in enumerate(path):
        a, b = Vector(path[max(i - 1, 0)]), Vector(path[min(i + 1, len(path) - 1)])
        side = Vector((-(b - a).y, (b - a).x)).normalized() * widths[i] / 2
        left.append((Vector(q) + side)[:])
        right.append((Vector(q) - side)[:])
    return left + right[::-1]


# ------------------------------------------------------------------ the logo
# Sizes in scene units. Everything on the face is placed from the middle of the window.
BIG = dict(
    w=1.82, h=1.56, z=-0.17, corner=0.29, frame=0.105, bar=0.315,
    eye_x=0.375, eye_z=-0.045, eye=0.160, eye_r=0.070,
    mouth_z=-0.415, mouth=0.275, mouth_r=0.047, wave=0.038, tongue=1.0,
    dent=0.33, roll=0.12, crack=1.0, stars=True, buttons=True, awake=False,
    yaw=-0.13, lift=0.09, view=2.3, view_z=0.0,
    red="#f01800", white="#f8f5ef", ink="#171a30",
)
GREY = dict(red="#74747f", white="#c3c3cb", ink="#24242c")
MEDIUM = dict(BIG, stars=False, w=1.86, h=1.66, z=-0.02, bar=0.34, eye_x=0.405, eye_z=-0.05, eye=0.185, eye_r=0.085, mouth_z=-0.47, mouth=0.31,
              mouth_r=0.056, tongue=1.15, dent=0.30, roll=0.10, crack=1.25, yaw=-0.06, lift=0.05, view_z=-0.06)
SMALL = dict(BIG, stars=False, buttons=False, w=1.80, h=1.62, z=-0.14, corner=0.28, frame=0.10, bar=0.36, eye_x=0.40, eye_z=-0.03, eye=0.175, eye_r=0.092,
             mouth_z=-0.47, mouth=0.34, mouth_r=0.060, wave=0.055, tongue=1.35, dent=0.27, roll=0.09, crack=1.7, yaw=-0.02, lift=0.04, view=2.25, view_z=-0.14)
# Blocking is off on this site: the pop-up is awake, grey, and in one piece. "eye" is how big the open eyes are.
OFF = dict(MEDIUM, **GREY, awake=True, dent=0, roll=0, crack=0, w=1.84, h=1.62, eye_x=0.38, eye_z=-0.03, eye=1.1, mouth_z=-0.38, mouth=0.26, mouth_r=0.052,
           smile=0.14, view_z=-0.02)
OFF_SMALL = dict(SMALL, **GREY, awake=True, dent=0, roll=0, crack=0, eye_x=0.37, eye_z=-0.02, eye=1.25, mouth_z=-0.42, mouth=0.27, mouth_r=0.062, smile=0.12)
# cut: settings, picture size, samples
CUTS = {"big": (BIG, 1152, 48), "medium": (MEDIUM, 900, 44), "small": (SMALL, 512, 48), "off": (OFF, 768, 40), "off-small": (OFF_SMALL, 512, 40)}


def logo(p, size, samples):
    stage(size, samples, p["view"], p["view_z"], (p["yaw"], -1, p["lift"]))
    ink = paint("ink", p["ink"])
    white = paint("white", p["white"], rough=0.4, coat=0.2)
    red = paint("red", p["red"], rough=0.32, coat=0.35)
    w, h, z, f = p["w"], p["h"], p["z"], p["frame"]
    top, side, inner = z + h / 2 - f, w / 2 - f, p["corner"] - f * 0.85

    # the window: a dark body, the page, the title bar
    body = bendable(slab(box(w, h, p["corner"], z), 0.42, ink, edge=0.10, res=6))
    page = bendable(slab(box(w - 2 * f, h - 2 * f, inner, z), 0.12, white, edge=0.03, y=-0.20))
    low = top - p["bar"]
    bar = bendable(slab(rounded([(-side, top), (side, top), (side, low), (-side, low)], [inner, inner, 0, 0], 12), 0.13, red, edge=0.025, y=-0.215))
    parts = [body, page, bar]

    def cross(x, zz, s, r, y, mat):
        return [rod((x - s, y, zz - s), (x + s, y, zz + s), r, mat), rod((x - s, y, zz + s), (x + s, y, zz - s), r, mat)]

    if p["buttons"]:
        mid = top - p["bar"] / 2
        for i in range(3):
            dot = ball(0.056, white, 32)
            dot.location = (-side + 0.21 + i * 0.175, -0.30, mid)
            dot.scale = (1, 0.5, 1)
            parts.append(dot)
        parts += cross(side - 0.20, mid, 0.056, 0.026, -0.305, white)

    # the face
    ez, mz, mw = z + p["eye_z"], z + p["mouth_z"], p["mouth"]
    for s in (-1, 1):
        x = p["eye_x"] * s
        if p["awake"]:
            k = p["eye"]
            parts.append(egg((x, -0.265, ez), (0.135 * k, 0.075, 0.185 * k), ink))
            parts.append(egg((x + 0.045 * k, -0.335, ez + 0.075 * k), (0.048 * k, 0.022, 0.055 * k), white))
        else:
            parts.append(fuse(cross(x, ez, p["eye"], p["eye_r"], -0.30, ink), 0.0085, 7, ink))

    def lip(u):
        return mz - p["smile"] * math.sin(u * math.pi) if p["awake"] else mz + p["wave"] * math.sin(u * math.pi * 2)

    parts.append(tube([(-mw + 2 * mw * k / 24, -0.30, lip(k / 24)) for k in range(25)], p["mouth_r"], ink))
    for u in (0, 1):
        end = ball(p["mouth_r"], ink, 24)
        end.location = (-mw + 2 * mw * u, -0.30, lip(u))
        parts.append(end)
    if not p["awake"]:
        pink, t = paint("pink", "#ff4f70", soft=0.15), p["tongue"]
        x0, x1 = -0.03, -0.03 + 0.25 * t
        parts.append(melt(slab(rounded([(x0, mz), (x1, mz), (x1, mz - 0.29 * t), (x0, mz - 0.29 * t)], [0.01, 0.01, 0.12 * t, 0.12 * t], 10), 0.12, pink, edge=0.03, y=-0.325), 0.008, 10))
        parts.append(rod(((x0 + x1) / 2, -0.385, mz - 0.03), ((x0 + x1) / 2, -0.385, mz - 0.17 * t), 0.016, paint("fold", "#c9304f", rough=0.4, coat=0)))

    # the damage: split the page, the bar and the top of the frame, then push the top in
    hit, t0, c = 0.12, z + h / 2, p["crack"]
    if c:
        main = sliver([(hit + 0.03, t0 + 0.06), (hit - 0.085, t0 - 0.17), (hit + 0.035, t0 - 0.31), (hit - 0.065, t0 - 0.475), (hit - 0.01, t0 - 0.60)],
                      [0.17 * c, 0.105 * c, 0.085 * c, 0.050 * c, 0.004])
        branch = sliver([(hit + 0.015, t0 - 0.300), (hit + 0.135, t0 - 0.395), (hit + 0.115, t0 - 0.485)], [0.055 * c, 0.036 * c, 0.004])
        for o in (page, bar):
            cut(o, main, ink)
            cut(o, branch, ink)
        cut(body, [(hit - 0.11 * c, t0 + 0.08), (hit + 0.15 * c, t0 + 0.08), (hit - 0.015, t0 - 0.135)], ink)
        for o in (page, bar, body):  # flat faces stay flat next to the cuts
            smooth(o.data, 40)
            wn = o.modifiers.new("wn", "WEIGHTED_NORMAL")
            wn.keep_sharp, wn.weight = True, 100
    bpy.context.view_layer.update()
    if p["dent"]:
        for o in parts:
            there, back = o.matrix_world.copy(), o.matrix_world.inverted()
            for v in o.data.vertices:
                x, y, zz = there @ v.co
                near = math.exp(-((x - hit) / 0.40) ** 2)
                high = max(0.0, (zz - (z - 0.25)) / (h / 2 + 0.25))
                bulge = 1 + 0.05 * math.exp(-((zz - (z - 0.25)) / 0.5) ** 2)
                v.co = back @ Vector((x * bulge, y, zz - p["dent"] * near * high ** 1.6))
            o.data.update()
    pivot = Matrix.Translation((0, 0, -0.7))
    for o in parts:
        o.matrix_world = pivot @ Matrix.Rotation(p["roll"], 4, "Y") @ pivot.inverted() @ o.matrix_world

    if p["stars"]:
        gold = paint("gold", "#ffc300", shine="#ffb300")
        for at, r, tilt, turn in (((-0.60, -0.10, 0.80), 0.172, -0.28, 0.25), ((0.14, -0.02, 0.70), 0.220, 0.10, -0.15), ((0.80, -0.10, 0.60), 0.172, 0.34, 0.2)):
            o = melt(slab(rounded(star(r), r * 0.20, 6), 0.13, gold, edge=0.022), 0.0075, 9)
            o.location, o.rotation_euler = at, (0.08, tilt, turn)


if __name__ == "__main__":
    args = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
    if not os.path.isfile(os.environ.get("LOGO_HDRI", "")):
        sys.exit("Set LOGO_HDRI to studio_small_08_1k.hdr (CC0, polyhaven.com/a/studio_small_08).")
    scale = float(os.environ.get("LOGO_SCALE", "1"))  # smaller for a quick look
    for name in args or CUTS:
        settings, size, samples = CUTS[name]
        logo(settings, round(size * scale), samples)
        bpy.context.scene.render.filepath = os.path.join(OUT, name + ".png")
        bpy.ops.render.render(write_still=True)
        print("drew", name, flush=True)
