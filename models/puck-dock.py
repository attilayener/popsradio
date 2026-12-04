"""Puck dock for Pop's Radio: a printed chassis shaped like the radio. The Waveshare
ESP32-S3-Touch-AMOLED-1.75C slides down a slot in its front face, where the radio has its screen,
and lands on a USB-C cable plug held in the chassis.

Run:  /Applications/Blender.app/Contents/MacOS/Blender -b --python models/puck-dock.py
Set NO_RENDER=1 to build, check and export without the slow render.
Writes puck-dock_v03.blend, puck-dock_v03.stl, puck-dock-keeper_v03.stl and puck-dock-v3-render.png
beside this file. Units are millimetres. Both parts print standing as modelled, without supports.

Frames: world is X across, Y front to back, Z up. The front face leans back by LEAN, and the
"face frame" is u (into the face) and v (up the face) from the front bottom edge.
"""
import bpy, bmesh, math, os
from mathutils import Matrix

# ---- The puck, from Waveshare's dimension drawing. Measure yours and adjust.
PUCK_D = 55.0      # outside diameter
PUCK_T = 15.05     # thickness
USB_U = 7.5        # USB-C port centre, measured from the puck's FRONT face. Assumed mid-thickness: check.
FIT = 0.3          # clearance around the puck

# ---- Your USB-C cable. Measure the plastic grip behind the metal tip.
PLUG_W, PLUG_T = 12.8, 7.4   # grip width and thickness, plus about 0.4 clearance
PLUG_LEN = 22.0              # grip length, shoulder to where the cable or strain relief starts
TIP_W, TIP_T = 9.0, 3.4      # slot for the metal tip (8.34 x 2.56 plus clearance)
SHOULDER = 1.0               # plastic between grip and puck. Thinner = deeper plug insertion
CABLE_SLOT = 6.5             # width of the keeper's slot for the cable and strain relief

# ---- The stand
LEAN = math.radians(25)  # lean back, so a press on the screen pushes into the desk, not over
W, H, DEPTH = 120.0, 90.0, 70.0   # width, body height, footprint depth. Wider than tall, like the radio
PROUD = 0.0       # how far the puck's top stands above the front top edge. The slot walls cover BOOT, 53 deg up the rim
BACKREST = 6.0    # thickness of the wall behind the puck
GRIP_W = 26.0     # width of the finger notch behind the puck's top, for lifting it out
BOOT_UP = math.radians(53)  # BOOT's place on the rim, up from the USB-C port. Which side is unchecked, so both get a scallop
BOOT_SCALLOP = 7.0          # radius of the thumb scallop that leaves BOOT pressable from the front
ROUND = 7.0       # corner radius, as soft as the radio's

ca, sa = math.cos(LEAN), math.sin(LEAN)
R = PUCK_D / 2 + FIT
POCKET_U = PUCK_T + 0.35
FACE_LEN = H / ca
VC = FACE_LEN + PROUD - R           # puck centre, up the face
V_FLOOR = VC - R                    # pocket floor at the USB-C port
V_GRIP_END = V_FLOOR - SHOULDER - PLUG_LEN
U0, U1 = USB_U - PLUG_T / 2, USB_U + PLUG_T / 2
TUNNEL_W, TUNNEL_H = 14.0, 8.0
TILT = Matrix.Rotation(-LEAN, 4, 'X')


def yz(u, v):
    """Face frame to world (y, z)."""
    return (u * ca + v * sa, -u * sa + v * ca)


def obj(name, bm, tilted=False):
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    me = bpy.data.meshes.new(name)
    if tilted:
        bm.transform(TILT)
    bm.to_mesh(me)
    bm.free()
    o = bpy.data.objects.new(name, me)
    bpy.context.collection.objects.link(o)
    return o


def box(name, x0, x1, u0, u1, v0, v1, tilted=True):
    bm = bmesh.new()
    bmesh.ops.create_cube(bm, size=1)
    bm.transform(Matrix.Translation(((x0 + x1) / 2, (u0 + u1) / 2, (v0 + v1) / 2))
                 @ Matrix.Diagonal((x1 - x0, u1 - u0, v1 - v0, 1)))
    return obj(name, bm, tilted)


