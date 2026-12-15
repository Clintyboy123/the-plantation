import * as THREE from 'three';
import { MeshBVH, MeshBVHUniformStruct, BVHShaderGLSL } from 'three-mesh-bvh';

// A diamond that behaves like one: each pixel's view ray refracts into the stone (IOR 2.42), bounces off the
// stone's own facets until it can escape (total internal reflection, traced against the gem's real geometry
// with a BVH), then samples the HDRI where it leaves. Red, green and blue refract slightly differently
// (dispersion), which gives the coloured "fire"; a fresnel rim adds the white glint on the crown edges.
// Technique after the refraction materials used in three.js product viewers (e.g. drei MeshRefractionMaterial).
//
//   const mat = createDiamondMaterial(gemGeometry, hdrEquirectTexture)
//   mat.uniforms.envRotation.value  : Matrix3, turns the HDRI (the idle shimmer nudges this)
//   call updateDiamond(mat, mesh, camera, renderer) before each render

export function prepareGemGeometry(geometry) {
  // hard, flat facets: one normal per face, as a cut stone has
  const g = geometry.index ? geometry.toNonIndexed() : geometry.clone();
  g.deleteAttribute('normal');
  g.computeVertexNormals();
  return g;
}

export function createDiamondMaterial(geometry, envMap, opts = {}) {
  const bvh = new MeshBVH(geometry, { maxLeafSize: opts.leafSize ?? 1 });
  const bvhUniform = new MeshBVHUniformStruct();
  bvhUniform.updateFrom(bvh);

  return new THREE.ShaderMaterial({
    glslVersion: THREE.GLSL3,
    defines: { BOUNCES: opts.bounces ?? 4, ...(opts.singleTrace ? { SINGLE_TRACE: 1 } : {}) },
    uniforms: {
      envMap: { value: envMap },
      envRotation: { value: new THREE.Matrix3() },
      envIntensity: { value: opts.envIntensity ?? 1.8 },
      bvh: { value: bvhUniform },
      ior: { value: opts.ior ?? 2.42 },
      dispersion: { value: opts.dispersion ?? 0.035 },
      fresnelPower: { value: opts.fresnel ?? 0.9 },
      tint: { value: new THREE.Color(opts.tint ?? '#ffffff') },
      resolution: { value: new THREE.Vector2(1, 1) },
      viewMatrixInverse: { value: new THREE.Matrix4() },
      projectionMatrixInverse: { value: new THREE.Matrix4() },
    },
    vertexShader: /* glsl */ `
      uniform mat4 viewMatrixInverse;
      out vec3 vWorldPosition;
      out vec3 vNormal;
      out mat4 vModelMatrixInverse;
      void main() {
        vModelMatrixInverse = inverse(modelMatrix);
        vWorldPosition = (modelMatrix * vec4(position, 1.0)).xyz;
        vNormal = normalize((viewMatrixInverse * vec4(normalMatrix * normal, 0.0)).xyz);
        gl_Position = projectionMatrix * viewMatrix * modelMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      precision highp isampler2D;
      precision highp usampler2D;
      layout(location = 0) out highp vec4 diamondColor;
      #define gl_FragColor diamondColor
      #include <common>
      ${BVHShaderGLSL.common_functions}
      ${BVHShaderGLSL.bvh_struct_definitions}
      ${BVHShaderGLSL.bvh_ray_functions}

      in vec3 vWorldPosition;
      in vec3 vNormal;
      in mat4 vModelMatrixInverse;
      uniform mat4 modelMatrix; // not declared for fragment shaders by three

      uniform sampler2D envMap;
      uniform mat3 envRotation;
      uniform float envIntensity;
      uniform BVH bvh;
      uniform float ior;
      uniform float dispersion;
      uniform float fresnelPower;
      uniform vec3 tint;
      uniform vec2 resolution;
      uniform mat4 viewMatrixInverse;
      uniform mat4 projectionMatrixInverse;

      // refract in, bounce inside the stone until the ray can leave, return the exit direction (world space)
      vec3 traceThroughStone(vec3 rd, vec3 n, float eta) {
        vec3 dir = refract(rd, n, 1.0 / eta);
        vec3 org = vWorldPosition + dir * 0.001;
        org = (vModelMatrixInverse * vec4(org, 1.0)).xyz;
        dir = normalize((vModelMatrixInverse * vec4(dir, 0.0)).xyz);
        for (int i = 0; i < BOUNCES; i++) {
          uvec4 faceIndices = uvec4(0u);
          vec3 faceNormal = vec3(0.0, 0.0, 1.0);
          vec3 barycoord = vec3(0.0);
          float side = 1.0;
          float dist = 0.0;
          bvhIntersectFirstHit(bvh, org, dir, faceIndices, faceNormal, barycoord, side, dist);
          vec3 hit = org + dir * max(dist - 0.001, 0.0);
          vec3 outDir = refract(dir, faceNormal, eta);
          if (length(outDir) != 0.0) { dir = outDir; break; }
          dir = reflect(dir, faceNormal);
          org = hit + dir * 0.01;
        }
        return normalize((modelMatrix * vec4(dir, 0.0)).xyz);
      }

      vec3 sampleEnv(vec3 dir, vec3 smoothDir) {
        vec2 uv = equirectUv(envRotation * dir);
        vec2 smoothUv = equirectUv(envRotation * smoothDir);
        return textureGrad(envMap, uv, dFdx(smoothUv), dFdy(smoothUv)).rgb * envIntensity;
      }

      void main() {
        vec2 uv = gl_FragCoord.xy / resolution;
        vec3 camDir = (projectionMatrixInverse * vec4(uv * 2.0 - 1.0, 0.0, 1.0)).xyz;
        camDir = normalize((viewMatrixInverse * vec4(camDir, 0.0)).xyz);

        vec3 n = normalize(vNormal);
        vec3 rd = normalize(vWorldPosition - cameraPosition);

        vec3 col;
        #ifdef SINGLE_TRACE
          // phones: trace once; the fire comes from fanning the exit direction per colour (3x cheaper)
          vec3 exitDir = traceThroughStone(rd, n, max(ior, 1.0));
          vec3 fan = normalize(cross(exitDir, n + vec3(0.0001))) * dispersion * 1.4;
          col.r = sampleEnv(normalize(exitDir - fan), camDir).r;
          col.g = sampleEnv(exitDir, camDir).g;
          col.b = sampleEnv(normalize(exitDir + fan), camDir).b;
        #else
          col.r = sampleEnv(traceThroughStone(rd, n, max(ior * (1.0 - dispersion), 1.0)), camDir).r;
          col.g = sampleEnv(traceThroughStone(rd, n, max(ior, 1.0)), camDir).g;
          col.b = sampleEnv(traceThroughStone(rd, n, max(ior * (1.0 + dispersion), 1.0)), camDir).b;
        #endif
        col *= tint;

        // surface reflection (fresnel), strongest at grazing angles on the crown facets
        vec3 refl = sampleEnv(reflect(rd, n), camDir);
        float f = pow(1.0 - max(dot(-rd, n), 0.0), 5.0) * fresnelPower + 0.04;
        col = mix(col, refl, clamp(f, 0.0, 1.0));

        gl_FragColor = vec4(col, 1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
  });
}

export function updateDiamond(material, camera, renderer) {
  const u = material.uniforms;
  renderer.getDrawingBufferSize(u.resolution.value);
  u.viewMatrixInverse.value.copy(camera.matrixWorld);
  u.projectionMatrixInverse.value.copy(camera.projectionMatrixInverse);
}

