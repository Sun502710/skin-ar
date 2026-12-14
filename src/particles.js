// 微生物发光颗粒 · Microbial glow particles
//
// 思路：
//   1. 在模型表面按面积均匀撒 N 个点（MeshSurfaceSampler）
//   2. 每个点算一个"凹陷度"：褶皱、凹处（指缝、肘窝、衣褶）分数高
//   3. 每个点的出现阈值 = 凹陷度为主 + 一点随机噪声
//      → 滑条从 0 往 100 拉时，颗粒先从褶皱里冒出来，再慢慢铺满全身
//   4. 颗粒用自定义 Shader 画成圆点：亮青色核心 + 深青色边缘
//      （普通混合而不是叠加发光，这样在白色海报上也看得清）

import * as THREE from 'three';
import { MeshSurfaceSampler } from 'three/examples/jsm/math/MeshSurfaceSampler.js';
import { mergeVertices } from 'three/examples/jsm/utils/BufferGeometryUtils.js';

// ---------- 每个顶点的凹陷度（0~1，越大越凹） ----------
// 对每个顶点：看相邻顶点相对它的方向在法线上的投影
// 邻居都在法线"上方" → 这里是凹进去的
function computeCavity(geometry) {
  // 只保留位置，焊接 UV 接缝处重复的顶点，才能正确找到相邻关系
  const base = new THREE.BufferGeometry();
  base.setAttribute('position', geometry.attributes.position);
  if (geometry.index) base.setIndex(geometry.index);
  const g = mergeVertices(base, 1e-5);
  g.computeVertexNormals();
  const pos = g.attributes.position;
  const nrm = g.attributes.normal;
  const idx = g.index;
  const n = pos.count;
  const sum = new Float32Array(n);
  const cnt = new Uint16Array(n);
  const a = new THREE.Vector3(), b = new THREE.Vector3(), na = new THREE.Vector3(), d = new THREE.Vector3();
  const addPair = (i, j) => {
    a.fromBufferAttribute(pos, i); b.fromBufferAttribute(pos, j);
    na.fromBufferAttribute(nrm, i);
    d.subVectors(b, a); const len = d.length(); if (len < 1e-9) return;
    sum[i] += na.dot(d) / len; cnt[i]++;
  };
  for (let f = 0; f < idx.count; f += 3) {
    const i0 = idx.getX(f), i1 = idx.getX(f + 1), i2 = idx.getX(f + 2);
    addPair(i0, i1); addPair(i0, i2); addPair(i1, i0); addPair(i1, i2); addPair(i2, i0); addPair(i2, i1);
  }
  let raw = new Float32Array(n);
  for (let i = 0; i < n; i++) raw[i] = cnt[i] ? sum[i] / cnt[i] : 0;
  // 两次邻域平滑，去掉扫描噪声
  for (let it = 0; it < 2; it++) {
    const acc = new Float32Array(n), c = new Uint16Array(n);
    for (let f = 0; f < idx.count; f += 3) {
      const t = [idx.getX(f), idx.getX(f + 1), idx.getX(f + 2)];
      for (const i of t) for (const j of t) { acc[i] += raw[j]; c[i]++; }
    }
    for (let i = 0; i < n; i++) raw[i] = c[i] ? acc[i] / c[i] : raw[i];
  }
  // 归一化到 0~1（用 5%~95% 分位数，避免极端值）
  const sorted = Array.from(raw).sort((x, y) => x - y);
  const lo = sorted[Math.floor(n * 0.05)], hi = sorted[Math.floor(n * 0.95)];
  const colors = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) {
    const v = Math.min(1, Math.max(0, (raw[i] - lo) / Math.max(1e-6, hi - lo)));
    colors[i * 3] = colors[i * 3 + 1] = colors[i * 3 + 2] = v;
  }
  g.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  return g;
}

const vertexShader = /* glsl */ `
  attribute float aThreshold;
  attribute float aSeed;
  uniform float uGrowth;
  uniform float uTime;
  uniform float uSize;
  uniform float uViewportH;
  varying float vAlpha;
  varying float vSeed;
  void main() {
    // 生长：阈值低的先出现，带 0.06 的淡入
    float appear = smoothstep(aThreshold, aThreshold + 0.06, uGrowth * 1.06);
    // 轻微闪烁，像活的东西
    float twinkle = 0.75 + 0.25 * sin(uTime * (1.5 + aSeed * 2.5) + aSeed * 40.0);
    vec4 mv = modelViewMatrix * vec4(position, 1.0);
    gl_Position = projectionMatrix * mv;
    // uSize 是模型局部单位，乘上模型的世界缩放才是真实大小
    float scl = length(modelMatrix[0].xyz);
    // 大小分布：大多数是细小亮点，少数大一些（像星点）
    float sizeVar = 0.35 + 1.6 * pow(aSeed, 3.0);
    float s = uSize * scl * sizeVar * appear * twinkle;
    gl_PointSize = s * uViewportH * projectionMatrix[1][1] * 0.5 / max(0.0001, -mv.z);
    vAlpha = appear;
    vSeed = aSeed;
  }
`;

const fragmentShader = /* glsl */ `
  uniform vec3 uCore;
  uniform vec3 uMid;
  uniform vec3 uEdge;
  varying float vAlpha;
  varying float vSeed;
  void main() {
    vec2 c = gl_PointCoord - 0.5;
    float r = length(c) * 2.0;          // 0 中心 → 1 边缘
    if (r > 1.0) discard;
    // 颜色：中心近白的亮青 → 青 → 外圈深一点的青色光晕
    // （外圈偏深是为了在白色海报上也能看出轮廓）
    vec3 col = mix(uCore, uMid, smoothstep(0.0, 0.3, r));
    col = mix(col, uEdge, smoothstep(0.45, 1.0, r));
    float core = 1.0 - smoothstep(0.18, 0.32, r);
    float halo = exp(-r * r * 5.0) * 0.75;
    float a = clamp(core + halo, 0.0, 1.0) * vAlpha;
    if (a < 0.02) discard;
    gl_FragColor = vec4(col, a);
  }
`;