def disc(name, r, u0, u1, v, segments=128, x=0.0):
    """Cylinder with its axis along u, centred at x and v."""
    bm = bmesh.new()
    bmesh.ops.create_cone(bm, cap_ends=True, segments=segments, radius1=r, radius2=r, depth=u1 - u0)
    bm.transform(Matrix.Translation((x, (u0 + u1) / 2, v)) @ Matrix.Rotation(math.pi / 2, 4, 'X'))
    return obj(name, bm, True)


def u_slot(name, r, u0, u1, v, v_top, segments=64):
    """A U: the lower half of a disc at v with straight sides up to v_top. One shape, so the sides meet the round cleanly."""
    pts = [(r * math.cos(a), v + r * math.sin(a)) for a in (math.pi + math.pi * i / segments for i in range(segments + 1))]
    pts += [(r, v_top), (-r, v_top)]
    bm = bmesh.new()
    a = [bm.verts.new((x, u0, w)) for x, w in pts]
    b = [bm.verts.new((x, u1, w)) for x, w in pts]
    bm.faces.new(a)
    bm.faces.new(b)
    n = len(pts)
    for i in range(n):
        bm.faces.new((a[i], a[(i + 1) % n], b[(i + 1) % n], b[i]))
    return obj(name, bm, True)


def prism(name, pts, x0, x1):
    """Convex world (y, z) outline, extruded across X."""
    bm = bmesh.new()
    a = [bm.verts.new((x0, y, z)) for y, z in pts]
    b = [bm.verts.new((x1, y, z)) for y, z in pts]
    bm.faces.new(a)
    bm.faces.new(b)
    n = len(pts)
    for i in range(n):
        bm.faces.new((a[i], a[(i + 1) % n], b[(i + 1) % n], b[i]))
    return obj(name, bm)


def apply(o, mod):
    bpy.context.view_layer.objects.active = o
    bpy.ops.object.modifier_apply(modifier=mod.name)


def boolean(target, tool, op):
    m = target.modifiers.new('b', 'BOOLEAN')
    m.operation, m.object, m.solver = op, tool, 'EXACT'
    apply(target, m)
    bpy.data.objects.remove(tool)


def bevel(o, width, segments=6):
    m = o.modifiers.new('bevel', 'BEVEL')
    m.width, m.segments, m.limit_method = width, segments, 'ANGLE'
    apply(o, m)


def material(name, rgb, rough=0.5, metallic=0.0, emit=0.0):
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    p = m.node_tree.nodes['Principled BSDF']
    p.inputs['Base Color'].default_value = (*rgb, 1)
    p.inputs['Roughness'].default_value = rough
    p.inputs['Metallic'].default_value = metallic
    if emit:
        p.inputs['Emission Color'].default_value = (*rgb, 1)
        p.inputs['Emission Strength'].default_value = emit
    m.diffuse_color = (*rgb, 1)
    return m


def solid_report(o):
    bm = bmesh.new()
    bm.from_mesh(o.data)
    open_edges = sum(1 for e in bm.edges if not e.is_manifold)
    vol = bm.calc_volume()
    bm.free()
    return open_edges, vol


bpy.ops.wm.read_factory_settings(use_empty=True)
scene = bpy.context.scene
scene.unit_settings.scale_length = 0.001
scene.unit_settings.length_unit = 'MILLIMETERS'

# ---- Dock body: the radio's box, with the front face leaning back and the back upright
top_back_y = H * sa / ca + (POCKET_U + BACKREST) / ca
assert DEPTH >= top_back_y, 'top too shallow for the puck: raise DEPTH'
dock = prism('PuckDock', [(0, 0), (DEPTH, 0), (DEPTH, H), (H * sa / ca, H)], -W / 2, W / 2)
bevel(dock, ROUND)

