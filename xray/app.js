// 手机水下透视画面。几何计算在 optics.js；这里管画面、镜头、姿态和按钮。
// 全部用水塘坐标：米，x 向右，y 离岸向前，z 向上，水面 z = 0。
// 缩小版（1:6、1:20）不缩模型，而是把人放大：手机高度乘以比例。折射角度只看比例，所以不受影响。
{
const $ = id => document.getElementById(id), O = window.Optics, T3 = window.THREE;
const COLOR = { soft: '#8d5f40', hard: '#dcc188', snag: '#b06cff', unsure: '#8b9a99', fish: '#ffd23f' };
const DEG = Math.PI / 180;

// ---------- 着色器 ----------
const BEND = `
uniform vec3 eye; uniform float bend;
vec3 look(vec3 p){                       // 和 optics.js 的 apparent() 相同
  if(bend<.5||p.z>-.001||eye.z<.01) return p;
  vec2 v=p.xy-eye.xy; float R=length(v), d=-p.z, h=eye.z; if(R<1e-4) return p;
  float lo=0., hi=R;
  for(int i=0;i<18;i++){ float m=(lo+hi)*.5;
    if(m/length(vec2(m,h))<1.333*(R-m)/length(vec2(R-m,d))) lo=m; else hi=m; }
  float r=(lo+hi)*.5; vec3 s=vec3(eye.xy+v/R*r,0.);
  return s+normalize(s-eye)*length(vec2(R-r,d)); }`;
const PLACE = `
  vec4 w=vec4(position,1.);
  #ifdef USE_INSTANCING
  w=instanceMatrix*w;
  #endif
  w=modelMatrix*w; P=w.xyz; gl_Position=projectionMatrix*viewMatrix*vec4(look(P),1.);`;
const shared = { eye: { value: new T3.Vector3(0, -8, 1.6) }, bend: { value: 1 } };
const LIGHT = 'float lit=.62+.38*max(0.,dot(normalize(N),normalize(vec3(-.4,-.5,.8))));';

const bottomMat = new T3.ShaderMaterial({
  uniforms: { ...shared, half_: { value: 6 } }, transparent: true, side: T3.DoubleSide, vertexColors: true,
  vertexShader: `${BEND} attribute float seen; varying vec3 P,N,C; varying float K; void main(){ N=normal; C=color; K=seen; ${PLACE} }`,
  fragmentShader: `uniform float half_; varying vec3 P,N,C; varying float K; void main(){ ${LIGHT}
    float edge=min(half_-abs(P.x),half_-abs(P.y)), a=.9*smoothstep(-.1,.7,edge);
    vec3 c=mix(C*lit,vec3(.02,.2,.23),clamp((-P.z-1.)*.12,0.,.5));
    float z=P.z*2., f=abs(fract(z-.5)-.5)/max(fwidth(z),1e-4);       // 每 0.5 米一条等深线
    c=mix(c,vec3(.95,1.,.98),(1.-smoothstep(.3,1.2,f))*.4*(1.-smoothstep(.25,.6,fwidth(z))));
    float u=1.-smoothstep(.2,.8,K);                                    // 没测到的地方：斜纹，偏暗
    c=mix(c,c*mix(.45,.75,step(.5,fract((P.x+P.y)*1.6))),u); gl_FragColor=vec4(c,a*(1.-.25*u)); }` });
const solid = (hex, extra = {}) => new T3.ShaderMaterial({
  uniforms: { ...shared, tint: { value: new T3.Color(hex) }, glow: { value: extra.glow || 0 } }, side: T3.DoubleSide,
  vertexShader: `${BEND} varying vec3 P,N; void main(){ N=mat3(modelMatrix)*normal; ${PLACE} }`,
  fragmentShader: `uniform vec3 tint; uniform float glow; varying vec3 P,N; void main(){ ${LIGHT} gl_FragColor=vec4(tint*mix(lit,1.,glow),1.); }` });
const flat = (hex, opacity = 1, depth = false) => new T3.ShaderMaterial({
  uniforms: { ...shared, tint: { value: new T3.Color(hex) }, a: { value: opacity } }, transparent: true, side: T3.DoubleSide, depthTest: depth, depthWrite: false,
  vertexShader: `${BEND} varying vec3 P; void main(){ ${PLACE} }`,
  fragmentShader: 'uniform vec3 tint; uniform float a; varying vec3 P; void main(){ gl_FragColor=vec4(tint,a); }' });

// ---------- 场景 ----------
const R = new T3.WebGLRenderer({ canvas: $('c'), antialias: true, alpha: true, preserveDrawingBuffer: !!window.TEST });
R.setPixelRatio(Math.min(devicePixelRatio, 2)); R.setClearColor(0, 0);
const scene = new T3.Scene(), cam = new T3.PerspectiveCamera(60, 1, 0.05, 200);
cam.up.set(0, 0, 1);
const under = new T3.Group(), surface = new T3.Group(), backdrop = makeBackdrop();
scene.add(backdrop, under, surface);

let S, targets = [], pick = 0, fishes = [], podRings = [], targetGroup, landGroup;
function add(group, geo, mat, order = 0) { const m = new T3.Mesh(geo, mat); m.frustumCulled = false; m.renderOrder = order; group.add(m); return m; }

// 演示用的湖面：天、对岸树线、水波。全是画的，没有数据。
function makeBackdrop() {
  const m = new T3.Mesh(new T3.PlaneGeometry(2, 2), new T3.ShaderMaterial({
    depthTest: false, depthWrite: false, uniforms: { eye: shared.eye, inv: { value: new T3.Matrix4() }, t: { value: 0 } },
    vertexShader: 'uniform mat4 inv; varying vec3 D; void main(){ vec4 a=inv*vec4(position.xy,1.,1.); D=a.xyz/a.w; gl_Position=vec4(position.xy,1.,1.); }',
    fragmentShader: `varying vec3 D; uniform vec3 eye; uniform float t;
      float h(vec2 p){ return fract(sin(dot(p,vec2(127.1,311.7)))*43758.5); }
      float n(vec2 p){ vec2 i=floor(p),f=fract(p); f=f*f*(3.-2.*f); return mix(mix(h(i),h(i+vec2(1,0)),f.x),mix(h(i+vec2(0,1)),h(i+vec2(1,1)),f.x),f.y); }
      vec3 sky(float e){ return mix(vec3(.93,.86,.74),vec3(.36,.6,.74),smoothstep(0.,.5,e)); }
      float ridge(float a){ return .035+.03*n(vec2(a*5.,1.))+.012*n(vec2(a*42.,4.))+.006*n(vec2(a*130.,9.)); }
      void main(){ vec3 d=normalize(D); float a=atan(d.x,d.y); vec3 c;
        if(d.z>0.){ c=sky(d.z); float r=ridge(a); c=mix(mix(vec3(.13,.24,.2),vec3(.24,.36,.3),d.z/r),c,smoothstep(r-.003,r+.003,d.z)); }
        else { vec2 p=eye.xy-d.xy*eye.z/min(d.z,-.004); float far=length(p-eye.xy), k=1./(1.+far*.09);
          vec2 q=p*vec2(1.1,2.4); float w=n(q*1.3+t*.35)+.5*n(q*3.1-t*.6)+.25*n(q*7.+t); w=(w-.87)*k;
          float e=clamp(-d.z+w*.22,.0,1.), f=.04+.96*pow(1.-e,5.);
          vec3 refl=sky(e); refl=mix(vec3(.16,.28,.24),refl,smoothstep(.05,.1,e+w*.1));
          c=mix(vec3(.05,.21,.21),refl,f); c+=.10*max(0.,w); }
        gl_FragColor=vec4(c,1.); }` }));
  m.frustumCulled = false; m.renderOrder = -10; return m;
}

function build(data) {
  S = data;
  const A = S.axis, n = A.length, q = S.class_axis.length, B = S.sonar.bottom, M = S.sonar.material, C = S.sonar.confidence;
  const kind = (i, j) => C[i][j] < 0.6 ? 'unsure' : M[i][j] === 0 ? 'soft' : M[i][j] >= 3 ? 'snag' : 'hard';
  const col = Object.fromEntries(Object.entries(COLOR).map(([k, v]) => [k, new T3.Color(v)]));
  const pos = [], cs = [], seen = [], ix = [];
  for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) {
    pos.push(A[i], A[j], B[i][j]); seen.push(S.sonar.bottom_seen[i][j]);
    const f = a => Math.max(0, Math.min(q - 1.001, (a + S.half) / (2 * S.half) * q - 0.5));
    const u = f(A[i]), v = f(A[j]), a = u | 0, b = v | 0, s = u - a, t = v - b, c = [0, 0, 0];
    for (const [x, y, w] of [[a, b, (1 - s) * (1 - t)], [a + 1, b, s * (1 - t)], [a, b + 1, (1 - s) * t], [a + 1, b + 1, s * t]]) {
      const k = col[kind(x, y)]; c[0] += k.r * w; c[1] += k.g * w; c[2] += k.b * w;
    }
    cs.push(...c);
    if (i && j) { const p = i * n + j; ix.push(p - n - 1, p - 1, p, p - n - 1, p, p - n); }
  }
  const g = new T3.BufferGeometry();
  g.setAttribute('position', new T3.Float32BufferAttribute(pos, 3)); g.setAttribute('color', new T3.Float32BufferAttribute(cs, 3));
  g.setAttribute('seen', new T3.Float32BufferAttribute(seen, 1)); g.setIndex(ix); g.computeVertexNormals();
  bottomMat.uniforms.half_.value = S.half; add(under, g, bottomMat, 1);

  const st = S.sonar.structure.filter(p => p[3] >= 3), m4 = new T3.Matrix4();
  if (st.length) {
    // 位置照数据画；大小和角度随便变一点，免得看起来像整齐的珠子
    const im = new T3.InstancedMesh(new T3.OctahedronGeometry(0.1, 0), solid(COLOR.snag), st.length), e = new T3.Euler();
    st.forEach((p, i) => { const s = 0.7 + 0.6 * ((i * 0.618) % 1); m4.makeRotationFromEuler(e.set(i * 2.1, i * 1.3, i * 0.7)); m4.scale(v3.set(s, s, s * 1.5)); m4.setPosition(p[0], p[1], p[2]); im.setMatrixAt(i, m4); });
    im.frustumCulled = false; im.renderOrder = 2; under.add(im);
  }
  const fg = fishShape(), smooth = L => L.map((_, i) => { const w = L.slice(Math.max(0, i - 2), i + 3); return [0, 1, 2].map(k => w.reduce((s, p) => s + p[k], 0) / w.length); });
  fishes = S.sonar.fish.map(f => {
    return { start: f.start, xyz: smooth(f.xyz), mesh: add(under, fg, solid(COLOR.fish, { glow: 0.55 }), 3), tag: tag('fish') };
  });

  const h = S.half, frame = new T3.Shape([[-h, -h], [h, -h], [h, h], [-h, h]].map(p => new T3.Vector2(...p)));
  const e = h - 0.05; frame.holes.push(new T3.Path([[-e, -e], [e, -e], [e, e], [-e, e]].map(p => new T3.Vector2(...p))));
  add(surface, new T3.ShapeGeometry(frame), flat('#ffffff', 0.55), 5);
  S.sonar.pods.forEach((p, i) => {
    const b = add(surface, new T3.SphereGeometry(0.16, 20, 14), solid('#ffffff', { glow: 0.3 }), 6); b.scale.z = 0.7; b.position.set(p[0], p[1], 0.1);
    const ring = add(surface, new T3.RingGeometry(0.93, 1, 48), flat('#ffffff', 0.5), 5); ring.position.set(p[0], p[1], 0.01); podRings.push(ring);
    tagAt(tag('pod', String(i + 1)), () => [p[0], p[1], 0.35]);
  });

  targetGroup = new T3.Group(); surface.add(targetGroup);
  [[0, 0.22, '#ff4b33'], [0.22, 0.46, '#ffffff'], [0.46, 0.72, '#ff4b33'], [0.72, 0.8, '#ffffff']].forEach(([a, b, c]) => { add(targetGroup, new T3.RingGeometry(a, b, 48), flat(c, 0.92), 7).position.z = 0.01; });
  const pole = add(targetGroup, new T3.CylinderGeometry(0.025, 0.025, 1.1, 8), flat('#ff4b33', 0.95), 8); pole.rotation.x = Math.PI / 2; pole.position.z = 0.55;
  // 从靶子竖直向下的线：直线，穿过水面后看起来会歪，那就是折射
  targetGroup.plumb = add(targetGroup, new T3.CylinderGeometry(0.02, 0.02, 1, 6, 40), flat('#ffffff', 0.7), 4); targetGroup.plumb.rotation.x = Math.PI / 2;
  targetGroup.tag = tag('target');
  landGroup = new T3.Group(); surface.add(landGroup);
  targets = O.pickTargets(S.sonar, S.half);
  setTarget(0);
}
function fishShape() {
  const s = new T3.Shape(); s.moveTo(0.5, 0); s.bezierCurveTo(0.25, 0.2, -0.1, 0.17, -0.3, 0.03); s.lineTo(-0.5, 0.16); s.lineTo(-0.44, 0); s.lineTo(-0.5, -0.16); s.lineTo(-0.3, -0.03); s.bezierCurveTo(-0.1, -0.17, 0.25, -0.2, 0.5, 0);
  const g = new T3.ExtrudeGeometry(s, { depth: 0.07, bevelEnabled: true, bevelSize: 0.03, bevelThickness: 0.05, bevelSegments: 3, curveSegments: 10 });
  g.translate(0, 0, -0.035); g.rotateX(Math.PI / 2); return g;            // 头朝 +x，背朝 +z
}

