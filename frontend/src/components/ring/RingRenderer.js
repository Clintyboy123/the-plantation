import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { DRACOLoader } from 'three/examples/jsm/loaders/DRACOLoader.js';
import { HDRLoader } from 'three/examples/jsm/loaders/HDRLoader.js';
import { easyEaseFn } from '../../utils/motion';
import { createDiamondMaterial, prepareGemGeometry, updateDiamond } from './DiamondMaterial';

// The engagement ring, lit only by the "Pretoria Gardens" HDRI (image-based lighting: no lamps): a polished
// yellow-gold band and a ray-traced diamond (DiamondMaterial: real refraction, internal bounces and fire).
// Frames are drawn only when the pose changes (scroll, drag, settle) or the canvas resizes; the stone's facets
// catch the light as the ring turns. (An idle shimmer loop was removed 2026-12-14: archive/2026-12-14-diamond-shimmer.)
//
// Model: public/ring/solitaire-ring.glb (Draco-compressed; decoder self-hosted in public/ring/draco/).
// In the file the ring stands upright, facing the camera, stone on top. That is the end pose; the scroll
// takes it from a turned and tilted start to front-facing, tipped towards the viewer.
//
//   setPose(t)        t 0..1: 0 = small, turned away (Y) and tilted (Z); 1 = front-facing, stone towards you, full size
//   rotateBy(dx, dy)  the visitor's own turn (drag), on top of the scroll pose
//   settle()          eases the visitor's turn back to the scroll pose (Easy Ease)

const START = { x: 0.16, y: -1.15, z: 0.62 }; // radians: turned away and tilted
// End: front-facing, with the top of the ring tipped towards the viewer (like looking down at a ring on a
// display) so the stone's table faces you and the band reads as a soft ellipse.
const END = { x: 1.0, y: 0, z: 0 };
const SCALE = { from: 0.6, to: 1.5 }; // starts small, zooms in as you scroll (Clint 2026-12-14: bigger final zoom)
// the tipped ring carries its weight low and its stone high, so it drops a little as it grows to stay centred
const END_DROP = -0.35;
const ENV_TURN = Math.PI * 0.62; // HDRI rotation
// Phones (touch screens or narrow windows) get a lighter set-up that looks the same at their size: 2x while
// moving and full sharpness when still (stepping down to 1.5x while moving if frames run slow), a single-ray
// diamond with 3 bounces, no clearcoat layer on the gold.
export const PHONE =
  typeof window !== 'undefined' && (window.matchMedia('(pointer: coarse)').matches || window.innerWidth < 768);