# Pocket the puck sits in, open to the front, with a slot above it so the puck slides down from the top
boolean(dock, u_slot('pocket', R, -10, POCKET_U, VC, VC + R + 30), 'DIFFERENCE')
# Finger notch behind the puck's top: thumb on the screen edge, finger behind, lift
boolean(dock, box('grip', -GRIP_W / 2, GRIP_W / 2, POCKET_U - 1, POCKET_U + 16, VC + 8, VC + R + 30), 'DIFFERENCE')
# BOOT is the talk button that also wakes the screen (firmware/main/ui.c), so keep it in reach:
# a scallop in the front face over each place it could be, as deep as the puck
for side in (-1, 1):
    boolean(dock, disc('boot', BOOT_SCALLOP, -10, PUCK_T, VC - R * math.cos(BOOT_UP), 48,
                       side * R * math.sin(BOOT_UP)), 'DIFFERENCE')
# Slot for the plug's metal tip, then the shaft for its grip, running down to the desk
boolean(dock, box('tip', -TIP_W / 2, TIP_W / 2, USB_U - TIP_T / 2, USB_U + TIP_T / 2,
                  V_FLOOR - SHOULDER - 0.1, V_FLOOR + 3), 'DIFFERENCE')
boolean(dock, box('shaft', -PLUG_W / 2, PLUG_W / 2, U0, U1, -40, V_FLOOR - SHOULDER), 'DIFFERENCE')
# Room for the cable to turn, and a tunnel out of the back. Every roof here is a 14 mm bridge.
front0 = U0 / ca
junction = [(front0 - sa / ca, -1), (42, -1), (42, TUNNEL_H), yz(U1, V_GRIP_END), yz(U0, V_GRIP_END)]
boolean(dock, prism('junction', junction, -TUNNEL_W / 2, TUNNEL_W / 2), 'DIFFERENCE')
boolean(dock, box('tunnel', -TUNNEL_W / 2, TUNNEL_W / 2, 41, DEPTH + 5, -1, TUNNEL_H, tilted=False), 'DIFFERENCE')
# The radio's speaker grille, as shallow grooves. Decorative: the puck's speaker is in the puck.
for i in range(-9, 10):
    boolean(dock, box('groove', i * 5 - 1, i * 5 + 1, -5, 1.2, 9, V_FLOOR - 6), 'DIFFERENCE')

# ---- Keeper: pushes up into the junction from underneath and stands on the desk, so pressing the
# puck onto the plug pushes against the desk and not against friction.
c = 0.25
keeper = prism('PuckDockKeeper', [(front0 + c, 0), (36, 0), yz(U1 - c, V_GRIP_END - c), yz(U0 + c, V_GRIP_END - c)],
               -TUNNEL_W / 2 + c, TUNNEL_W / 2 - c)
cable = [yz(U0 - 2, 16 / ca), yz(U0 - 2, V_GRIP_END + 3), yz(U1 + 2, V_GRIP_END + 3), (44, -1), (front0 + 16, -1)]
boolean(keeper, prism('cable', cable, -CABLE_SLOT / 2, CABLE_SLOT / 2), 'DIFFERENCE')

# ---- The puck, for looks and for the fit check. Not exported.
puck = disc('Puck (reference)', PUCK_D / 2, 0.2, 0.2 + PUCK_T, VC)
bevel(puck, 3.0, 5)
screen = disc('Puck screen (reference)', 24.48, 0.1, 0.4, VC)

# ---- Checks: both parts are closed solids, the puck drops in without touching, the tip slot opens into the pocket
for part in (dock, keeper):
    open_edges, vol = solid_report(part)
    if open_edges:
        dbg = bmesh.new(); dbg.from_mesh(part.data)
        for e in dbg.edges:
            if not e.is_manifold: print('OPEN', [tuple(round(c, 2) for c in v.co) for v in e.verts])
    assert open_edges == 0 and vol > 0, f'{part.name} is not a closed solid ({open_edges} open edges)'
    print(f'CHECK {part.name}: closed solid, {vol / 1000:.1f} cm3, '
          f'{part.dimensions.x:.1f} x {part.dimensions.y:.1f} x {part.dimensions.z:.1f} mm')