// ---------- 文字标签 ----------
const tags = [];
function tag(cls, text = '') { const e = document.createElement('span'); e.className = cls; e.textContent = text; e.hidden = true; $('tags').append(e); return e; }
function tagAt(e, where) { tags.push({ e, where }); return e; }
function setText(e, s) { if (e.textContent !== s) e.textContent = s; }
const v3 = new T3.Vector3();
function placeTag(e, p, W, H) {                                             // p 是水塘坐标，null 就隐藏
  if (p) { v3.set(...(shared.bend.value ? O.apparent(eyeNow(), p) : p)).project(cam); p = v3.z < 1 && Math.abs(v3.x) < 1 && Math.abs(v3.y) < 1; }
  e.hidden = !p;
  if (p) e.style.transform = `translate(${((v3.x + 1) * W / 2).toFixed(1)}px,${((1 - v3.y) * H / 2).toFixed(1)}px) translate(-50%,-130%)`;
}
// 看着水面上 d 米外的一点，手机上下歪 1°，画面在水面上会差多少米
const perDegree = d => O.slipPerDegree(st.eye[2], d);
const metres = d => d < 10 ? d.toFixed(1) : String(Math.round(d));

// ---------- 状态 ----------
// eye：手机在水塘坐标里的位置（z 是真实高度 × 比例）。yaw：手机水平方向转到水塘方向的角度。
const st = { live: false, k: 1, eye: [0, -8.6, 2], yaw: 0, look: { yaw: 0, pitch: -14 * DEG }, height: 1.5, fov: 62, ori: null, step: null, lands: [], marks: [], see: true, placed: false };
try { st.fov = +localStorage.getItem('opensonar.fov') || 62; } catch (e) { /* 存不了就用默认值 */ }
const eyeNow = () => st.eye;
// 人的位置一变，以前记的落点就不准了，一起清掉
const setEye = (x, y) => { st.eye = [x, y, st.height * st.k]; if (st.lands.length) { st.lands = []; drawLands(); } };