/**
 * 在 model 的所有 Mesh 表面生成微生物颗粒
 * @param {THREE.Object3D} model  已加载的模型（任意缩放都行）
 * @param {object} opts
 *   count       颗粒数量
 *   size        颗粒直径（模型自身坐标单位，相对模型最长边的比例）
 *   cavityWeight 褶皱优先程度 0~1
 * @returns {{ points: THREE.Points, update(growth, t, viewportH) }}
 */
export function createMicrobeParticles(model, opts = {}) {
  const COUNT = opts.count ?? 60000;
  const CAVITY_W = opts.cavityWeight ?? 0.7;

  model.updateMatrixWorld(true);
  // 模型最长边（模型局部坐标），颗粒大小按它的比例算，和模型单位无关
  const box = new THREE.Box3();
  const meshes = [];
  model.traverse((c) => {
    if (c.isMesh) {
      meshes.push(c);
      c.geometry.computeBoundingBox();
      const bb = c.geometry.boundingBox.clone().applyMatrix4(c.matrixWorld);
      box.union(bb);
    }
  });
  const inv = new THREE.Matrix4().copy(model.matrixWorld).invert();
  box.applyMatrix4(inv);
  const maxDim = Math.max(...box.getSize(new THREE.Vector3()).toArray());
  const sizeLocal = (opts.size ?? 0.007) * maxDim;
  const lift = 0.0015 * maxDim; // 颗粒稍微浮在表面上，避免被皮肤遮住

  // 按每个 mesh 的表面积分配颗粒数
  const areaOf = (geo) => {
    const p = geo.attributes.position; const ix = geo.index;
    const A = new THREE.Vector3(), B = new THREE.Vector3(), C = new THREE.Vector3();
    const tri = new THREE.Triangle(); let s = 0;
    const n = ix ? ix.count : p.count;
    for (let i = 0; i < n; i += 3) {
      const a = ix ? ix.getX(i) : i, b = ix ? ix.getX(i + 1) : i + 1, c = ix ? ix.getX(i + 2) : i + 2;
      A.fromBufferAttribute(p, a); B.fromBufferAttribute(p, b); C.fromBufferAttribute(p, c);
      tri.set(A, B, C); s += tri.getArea();
    }
    return s;
  };
  const areas = meshes.map((m) => areaOf(m.geometry));
  const totalArea = areas.reduce((x, y) => x + y, 0) || 1;

  const positions = new Float32Array(COUNT * 3);
  const thresholds = new Float32Array(COUNT);
  const seeds = new Float32Array(COUNT);
  const score = new Float32Array(COUNT);

  const p = new THREE.Vector3(), nm = new THREE.Vector3(), col = new THREE.Color();
  const toModel = new THREE.Matrix4();
  const nMat = new THREE.Matrix3();
  let k = 0;
  meshes.forEach((mesh, mi) => {
    const n = mi === meshes.length - 1 ? COUNT - k : Math.round(COUNT * areas[mi] / totalArea);
    if (n <= 0) return;
    const g = computeCavity(mesh.geometry);
    const sampler = new MeshSurfaceSampler(new THREE.Mesh(g)).build();
    // mesh 局部坐标 → model 局部坐标
    toModel.multiplyMatrices(inv, mesh.matrixWorld);
    nMat.getNormalMatrix(toModel);
    for (let i = 0; i < n && k < COUNT; i++, k++) {
      sampler.sample(p, nm, col);
      p.applyMatrix4(toModel);
      nm.applyMatrix3(nMat).normalize();
      p.addScaledVector(nm, lift);
      positions.set([p.x, p.y, p.z], k * 3);
      const seed = Math.random();
      seeds[k] = seed;
      // 凹陷度为主 + 随机，分数越高越早出现
      score[k] = col.r * CAVITY_W + Math.random() * (1 - CAVITY_W);
    }
    g.dispose();
  });

  // 按分数排名换成 0~1 的阈值：保证滑条每走 1%，就有大约 1% 的颗粒出现
  const order = Array.from({ length: k }, (_, i) => i).sort((a, b) => score[b] - score[a]);
  order.forEach((idx, rank) => { thresholds[idx] = rank / k; });

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions.subarray(0, k * 3), 3));
  geo.setAttribute('aThreshold', new THREE.BufferAttribute(thresholds.subarray(0, k), 1));
  geo.setAttribute('aSeed', new THREE.BufferAttribute(seeds.subarray(0, k), 1));

  const material = new THREE.ShaderMaterial({
    uniforms: {
      uGrowth: { value: 0 },
      uTime: { value: 0 },
      uSize: { value: sizeLocal },
      uViewportH: { value: 1000 },
      uCore: { value: new THREE.Color(opts.core ?? 0xe6ffff) },
      uMid: { value: new THREE.Color(opts.mid ?? 0x2fe6f0) },
      uEdge: { value: new THREE.Color(opts.edge ?? 0x0a7d8c) },
    },
    vertexShader,
    fragmentShader,
    transparent: true,
    depthWrite: false,
  });

  const points = new THREE.Points(geo, material);
  points.frustumCulled = false;
  points.renderOrder = 2;
  model.add(points);

  return {
    points,
    count: k,
    update(growth, t, viewportH) {
      material.uniforms.uGrowth.value = growth;
      material.uniforms.uTime.value = t;
      if (viewportH) material.uniforms.uViewportH.value = viewportH;
    },
  };
}