for name, a, b in (('puck in dock', puck, dock), ('keeper in dock', keeper, dock)):
    probe = a.copy()
    probe.data = a.data.copy()
    bpy.context.collection.objects.link(probe)
    m = probe.modifiers.new('b', 'BOOLEAN')
    m.operation, m.object, m.solver = 'INTERSECT', b, 'EXACT'
    apply(probe, m)
    overlap = solid_report(probe)[1] if len(probe.data.polygons) else 0.0
    bpy.data.objects.remove(probe)
    assert overlap < 1.0, f'{name}: parts overlap by {overlap:.1f} mm3'
    print(f'CHECK {name}: overlap {overlap:.2f} mm3')
assert V_GRIP_END * ca > TUNNEL_H + 8, 'no room for the cable to turn: raise H or shorten PLUG_LEN'

# ---- Looks, in the colours of the printed radio
sage = material('Sage green', (0.40, 0.46, 0.35), 0.55)
dock.data.materials.append(sage)
keeper.data.materials.append(material('Knob black', (0.02, 0.02, 0.02), 0.6))
puck.data.materials.append(material('Aluminium', (0.8, 0.8, 0.82), 0.3, 1.0))
screen.data.materials.append(material('Screen', (0.0, 0.0, 0.0), 0.1))
for o in (dock, puck):
    for p in o.data.polygons:
        p.use_smooth = False

here = os.path.dirname(os.path.abspath(__file__))
for o, f in ((dock, 'puck-dock_v03.stl'), (keeper, 'puck-dock-keeper_v03.stl')):
    bpy.ops.object.select_all(action='DESELECT')
    o.select_set(True)
    bpy.ops.wm.stl_export(filepath=os.path.join(here, f), export_selected_objects=True)

# ---- Render
if os.environ.get('NO_RENDER'):
    raise SystemExit
label = bpy.data.curves.new('label', 'FONT')
label.body, label.size, label.align_x, label.align_y = 'FAMILY', 7.0, 'CENTER', 'CENTER'
text = bpy.data.objects.new('Puck label (reference)', label)
ty, tz = yz(0.05, VC)
text.location, text.rotation_euler = (0, ty, tz), (math.pi / 2 - LEAN, 0, 0)
label.materials.append(material('Label', (1, 1, 1), emit=2.0))
bpy.context.collection.objects.link(text)

desk = box('Desk', -900, 900, -900, 900, -2, 0, tilted=False)
desk.data.materials.append(material('Desk', (0.35, 0.2, 0.1), 0.45))
desk.hide_select = True

for name, energy, rot in (('Key', 2.2, (0.9, 0.0, 0.6)), ('Fill', 0.6, (1.1, 0.0, -0.9))):
    sun = bpy.data.objects.new(name, bpy.data.lights.new(name, 'SUN'))
    sun.data.energy, sun.data.angle, sun.rotation_euler = energy, 0.3, rot
    bpy.context.collection.objects.link(sun)
world = bpy.data.worlds.new('World')
world.use_nodes = True
world.node_tree.nodes['Background'].inputs[0].default_value = (0.3, 0.29, 0.27, 1)
scene.world = world

aim = bpy.data.objects.new('Aim', None)
aim.location = (0, 35, 44)
bpy.context.collection.objects.link(aim)
cam = bpy.data.objects.new('Camera', bpy.data.cameras.new('Camera'))
cam.location, cam.data.lens, cam.data.clip_end = (200, -330, 190), 70, 5000
track = cam.constraints.new('TRACK_TO')
track.target = aim
bpy.context.collection.objects.link(cam)
scene.camera = cam
scene.render.engine = 'CYCLES'
scene.cycles.samples = 96
scene.render.resolution_x, scene.render.resolution_y = 1400, 1050
scene.render.filepath = os.path.join(here, 'puck-dock-v3-render.png')
bpy.ops.wm.save_as_mainfile(filepath=os.path.join(here, 'puck-dock_v03.blend'))
bpy.ops.render.render(write_still=True)