function setTarget(i) {
  if (!targets.length) return;
  pick = i % targets.length; const t = targets[pick], h = S.half, n = S.axis.length;
  targetGroup.position.set(t.x, t.y, 0);
  if (!st.live) st.look.yaw = 0.7 * Math.atan2(t.x - st.eye[0], t.y - st.eye[1]);
  const at = a => Math.max(0, Math.min(n - 1, Math.round((a + h) / (2 * h) * n - 0.5)));
  t.bottom = -S.sonar.bottom[at(t.x)][at(t.y)];
  targetGroup.plumb.scale.y = t.bottom; targetGroup.plumb.position.z = -t.bottom / 2;
  st.lands = []; drawLands();
  say(`靶子放在这 20 秒里鱼多的地方，鱼约 ${metres(t.depth)} 米深，水深约 ${metres(t.bottom)} 米。`);
}
const say = s => setText($('say'), s);

// ---------- 落点 ----------
function missText(m) {
  const a = Math.abs(m.far) < 0.15 ? '' : `${m.far > 0 ? '远了' : '近了'} ${Math.abs(m.far).toFixed(1)} 米`;
  const b = Math.abs(m.right) < 0.15 ? '' : `偏${m.right > 0 ? '右' : '左'} ${Math.abs(m.right).toFixed(1)} 米`;
  return [a, b].filter(Boolean).join('，') || '正中靶心';
}
function addLand(p) {
  const t = targets[pick]; st.lands = [...st.lands, { p, m: O.miss(st.eye, [t.x, t.y], p) }].slice(-5); drawLands();
  const L = st.lands, avg = k => L.reduce((s, l) => s + l.m[k], 0) / L.length;
  const slip = st.live ? `手机歪 1° 就会差 ${metres(perDegree(Math.hypot(p[0] - st.eye[0], p[1] - st.eye[1])))} 米，远近只供参考。` : '';
  say((L.length === 1 ? `这一杆${missText(L[0].m)}。` : `这一杆${missText(L[L.length - 1].m)}。最近 ${L.length} 杆平均${missText({ far: avg('far'), right: avg('right') })}。`) + slip);
}
function drawLands() {
  if (!landGroup) return;
  landGroup.children.forEach(o => { o.geometry.dispose(); o.material.dispose(); }); landGroup.clear();
  document.querySelectorAll('#tags .land').forEach(e => e.remove());
  for (let i = tags.length; i--;) if (tags[i].e.className === 'land') tags.splice(i, 1);
  st.lands.forEach((l, i) => {
    const last = i === st.lands.length - 1, a = last ? 1 : 0.55;
    for (const turn of [1, -1]) { const x = add(landGroup, new T3.PlaneGeometry(0.75, 0.13), flat('#ffffff', a), 9); x.position.set(l.p[0], l.p[1], 0.02); x.rotation.z = turn * Math.PI / 4; }
    if (!last) return;
    const t = targets[pick], dx = t.x - l.p[0], dy = t.y - l.p[1], d = Math.hypot(dx, dy);
    const line = add(landGroup, new T3.PlaneGeometry(d, 0.06), flat('#ffffff', 0.8), 8); line.position.set((t.x + l.p[0]) / 2, (t.y + l.p[1]) / 2, 0.015); line.rotation.z = Math.atan2(dy, dx);
    tagAt(tag('land', `落点 ${missText(l.m)}`), () => [l.p[0], l.p[1], 0]);
  });
}