export default class RingRenderer {
  constructor(canvas) {
    this.canvas = canvas;
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true, premultipliedAlpha: true, powerPreference: 'high-performance' });
    // Render resolution: while the ring moves it draws at up to 2x (smooth); once it stops it redraws a single
    // frame at the screen's full sharpness (up to 3x on phones), so it is crisp whenever you look at it.
    const dpr = window.devicePixelRatio || 1;
    this.dprMove = Math.min(dpr, 2);
    this.dprStill = Math.min(dpr, PHONE ? 3 : 2);
    this.renderer.setPixelRatio(this.dprMove);
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.3; // a mild lift: the garden HDRI is darker than the sunset one
    // transparent: the canvas reaches into the empty margin beside the ring without ever covering the words
    // (the diamond traces its own light from the HDRI, so it no longer needs a backdrop behind it)
    this.renderer.setClearColor(0x000000, 0);

    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(26, 1, 0.1, 100);
    this.camera.position.set(0, 0, 9.5);

    // user (drag) rotation wraps the scroll pose, so the two never fight
    this.user = new THREE.Group();
    this.scene.add(this.user);
    this.pivot = new THREE.Group();
    this.user.add(this.pivot);
    this.t = 0;
    this.ready = false;

    // Phones can drop the WebGL context (app switch, screen lock, GPU reset). three.js restores its own state,
    // but the gold's prefiltered environment lives only on the GPU and comes back empty, which turns the band
    // black. Rebuild it from the kept HDRI as soon as the context returns.
    this.onRestored = () => {
      if (!this.hdr || this.disposed) return;
      const pmrem = new THREE.PMREMGenerator(this.renderer);
      const env = pmrem.fromEquirectangular(this.hdr).texture;
      pmrem.dispose();
      this.env?.dispose();
      this.env = env;
      this.scene.environment = env;
      if (this.fallbackDiamond) this.fallbackDiamond.envMap = env;
      this.drawnThisFrame = false;
      this.requestRender();
    };
    canvas.addEventListener('webglcontextrestored', this.onRestored);
  }

  async load({ model, hdr, draco }) {
    const draco_ = new DRACOLoader().setDecoderPath(draco);
    const gltfLoader = new GLTFLoader().setDRACOLoader(draco_);
    const [hdrTex, gltf] = await Promise.all([new HDRLoader().loadAsync(hdr), gltfLoader.loadAsync(model)]);
    draco_.dispose();
    if (this.disposed) return;

    // HDRI -> prefiltered environment for the gold's reflections; the raw (equirectangular) HDRI is kept for the
    // diamond, which traces its own rays into it
    const pmrem = new THREE.PMREMGenerator(this.renderer);
    hdrTex.mapping = THREE.EquirectangularReflectionMapping;
    this.env = pmrem.fromEquirectangular(hdrTex).texture;
    pmrem.dispose();
    hdrTex.generateMipmaps = true;
    hdrTex.minFilter = THREE.LinearMipmapLinearFilter;
    hdrTex.magFilter = THREE.LinearFilter;
    hdrTex.needsUpdate = true;
    this.hdr = hdrTex;
    this.scene.environment = this.env;
    this.scene.environmentRotation.set(0, ENV_TURN, 0); // turns the garden so its brightest light rims the band

    // Polished 18ct yellow gold: gold reflectance, warmed slightly past the textbook value (linear F0
    // ~ 1.0, 0.77, 0.34) because the garden HDRI's greens otherwise read olive on the band; a very fine polish
    // (low roughness) and a whisper of clearcoat for the wet highlight of a new ring.
    const metal = new THREE.MeshPhysicalMaterial({
      color: new THREE.Color(1.0, 0.64, 0.24),
      metalness: 1,
      roughness: 0.1,
      envMapIntensity: 1.9,
      clearcoat: PHONE ? 0 : 0.25,
      clearcoatRoughness: 0.08,
    });
    // fallback stone if the ray-traced diamond cannot be built on this device
    const fallbackDiamond = new THREE.MeshPhysicalMaterial({
      color: 0xffffff,
      metalness: 0.45,
      roughness: 0,
      flatShading: true,
      ior: 2.42,
      envMap: this.env,
      envMapIntensity: 3.4,
    });
    fallbackDiamond.envMapRotation.set(Math.PI, 0, 0);
    this.fallbackDiamond = fallbackDiamond;
    const diamond = fallbackDiamond;
    this.materials = [metal, diamond];

    const root = gltf.scene;
    this.diamonds = [];
    root.traverse((o) => {
      if (!o.isMesh) return;
      const old = o.material;
      if (old?.name === 'Metal 01') {
        o.material = metal;
      } else {
        try {
          o.geometry = prepareGemGeometry(o.geometry);
          // phones: one ray per pixel with the colour fire fanned from it, 3 bounces (~3x cheaper on the
          // graphics chip, which is where the diamond's cost is: ~99% of the ring's frame time)
          o.material = createDiamondMaterial(o.geometry, this.hdr, PHONE ? { bounces: 3, singleTrace: true } : { bounces: 4 });
          this.diamonds.push(o.material);
          this.materials.push(o.material);
        } catch {
          o.material = diamond;
        }
      }
      old?.dispose?.();
    });

    // centre on the origin and normalise the size (3 units tall)
    const box = new THREE.Box3().setFromObject(root);
    const centre = box.getCenter(new THREE.Vector3());
    const size = box.getSize(new THREE.Vector3());
    const inner = new THREE.Group();
    root.position.sub(centre);
    inner.add(root);
    inner.scale.setScalar(3 / Math.max(size.x, size.y, size.z));
    this.pivot.add(inner);
    this.model = root;

    // compile every shader before the first frame, off the critical path where the browser allows it, so the
    // ring doesn't freeze the page as it appears on slower phones
    try {
      await this.renderer.compileAsync(this.scene, this.camera);
    } catch {
      /* older browsers compile on first render instead */
    }
    if (this.disposed) return;
    this.ready = true;
    this.setPose(this.t);
  }

  setPose(t) {
    this.t = t;
    if (!this.ready) return;
    const e = easyEaseFn(Math.min(1, Math.max(0, t)));
    this.pivot.rotation.set(
      START.x + (END.x - START.x) * e,
      START.y + (END.y - START.y) * e,
      START.z + (END.z - START.z) * e,
    );
    this.pivot.scale.setScalar(SCALE.from + (SCALE.to - SCALE.from) * e);
    this.pivot.position.y = END_DROP * e;
    this.requestRender();
  }

  // Safety net for slower phones: while the ring is being moved (frames drawn back to back), if they average
  // slower than ~40 fps the moving resolution steps down once, from 2x to 1.5x (still frames stay sharp).
  watchPace() {
    if (!PHONE || this.steppedDown) return;
    const now = performance.now();
    const gap = now - (this.lastDraw || 0);
    this.lastDraw = now;
    if (gap > 60) return; // not consecutive frames
    this.paceSamples = (this.paceSamples || []).concat(gap).slice(-30);
    if (this.paceSamples.length < 30) return;
    const avg = this.paceSamples.reduce((a, b) => a + b, 0) / 30;
    if (avg > 25 && this.dprMove > 1.5) {
      this.steppedDown = true;
      this.dprMove = 1.5;
      this.setDpr(this.dprMove);
    }
  }

  rotateBy(dx, dy) {
    cancelAnimationFrame(this.settleRaf);
    const k = 0.008; // radians per pixel
    const qy = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), dx * k);
    const qx = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), dy * k);
    this.user.quaternion.premultiply(qy).premultiply(qx);
    this.requestRender();
  }

  settle(duration = 1.1) {
    cancelAnimationFrame(this.settleRaf);
    const from = this.user.quaternion.clone();
    if (from.angleTo(new THREE.Quaternion()) < 0.001) return;
    const t0 = performance.now();
    const step = (now) => {
      const k = Math.min(1, (now - t0) / (duration * 1000));
      this.user.quaternion.slerpQuaternions(from, new THREE.Quaternion(), easyEaseFn(k));
      this.requestRender();
      if (k < 1) this.settleRaf = requestAnimationFrame(step);
    };
    this.settleRaf = requestAnimationFrame(step);
  }

  setDpr(d) {
    if (this.renderer.getPixelRatio() === d || !this.cssW) return;
    this.renderer.setPixelRatio(d);
    this.renderer.setSize(this.cssW, this.cssH, false);
  }

  resize(width, height) {
    if (!width || !height) return;
    this.cssW = width;
    this.cssH = height;
    this.renderer.setSize(width, height, false);
    this.camera.aspect = width / height;
    // keep the ring the same size on narrow (portrait) boxes: pull the camera back instead of cropping
    this.camera.position.z = width < height ? 9.5 * (height / width) * 0.82 : 9.5;
    this.camera.updateProjectionMatrix();
    this.requestRender();
  }

  // At most one draw per frame. Scroll, drag, settle and resize all ask for a frame here; if this frame has
  // already been drawn, the request is kept and drawn once on the next frame.
  requestRender() {
    // moving: draw at the moving resolution, and redraw sharp once it has been still for a moment
    if (this.dprStill !== this.dprMove) {
      this.setDpr(this.dprMove);
      clearTimeout(this.sharpTimer);
      this.sharpTimer = setTimeout(() => {
        if (this.disposed) return;
        this.setDpr(this.dprStill);
        this.drawnThisFrame = false;
        this.render();
      }, 180);
    }
    if (this.drawnThisFrame) {
      this.dirty = true;
      return;
    }
    this.render();
  }

  render() {
    if (!this.ready || this.disposed) return;
    this.drawnThisFrame = true;
    this.watchPace();
    if (!this.frameReset) {
      this.frameReset = requestAnimationFrame(() => {
        this.frameReset = 0;
        this.drawnThisFrame = false;
        if (this.dirty) {
          this.dirty = false;
          this.render();
        }
      });
    }
    if (this.diamonds?.length) {
      this.camera.updateMatrixWorld();
      const m = new THREE.Matrix4().makeRotationY(-ENV_TURN);
      for (const d of this.diamonds) {
        updateDiamond(d, this.camera, this.renderer);
        d.uniforms.envRotation.value.setFromMatrix4(m);
      }
    }
    this.renderer.render(this.scene, this.camera);
  }

  dispose() {
    this.disposed = true;
    this.canvas.removeEventListener('webglcontextrestored', this.onRestored);
    cancelAnimationFrame(this.settleRaf);
    cancelAnimationFrame(this.frameReset);
    clearTimeout(this.sharpTimer);
    this.hdr?.dispose();
    this.model?.traverse((o) => o.geometry?.dispose());
    this.materials?.forEach((m) => m.dispose());
    this.env?.dispose();
    this.renderer.dispose();
  }
}
