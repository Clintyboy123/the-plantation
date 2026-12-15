# Slim the supplied solitaire ring GLB for the web (Blender CLI):
#   - apply all transforms (the file nests the stone under a scaled, rotated empty)
#   - join the three gold pieces into one mesh ("Band"), weld seams, light decimate
#   - keep the stone's facets exactly (no decimate on the diamond)
#   - centre at the origin, 3 units tall, upright, stone on top (+Z in Blender = +Y in glTF)
#   - export Draco-compressed GLB
# Usage: blender -b --python slim_ring.py -- <in.glb> <out.glb> <band_ratio>
import bpy, sys, bmesh, mathutils
args = sys.argv[sys.argv.index('--') + 1:]
src, dst, ratio = args[0], args[1], float(args[2])
bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.import_scene.gltf(filepath=src)
meshes = [o for o in bpy.data.objects if o.type == 'MESH']
for o in bpy.data.objects:
    o.select_set(False)
# bake world transforms into the mesh data, then drop the empties
for o in meshes:
    mw = o.matrix_world.copy()
    o.parent = None
    o.matrix_world = mw
    bpy.context.view_layer.objects.active = o
    o.select_set(True)
    bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)
    o.select_set(False)
for o in [o for o in bpy.data.objects if o.type != 'MESH']:
    bpy.data.objects.remove(o)
metal = [o for o in meshes if o.data.materials and o.data.materials[0].name == 'Metal 01']
stone = [o for o in meshes if o not in metal]
# join the gold pieces
bpy.context.view_layer.objects.active = metal[0]
for o in metal: o.select_set(True)
bpy.ops.object.join()
band = bpy.context.view_layer.objects.active
band.name = band.data.name = 'Band'
before = len(band.data.polygons)
bm = bmesh.new(); bm.from_mesh(band.data)
bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=1e-5)
bm.to_mesh(band.data); bm.free()
if ratio < 1:
    m = band.modifiers.new('Decimate', 'DECIMATE'); m.ratio = ratio; m.use_collapse_triangulate = True
    bpy.ops.object.modifier_apply(modifier=m.name)
for p in band.data.polygons: p.use_smooth = True
band.select_set(False)
stone[0].name = stone[0].data.name = 'Diamond'
stone[0].data.materials[0].name = 'Diamond'
# centre and normalise: 3 units tall
allv = [o.matrix_world @ v.co for o in (band, stone[0]) for v in o.data.vertices]
mn = mathutils.Vector([min(v[i] for v in allv) for i in range(3)]); mx = mathutils.Vector([max(v[i] for v in allv) for i in range(3)])
c = (mn + mx) / 2; s = 3.0 / max(mx - mn)
for o in (band, stone[0]):
    for v in o.data.vertices: v.co = (o.matrix_world @ v.co - c) * s
    o.matrix_world = mathutils.Matrix.Identity(4)
print('BAND tris before', before, 'after', len(band.data.polygons), 'STONE', len(stone[0].data.polygons))
bpy.ops.export_scene.gltf(filepath=dst, export_format='GLB', export_draco_mesh_compression_enable=True,
    export_draco_mesh_compression_level=10, export_draco_position_quantization=13,
    export_draco_normal_quantization=9, export_apply=True, export_yup=True, export_materials='EXPORT',
    export_texcoords=False, export_cameras=False, export_lights=False)
print('EXPORTED', dst)