// ---------- 镜头朝向 ----------
const quat = new T3.Quaternion();
function pointCamera(W, H) {
  if (st.live) {
    if (st.ori) { quat.set(...O.cameraQuat(...st.ori, st.yaw)); cam.quaternion.slerp(quat, 0.55); }
    const v = $('v'); cam.fov = O.screenFov(st.fov, v.videoWidth || H, v.videoHeight || W, W, H);
  } else {
    const { yaw, pitch } = st.look; cam.position.set(0, 0, 0); cam.up.set(0, 0, 1);
    cam.lookAt(Math.sin(yaw) * Math.cos(pitch), Math.cos(yaw) * Math.cos(pitch), Math.sin(pitch)); cam.fov = W < H ? 62 : 46;
  }
  cam.position.set(...st.eye); cam.aspect = W / H; cam.updateProjectionMatrix(); cam.updateMatrixWorld();
  shared.eye.value.copy(cam.position);
}
const forward = yaw => O.rotate(O.cameraQuat(...st.ori, yaw), [0, 0, -1]);
// 准星指着的水面，以手机脚下为原点、手机自己的水平方向为准（水塘坐标的长度）
const aimFoot = () => st.ori && O.hitWater([0, 0, st.height * st.k], forward(0));

// ---------- 画一帧 ----------
let clock = 0, last = 0;
function draw(t) {
  const c = $('c'), W = c.clientWidth, H = c.clientHeight, ratio = R.getPixelRatio();
  if (!W || !H) return;
  if (c.width !== Math.floor(W * ratio) || c.height !== Math.floor(H * ratio)) R.setSize(W, H, false);
  pointCamera(W, H);
  backdrop.visible = !st.live;
  backdrop.material.uniforms.inv.value.multiplyMatrices(new T3.Matrix4().extractRotation(cam.matrixWorld), cam.projectionMatrixInverse); backdrop.material.uniforms.t.value = t;
  const shown = !st.live || st.placed; under.visible = shown && st.see; surface.visible = shown;
  if (S) {
    const fr = (t * S.frame_rate) % (S.n_frames - 1), near = [];
    for (const f of fishes) {
      const x = fr - f.start, on = x >= 0 && x <= f.xyz.length - 1 && under.visible; f.mesh.visible = on; f.at = null;
      if (!on) continue;
      const g = y => { const i = Math.max(0, Math.min(f.xyz.length - 2, Math.floor(y))), s = Math.max(0, Math.min(1, y - i)); return f.xyz[i].map((a, k) => a + (f.xyz[i + 1][k] - a) * s); };
      const p = g(x), a = g(x - 2), b = g(x + 2), dist = Math.hypot(p[0] - st.eye[0], p[1] - st.eye[1]);
      f.mesh.position.set(...p); f.mesh.scale.setScalar(Math.max(0.4, dist * 0.05)); f.mesh.rotation.z = Math.atan2(b[1] - a[1], b[0] - a[0]) + 0.2 * Math.sin(t * 5 + f.start);
      f.at = p; near.push([dist, f]);
    }
    near.sort((a, b) => a[0] - b[0]);
    fishes.forEach(f => { const on = near.slice(0, 3).some(n => n[1] === f); if (on) setText(f.tag, `${metres(-f.at[2])} 米深`); placeTag(f.tag, on ? f.at : null, W, H); });
    podRings.forEach((r, i) => { const s = (t * 0.45 + i * 0.2) % 1; r.scale.setScalar(0.2 + s * 1.1); r.material.uniforms.a.value = 0.6 * (1 - s); });
    const T = targets[pick];
    if (T) { setText(targetGroup.tag, `靶子 ${metres(Math.hypot(T.x - st.eye[0], T.y - st.eye[1]))} 米`); placeTag(targetGroup.tag, shown ? [T.x, T.y, 1.1] : null, W, H); }
    targetGroup.plumb.visible = st.see;
    for (const g of tags) placeTag(g.e, shown ? g.where() : null, W, H);
  }
  R.render(scene, cam);
}
function loop(ms) { clock += Math.min(0.1, (ms - last) / 1000); last = ms; draw(clock); requestAnimationFrame(loop); }

// ---------- 一步一步的提示 ----------
const markSpot = i => S.sonar.pods[i];
const real = d => { const m = d / st.k; return m < 1 ? `${Math.round(m * 100)} 厘米` : `${m.toFixed(1)} 米`; };
const STEPS = {
  near: ['把准星对准水塘近边的正中间，就是离你最近的那条边。', '放在这'],
  m1: ['准星对准左边的标记（1 号浮标的位置）。', '对准了'],
  m2: ['现在对准右边的标记（2 号浮标的位置）。脚别动。', '对准了'],
  check: ['准星对准任意一个标记的水面位置，我来报偏了多少。', '报误差'],
  fovA: ['找一个 5 米外的小东西，放到准星正中。', '对准了'],
  fovB: ['竖直转手机，让同一个东西正好落在黄线上。', '压线了'],
  land: ['饵落水后，点一下屏幕上的落点。', '用准星位置'],
};
const EDGE = 0.7;                                                            // 黄线离中心：半个屏幕高的 0.7
const line = document.createElement('div'); line.style.cssText = `position:fixed;left:20%;right:20%;top:${50 - EDGE * 50}%;height:3px;background:#ffd84a;pointer-events:none`; line.hidden = true; document.body.append(line);
function step(name) {
  st.step = name; $('ask').hidden = !name; $('bar').hidden = !!name; $('set').hidden = true;
  $('aim').toggleAttribute('hidden', !name || name === 'fovB'); line.hidden = name !== 'fovB';
  if (name) { $('ask-text').textContent = STEPS[name][0]; $('ask-ok').textContent = STEPS[name][1]; }
}
const again = s => { $('ask-text').textContent = s; };
function confirmStep() {
  const s = st.step;
  if (s === 'land') { const f = new T3.Vector3(); cam.getWorldDirection(f); return landAt(f); }
  if (!st.ori) return again('还没收到手机的转动数据，请刷新页面重试。');
  if (s === 'fovA') { st.fovRay = forward(0); return step('fovB'); }
  if (s === 'fovB') {
    const angle = O.riseInView(O.cameraQuat(...st.ori, 0), st.fovRay);
    if (angle <= 0) return again('方向反了：镜头往下转，东西才会升到黄线上。');
    const v = $('v'), W = innerWidth, H = innerHeight, f = O.longFovFrom(angle, EDGE * H / 2, v.videoWidth || H, v.videoHeight || W, W, H);
    if (!(f > 35 && f < 125)) return again('算出来的视角不合理，可能换了东西。请取消后重做。');
    st.fov = f; try { localStorage.setItem('opensonar.fov', f.toFixed(2)); } catch (e) { /* 下次重做 */ }
    step(null); return say(`镜头视角校准好了：长边 ${f.toFixed(0)}°。`);
  }
  const g = aimFoot(); if (!g) return again('准星要指着水面或地面，请把手机往下压一点。');
  if (s === 'near') {
    const yaw = Math.PI / 2 - Math.atan2(g[1], g[0]), r = O.solveOneMark(g, [0, -S.half], yaw);
    st.yaw = yaw; setEye(r.x, r.y); st.placed = true; step(null); return say('放好了。看着水面转手机，人别走动。');
  }
  if (s === 'm1') { st.marks = [g]; return step('m2'); }
  if (s === 'm2') {
    const r = O.solveTwoMarks(st.marks[0], g, markSpot(0), markSpot(1), st.height * st.k), h = r && r.h / st.k;
    if (!r || r.scale < 0.5 || r.scale > 2) return again(`两次对准的距离和实际差太多。两个标记应该相距 ${real(6)}，请取消后重做。`);
    st.height = h; showHeight(); st.yaw = r.yaw; setEye(r.x, r.y); st.placed = true; step(null);
    return say(`对准了，算出手机高度 ${h.toFixed(2)} 米。差得多就重做；再用“考一下”对 3 号标记，看准不准。`);
  }
  if (s === 'check') {
    const p = O.hitWater(st.eye, forward(st.yaw)); if (!p) return again('准星要指着水面或地面。');
    const best = S.sonar.pods.map((q, i) => ({ i, d: Math.hypot(q[0] - p[0], q[1] - p[1]) })).sort((a, b) => a.d - b.d)[0];
    const q = markSpot(best.i), D = Math.hypot(q[0] - st.eye[0], q[1] - st.eye[1]); step(null);
    return say(`按 ${best.i + 1} 号标记算，偏了 ${real(best.d)}；它离你 ${real(D)}，这个距离上手机歪 1° 就会差 ${real(perDegree(D))}。`);
  }
}
function landAt(dir) {
  const p = O.hitWater(st.eye, [dir.x, dir.y, dir.z]); if (!p) return again(dir.z < 0 ? '角度太低，测不准。站高一点，或者记近一点的落点。' : '那里是天空，请点水面。');
  step(null); addLand(p);
}

// ---------- 镜头和转动数据 ----------
let perms = null, need = null;                                               // 发布页面的授权；直接开网页时没有
const asked = (async () => {
  try {
    perms = window.claude && window.claude.use ? await window.claude.use('permissions') : null;
    if (perms) need = [await perms.state('camera'), await perms.state('motion')];
  } catch (e) { perms = null; }
})();
function onTurn(e) {
  if (e.alpha === null || e.beta === null) return;
  const a = screen.orientation && typeof screen.orientation.angle === 'number' ? screen.orientation.angle : (window.orientation || 0);
  st.ori = [e.alpha, e.beta, e.gamma, a];
}
const fail = s => { $('err').textContent = s; $('go-cam').disabled = false; };
async function openCamera() {
  $('err').textContent = ''; $('go-cam').disabled = true;
  // iPhone 只在手指点下的那一刻允许申请转动数据，所以必须排在所有 await 前面
  const ask = E => E && E.requestPermission ? E.requestPermission() : null;
  const turn = Promise.resolve(ask(window.DeviceOrientationEvent) || ask(window.DeviceMotionEvent) || 'granted')
    .catch(() => ask(window.DeviceMotionEvent)).catch(() => 'denied');
  if (perms && need && need.some(s => s !== 'granted' && s !== 'unavailable')) {
    try { await perms.request(['camera', 'motion']); } catch (e) { /* 下面会报具体原因 */ }
  }
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) return fail('这里打不开镜头。请用手机的 Safari 或 Chrome 打开这个页面。');
  let stream;
  try { stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1080 } } }); }
  catch (e) {
    return fail(e.name === 'NotFoundError' ? '这台设备没有找到镜头，可以先看演示。'
      : '镜头没有打开。如果是在 Claude App 里，请改用手机的 Safari 打开；如果刚点了允许，页面刷新后再点一次。');
  }
  const stop = () => stream.getTracks().forEach(t => t.stop());
  if (await turn !== 'granted') { stop(); return fail('没有拿到手机的转动数据，画面对不准。请刷新页面，再点一次并选“允许”。'); }
  addEventListener('deviceorientation', onTurn);
  await new Promise(r => setTimeout(r, 1200));
  if (!st.ori) { stop(); removeEventListener('deviceorientation', onTurn); return fail('这台设备不提供转动数据。请用手机打开，或者先看演示。'); }
  const v = $('v'); v.srcObject = stream; v.hidden = false; await playVideo();
  stream.getVideoTracks()[0].addEventListener('ended', () => say('镜头断开了，请刷新页面重新打开。'));
  $('go-cam').disabled = false; st.live = true; st.lands = []; drawLands(); setSize(1); enter(); $('set').hidden = false; $('bar').hidden = true;
}
// 自动播放被拦，或者切到别的 App 再回来，镜头画面会停住；下次点屏幕或回到页面时接着放
async function playVideo() { const v = $('v'); if (v.srcObject && v.paused) try { await v.play(); } catch (e) { say('镜头画面停住了，点一下屏幕继续。'); } }
document.addEventListener('pointerdown', playVideo, true);
document.addEventListener('visibilitychange', () => { if (!document.hidden) playVideo(); });
function enter() {
  $('start').hidden = true; $('bar').hidden = false; $('set-cam').hidden = !st.live; $('b-set').textContent = st.live ? '对准' : '高度';
  if (!st.live) { st.height = 2; showHeight(); setEye(0, -8.6); st.placed = true; }
}
function setSize(k) {
  if (st.k !== k) st.placed = false;
  st.k = k; setEye(st.eye[0], st.eye[1]);
  document.querySelectorAll('#size button').forEach(b => b.setAttribute('aria-pressed', +b.dataset.k === k));
  $('size-tip').textContent = `${k === 1 ? '在水边用这个。' : k === 6 ? '在客厅地板上就能试，画面里的米数仍按真水塘算。' : '在桌面上就能试，画面里的米数仍按真水塘算。'}标记放成正方形，边长 ${real(6)}；左前是 1 号，右前是 2 号，后面右边 3 号、左边 4 号。`;
}
function showHeight() { $('height').value = st.height; $('height-out').textContent = `${st.height.toFixed(2)} 米`; }

// ---------- 按钮 ----------
const toggle = (id, f) => { $(id).onclick = () => { const on = $(id).getAttribute('aria-pressed') !== 'true'; $(id).setAttribute('aria-pressed', on); f(on); }; };
$('go-cam').onclick = () => openCamera().catch(e => { console.error(e); fail('镜头没有打开，请刷新页面重试。'); });
$('go-demo').onclick = enter;
toggle('b-see', on => { st.see = on; });
toggle('b-bend', on => { shared.bend.value = on ? 1 : 0; say(on ? '画面按水面折射画，和眼睛看进水里的方向一致。' : '折射关了。水里的东西会画得比眼睛看到的更低。'); });
$('b-next').onclick = () => setTarget(pick + 1);
$('b-land').onclick = () => { if (st.placed) step('land'); else say('水塘还没放好，先点“对准”，再记落点。'); };
$('b-set').onclick = () => { $('set').hidden = false; $('bar').hidden = true; };
$('s-close').onclick = () => { $('set').hidden = true; $('bar').hidden = false; if (st.live && !st.placed) say('水塘还没放，点“对准”。'); };
$('s-near').onclick = () => step('near'); $('s-two').onclick = () => step('m1'); $('s-fov').onclick = () => step('fovA');
$('s-check').onclick = () => { if (st.placed) step('check'); else { $('s-close').click(); say('先用两个标记对准，才能考。'); } };
$('ask-no').onclick = () => step(null); $('ask-ok').onclick = confirmStep;
$('height').oninput = e => { st.height = +e.target.value; showHeight(); setEye(st.eye[0], st.eye[1]); };
document.querySelectorAll('#size button').forEach(b => { b.onclick = () => setSize(+b.dataset.k); });
let drag = null; const c = $('c');
c.onpointerdown = e => {
  if (st.step === 'land') { const d = new T3.Vector3(e.clientX / innerWidth * 2 - 1, 1 - e.clientY / innerHeight * 2, 0.5).unproject(cam).sub(cam.position).normalize(); return landAt(d); }
  drag = [e.clientX, e.clientY]; c.setPointerCapture(e.pointerId);
};
c.onpointerup = c.onpointercancel = () => { drag = null; };
c.onpointermove = e => {
  if (!drag || st.live) return;
  st.look.yaw -= (e.clientX - drag[0]) * 0.0035; st.look.pitch = Math.max(-1.4, Math.min(0.3, st.look.pitch + (e.clientY - drag[1]) * 0.0035)); drag = [e.clientX, e.clientY];
};

fetch('scene.json').then(r => { if (!r.ok) throw new Error(r.status); return r.json(); }).then(d => {
  if (d.format !== 'opensonar-scene/1') throw new Error(d.format);
  build(d); showHeight();
  if (window.TEST) window.xray = { st, draw, step, confirmStep, setSize, setEye, enter, shared, onTurn, tags }; else requestAnimationFrame(loop);
}).catch(e => { console.error(e); $('err').textContent = '声呐数据没有载入成功，请刷新页面。'; $('go-cam').disabled = $('go-demo').disabled = true; });
}
