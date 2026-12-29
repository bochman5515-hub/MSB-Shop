/* MSB-Shop: 3D-просмотрщик скинов Minecraft, штрихкод и номер ID-карточки.
   Код движка взят из демо (WebGL-рендер без внешних библиотек). */
(function () {
  "use strict";

  const reduceMotion = !!(window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches);
  const escHtml = value => String(value).replace(/[&<>"']/g, ch => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[ch]));

function nickHash(nick, salt = 7) {
  return [...String(nick)].reduce(
    (a, c) => (a * 31 + c.charCodeAt(0)) >>> 0,
    salt
  );
}

function cardNumber(nick) {
  const a = String(nickHash(nick) % 10000).padStart(4, "0");
  const b = String(nickHash(nick, 13) % 10000).padStart(4, "0");

  return `MSB-${a}-${b}`;
}

function avatar(name, size = 55) {
  const hash = [...String(name)].reduce(
    (a, c) => (a * 31 + c.charCodeAt(0)) >>> 0,
    7
  );

  const hair = [
    "#50301d",
    "#292833",
    "#b16a30",
    "#dbb44a",
    "#65418a",
    "#a04432"
  ][hash % 6];

  const skin = [
    "#d99b75",
    "#efbf99",
    "#b97e5f",
    "#e9b282"
  ][(hash >>> 3) % 4];

  const palette = {
    H: hair,
    S: skin,
    W: "#ffffff",
    E: "#4547aa",
    N: "#ab7159",
    M: "#844231"
  };

  const pattern = [
    "HHHHHHHH",
    "HHHHHHHH",
    "HSSSSSSH",
    "SWESSWES",
    "SSSSSSSS",
    "SSSNSSSS",
    "SSMMMMSS",
    "SSSSSSSS"
  ];

  let pixels = "";

  pattern.forEach((line, y) => {
    [...line].forEach((pixel, x) => {
      pixels += `
        <rect
          x="${x}"
          y="${y}"
          width="1"
          height="1"
          fill="${palette[pixel]}"
        />
      `;
    });
  });

  return `
    <svg
      class="avatar"
      style="--size:${size}px"
      viewBox="0 0 8 8"
      shape-rendering="crispEdges"
      aria-label="${escHtml(name)}"
      role="img"
    >
      ${pixels}
    </svg>
  `;
}

function barcode(nick) {
  let h = nickHash(nick, 29);
  let x = 0;
  let bars = "";

  for (let i = 0; i < 34; i++) {
    h = (Math.imul(h, 1103515245) + 12345) >>> 0;

    const w = 1 + ((h >>> 16) % 3);

    if (i % 2 === 0) {
      bars += `<rect x="${x}" y="0" width="${w}" height="16"/>`;
    }

    x += w;
  }

  return `
    <svg
      class="idc-barcode"
      viewBox="0 0 ${x} 16"
      preserveAspectRatio="none"
      shape-rendering="crispEdges"
      fill="currentColor"
      aria-hidden="true"
    >${bars}</svg>
  `;
}

const skinSources = new Map();  /* ник -> загруженный скин (data URL) или "" */
const skinViewers = new Map();  /* ник -> живой просмотрщик */
const skinCache = new Map();    /* ник -> Promise со скином по нику */

const SKIN_URLS = nick => {
  const n = encodeURIComponent(nick);

  return [
    "https://minotar.net/skin/" + n,
    "https://mc-heads.net/skin/" + n
  ];
};

const SKIN_VERT = `
  attribute vec3 aPos;
  attribute vec2 aUV;
  attribute vec3 aNrm;

  uniform mat4 uModel;
  uniform mat4 uProjView;
  uniform mat4 uWorldModel;
  uniform mat3 uPartRot;
  uniform vec3 uCamPos;

  varying vec2 vUV;
  varying vec3 vNrm;
  varying vec3 vView;

  void main() {
    /* вершина для кадра: модель повёрнута вместо камеры */
    gl_Position = uProjView * (uModel * vec4(aPos, 1.0));

    /* освещение считаем в мировых координатах модели:
       свет и окружение стоят на месте, когда камера обходит персонажа */
    vec4 wp = uWorldModel * vec4(aPos, 1.0);

    vUV = aUV;
    vNrm = normalize(uPartRot * aNrm);
    vView = normalize(uCamPos - wp.xyz);
  }
`;

/* Наш студийный свет: тёплый ключевой источник сверху-справа,
   холодная подсветка, мягкий контровой свет и светлое окружение. */
const SKIN_FRAG = `
  precision highp float;

  uniform sampler2D uTex;

  varying vec2 vUV;
  varying vec3 vNrm;
  varying vec3 vView;

  const vec3 KEY_DIR = vec3(0.5499, 0.6198, 0.5599);
  const vec3 FILL_DIR = vec3(0.6400, 0.4400, -0.6300);
  const vec3 RIM_DIR = vec3(-0.4993, 0.3994, -0.7688);

  const vec3 AMBIENT_COLOR = vec3(0.8600, 0.8800, 0.9300);
  const vec3 HEMI_SKY = vec3(0.7800, 0.8400, 0.9400);
  const vec3 HEMI_GROUND = vec3(0.0400, 0.0400, 0.0500);
  const vec3 KEY_COLOR = vec3(1.0, 0.9300, 0.8400);
  const vec3 FILL_COLOR = vec3(0.5800, 0.6800, 0.9000);
  const vec3 RIM_COLOR = vec3(0.5000, 0.6200, 1.0);

  vec3 srgbToLinear(vec3 c) {
    return mix(
      c / 12.92,
      pow((c + 0.055) / 1.055, vec3(2.4)),
      step(vec3(0.04045), c)
    );
  }

  vec3 linearToSrgb(vec3 c) {
    c = max(c, vec3(0.0));
    return mix(
      c * 12.92,
      1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055,
      step(vec3(0.0031308), c)
    );
  }

  /* Нейтральный тонмаппинг (формула из three.js, MIT) — без ухода цветов в серый */
  vec3 neutralToneMap(vec3 color) {
    const float startCompression = 0.76;
    const float desaturation = 0.15;

    float x = min(color.r, min(color.g, color.b));
    float offset = x < 0.08 ? x - 6.25 * x * x : 0.04;
    color -= vec3(offset);

    float peak = max(color.r, max(color.g, color.b));
    if (peak < startCompression) return color;

    float d = 1.0 - startCompression;
    float newPeak = 1.0 - d * d / (peak + d - startCompression);
    color *= newPeak / peak;

    float g = 1.0 - 1.0 / (desaturation * (peak - newPeak) + 1.0);
    return mix(color, vec3(newPeak), g);
  }

  vec3 ggxSpec(vec3 N, vec3 V, vec3 L, vec3 lightColor, float intensity, vec3 F0, float roughness) {
    float NdotL = max(dot(N, L), 0.0);
    if (NdotL <= 0.0) return vec3(0.0);

    vec3 H = normalize(L + V);
    float NdotH = max(dot(N, H), 0.0);
    float VdotH = max(dot(V, H), 0.0);
    float NdotV = max(dot(N, V), 0.0001);

    float a = roughness * roughness;
    float a2 = a * a;
    float denom = NdotH * NdotH * (a2 - 1.0) + 1.0;
    float D = a2 / (3.14159265 * denom * denom);

    float k = (roughness + 1.0) * (roughness + 1.0) / 8.0;
    float G = (NdotL / (NdotL * (1.0 - k) + k)) *
              (NdotV / (NdotV * (1.0 - k) + k));

    vec3 F = F0 + (1.0 - F0) * pow(1.0 - VdotH, 5.0);
    return lightColor * intensity * NdotL * D * G * F / (4.0 * NdotL * NdotV + 0.0001);
  }

  /* Наше приближение мягкого студийного окружения: светлый верх,
     нейтральные стены и тёмный пол. */
  vec3 envColor(vec3 dir) {
    float up = dir.y * 0.5 + 0.5;
    vec3 base = mix(
      vec3(0.22, 0.24, 0.29),
      vec3(0.64, 0.69, 0.78),
      smoothstep(0.0, 1.0, up)
    );

    float keyPanel = pow(max(dot(dir, KEY_DIR), 0.0), 2.2) * 0.20;
    float fillPanel = pow(max(dot(dir, FILL_DIR), 0.0), 2.2) * 0.10;

    return (base + vec3(1.0, 0.95, 0.88) * keyPanel + vec3(0.82, 0.89, 1.0) * fillPanel) * 3.7;
  }

  void main() {
    vec4 texel = texture2D(uTex, vUV);
    if (texel.a < 0.5) discard;

    vec3 albedo = srgbToLinear(texel.rgb);
    vec3 N = normalize(vNrm);
    vec3 V = normalize(vView);
    float NdotV = max(dot(N, V), 0.0);

    float keyN = max(dot(N, KEY_DIR), 0.0);
    float fillN = max(dot(N, FILL_DIR), 0.0);
    float rimN = max(dot(N, RIM_DIR), 0.0);
    float hemiMix = N.y * 0.5 + 0.5;

    vec3 irradiance =
      AMBIENT_COLOR * 0.24 +
      mix(HEMI_GROUND, HEMI_SKY, hemiMix) * 0.38 +
      KEY_COLOR * (1.85 * keyN) +
      FILL_COLOR * (0.30 * fillN) +
      RIM_COLOR * (0.50 * rimN);

    vec3 diffuse = albedo * irradiance / 3.14159265;

    const float roughness = 0.35;
    const float metalness = 0.07;
    const float envInt = 0.60;

    diffuse += albedo * envColor(N) * envInt;

    vec3 F0 = mix(vec3(0.04), albedo, metalness);
    vec3 spec =
      ggxSpec(N, V, KEY_DIR, KEY_COLOR, 1.85, F0, roughness) +
      ggxSpec(N, V, FILL_DIR, FILL_COLOR, 0.30, F0, roughness) +
      ggxSpec(N, V, RIM_DIR, RIM_COLOR, 0.50, F0, roughness);

    vec3 R = reflect(-V, N);
    vec3 Fenv = F0 + (max(vec3(1.0 - roughness), F0) - F0) * pow(1.0 - NdotV, 5.0);
    spec += envColor(R) * envInt * Fenv * 0.75;

    vec3 color = neutralToneMap(diffuse + spec);

    gl_FragColor = vec4(linearToSrgb(color), 1.0);
  }
`;

const SHADOW_VERT = `
  attribute vec3 aPos;
  attribute vec2 aUV;

  uniform mat4 uMVP;

  varying vec2 vUV;

  void main() {
    gl_Position = uMVP * vec4(aPos, 1.0);
    vUV = aUV;
  }
`;

const SHADOW_FRAG = `
  precision mediump float;

  uniform sampler2D uTex;

  varying vec2 vUV;

  void main() {
    float a = texture2D(uTex, vUV).a;
    gl_FragColor = vec4(0.0, 0.0, 0.0, a);
  }
`;

function loadImage(src, timeout = 7000) {
  return new Promise((resolve, reject) => {
    const img = new Image();

    const timer = setTimeout(() => {
      img.src = "";
      reject(new Error("timeout"));
    }, timeout);

    img.crossOrigin = "anonymous";

    img.onload = () => {
      clearTimeout(timer);
      resolve(img);
    };

    img.onerror = () => {
      clearTimeout(timer);
      reject(new Error("load"));
    };

    img.src = src;
  });
}

/* Приводит картинку к канвасу 64×64.
   Старые скины 64×32 достраиваются зеркальной левой рукой и ногой.
   null — если размер не подходит. */
function normalizeSkin(img) {
  const w = img.naturalWidth || img.width;
  const h = img.naturalHeight || img.height;

  if (w !== 64 || (h !== 64 && h !== 32)) return null;

  const c = document.createElement("canvas");

  c.width = 64;
  c.height = 64;

  const g = c.getContext("2d", { willReadFrequently: true });

  g.imageSmoothingEnabled = false;
  g.drawImage(img, 0, 0);

  if (h === 32) {
    const flip = (sx, sy, cw, ch, dx, dy) => {
      g.save();
      g.translate(dx + cw, dy);
      g.scale(-1, 1);
      g.drawImage(c, sx, sy, cw, ch, 0, 0, cw, ch);
      g.restore();
    };

    flip(4, 16, 4, 4, 20, 48);
    flip(8, 16, 4, 4, 24, 48);
    flip(0, 20, 4, 12, 24, 52);
    flip(4, 20, 4, 12, 20, 52);
    flip(8, 20, 4, 12, 16, 52);
    flip(12, 20, 4, 12, 28, 52);
    flip(44, 16, 4, 4, 36, 48);
    flip(48, 16, 4, 4, 40, 48);
    flip(40, 20, 4, 12, 40, 52);
    flip(44, 20, 4, 12, 36, 52);
    flip(48, 20, 4, 12, 32, 52);
    flip(52, 20, 4, 12, 44, 52);
    c.dataset.skinFormat = "legacy";
  }

  return c;
}

function fetchSkin(nick) {
  if (!skinCache.has(nick)) {
    skinCache.set(nick, (async () => {
      for (const src of SKIN_URLS(nick)) {
        try {
          const skin = normalizeSkin(await loadImage(src));

          if (skin) return skin;
        } catch {
          /* пробуем следующий источник */
        }
      }

      skinCache.delete(nick);

      return null;
    })());
  }

  return skinCache.get(nick);
}

/* Скин-заглушка: те же цвета и лицо, что у плоского аватара по нику */
function fallbackSkin(nick) {
  const hash = nickHash(nick);

  const hair = ["#50301d", "#292833", "#b16a30", "#dbb44a", "#65418a", "#a04432"][hash % 6];
  const skin = ["#d99b75", "#efbf99", "#b97e5f", "#e9b282"][(hash >>> 3) % 4];
  const shirt = ["#3aa6c9", "#5aa03a", "#c9733a", "#8a55c9", "#c9433a"][(hash >>> 5) % 5];
  const pants = ["#3b3f8f", "#4a4a52", "#5a3b2a"][(hash >>> 7) % 3];

  const c = document.createElement("canvas");

  c.width = 64;
  c.height = 64;

  const g = c.getContext("2d", { willReadFrequently: true });

  const fill = (x, y, w, h, color) => {
    g.fillStyle = color;
    g.fillRect(x, y, w, h);
  };

  fill(0, 0, 32, 16, skin);
  fill(8, 0, 8, 8, hair);
  fill(24, 8, 8, 8, hair);
  fill(0, 8, 8, 3, hair);
  fill(16, 8, 8, 3, hair);

  const face = [
    "HHHHHHHH",
    "HHHHHHHH",
    "HSSSSSSH",
    "SWESSWES",
    "SSSSSSSS",
    "SSSNSSSS",
    "SSMMMMSS",
    "SSSSSSSS"
  ];

  const palette = {
    H: hair,
    S: skin,
    W: "#ffffff",
    E: "#4547aa",
    N: "#ab7159",
    M: "#844231"
  };

  face.forEach((row, y) => {
    [...row].forEach((ch, x) => fill(8 + x, 8 + y, 1, 1, palette[ch]));
  });

  fill(16, 16, 24, 16, shirt);

  fill(40, 16, 16, 16, skin);
  fill(40, 16, 16, 8, shirt);
  fill(32, 48, 16, 16, skin);
  fill(32, 48, 16, 8, shirt);

  fill(0, 16, 16, 16, pants);
  fill(0, 30, 16, 2, "#4a4a52");
  fill(16, 48, 16, 16, pants);
  fill(16, 62, 16, 2, "#4a4a52");

  return c;
}

/* Тонкие руки (Alex, slim): у рук ширина 3, поэтому в текстуре остаются
   неиспользуемые зоны 50–51×16–19, 54–55×20–31, 42–43×48–51 и 46–47×52–63.
   У широкой модели эти пиксели принадлежат граням рук.
   Прозрачность в любой из зон (а для непрозрачных скинов — полностью
   чёрные или полностью белые зоны) означает slim-формат. */
function isSlimSkin(c) {
  if (c.dataset.skinFormat === "legacy") return false;

  const g = c.getContext("2d", { willReadFrequently: true });

  const zones = [
    [50, 16, 2, 4],
    [54, 20, 2, 12],
    [42, 48, 2, 4],
    [46, 52, 2, 12]
  ];

  const pixels = ([x, y, w, h]) => g.getImageData(x, y, w, h).data;

  const transparent = zone => {
    const data = pixels(zone);

    for (let i = 3; i < data.length; i += 4) {
      if (data[i] !== 255) return true;
    }

    return false;
  };

  const solid = (zone, value) => {
    const data = pixels(zone);

    for (let i = 0; i < data.length; i += 4) {
      if (
        data[i] !== value ||
        data[i + 1] !== value ||
        data[i + 2] !== value ||
        data[i + 3] !== 255
      ) {
        return false;
      }
    }

    return true;
  };

  if (zones.some(transparent)) return true;
  if (zones.every(zone => solid(zone, 0))) return true;
  if (zones.every(zone => solid(zone, 255))) return true;

  return false;
}

/* Вершины: x y z, u v, нормаль. Размеры в пикселях скина, y вверх,
   персонаж смотрит на камеру (+z), его правая сторона — это −x.
   Модель уже поднята так, что ступни на y = −16, макушка на y = 16. */
function buildSkinGeometry(slim) {
  const aw = slim ? 3 : 4;

  /* [w, h, d, центр x y z, u, v в скине, припуск для внешнего слоя] */
  const parts = [
    [8, 8, 8, 0, 12, 0, 0, 0, 0],
    [8, 8, 8, 0, 12, 0, 32, 0, .5],
    [8, 12, 4, 0, 2, 0, 16, 16, 0],
    [8, 12, 4, 0, 2, 0, 16, 32, .25],
    [aw, 12, 4, -(4 + aw / 2), 2, 0, 40, 16, 0],
    [aw, 12, 4, -(4 + aw / 2), 2, 0, 40, 32, .25],
    [aw, 12, 4, 4 + aw / 2, 2, 0, 32, 48, 0],
    [aw, 12, 4, 4 + aw / 2, 2, 0, 48, 48, .25],
    [4, 12, 4, -1.9, -10, -.1, 0, 16, 0],
    [4, 12, 4, -1.9, -10, -.1, 0, 32, .25],
    [4, 12, 4, 1.9, -10, -.1, 16, 48, 0],
    [4, 12, 4, 1.9, -10, -.1, 0, 48, .25]
  ];

  const verts = [];
  const idx = [];

  parts.forEach(([w, h, d, cx, cy, cz, u, v, g]) => {
    const x0 = cx - w / 2 - g;
    const x1 = cx + w / 2 + g;
    const y0 = cy - h / 2 - g;
    const y1 = cy + h / 2 + g;
    const z0 = cz - d / 2 - g;
    const z1 = cz + d / 2 + g;

    /* углы: левый верхний, правый верхний, левый нижний, правый нижний
       (как лицо видно снаружи), нормаль, область скина */
    const faces = [
      [[x0, y1, z1], [x1, y1, z1], [x0, y0, z1], [x1, y0, z1], [0, 0, 1], [u + d, v + d, w, h]],
      [[x1, y1, z0], [x0, y1, z0], [x1, y0, z0], [x0, y0, z0], [0, 0, -1], [u + d + w + d, v + d, w, h]],
      [[x0, y1, z0], [x0, y1, z1], [x0, y0, z0], [x0, y0, z1], [-1, 0, 0], [u, v + d, d, h]],
      [[x1, y1, z1], [x1, y1, z0], [x1, y0, z1], [x1, y0, z0], [1, 0, 0], [u + d + w, v + d, d, h]],
      [[x0, y1, z0], [x1, y1, z0], [x0, y1, z1], [x1, y1, z1], [0, 1, 0], [u + d, v, w, d]],
      [[x0, y0, z0], [x1, y0, z0], [x0, y0, z1], [x1, y0, z1], [0, -1, 0], [u + d + w, v, w, d]]
    ];

    faces.forEach(([tl, tr, bl, br, n, [px, py, pw, ph]]) => {
      const e = .02;

      const uv = [
        [px + e, py + e],
        [px + pw - e, py + e],
        [px + e, py + ph - e],
        [px + pw - e, py + ph - e]
      ];

      const base = verts.length / 8;

      [tl, tr, bl, br].forEach((p, i) => {
        verts.push(p[0], p[1], p[2], uv[i][0] / 64, uv[i][1] / 64, n[0], n[1], n[2]);
      });

      idx.push(base, base + 1, base + 2, base + 2, base + 1, base + 3);
    });
  });

  /* 6 частей по 2 слоя (внутренний + внешний), по 36 индексов на слой */
  const ranges = [];
  for (let part = 0; part < 6; part++) {
    ranges.push({ offset: part * 72 * 2, count: 72 });
  }

  return {
    verts: new Float32Array(verts),
    idx: new Uint16Array(idx),
    ranges
  };
}

/* Та же модель, но руки и ноги разрезаны пополам — для локтей и коленей.
   meta на каждую вершину: [0 — неподвижная, .5 — кольцо сустава, 1 — ниже сустава;
   1, если грань принадлежит нижней половине] */
/* Ракурс, в котором парящая поза «Фэнтези» читается лучше всего */
const FANTASY_YAW = .65;

function buildBentGeometry(slim) {
  const base = buildSkinGeometry(slim);
  const verts = [];
  const meta = [];
  const idx = [];
  const ranges = [];
  const joints = [];

  for (let part = 0; part < 6; part++) {
    const offset = idx.length;
    const limb = part > 0;

    /* два слоя по 6 граней по 4 вершины */
    for (let layer = 0; layer < 2; layer++) {
      const start = (part * 2 + layer) * 24;
      const face = f => [0, 1, 2, 3].map(i => Array.from(base.verts.slice((start + f * 4 + i) * 8, (start + f * 4 + i + 1) * 8)));
      const push = (quad, weights, lower) => {
        const first = verts.length / 8;
        quad.forEach((v, i) => { verts.push(...v); meta.push(weights[i], lower); });
        idx.push(first, first + 1, first + 2, first + 2, first + 1, first + 3);
      };

      if (!limb) {
        for (let f = 0; f < 6; f++) push(face(f), [0, 0, 0, 0], 0);
        continue;
      }

      /* боковые грани: верх (tl, tr) и низ (bl, br) делим посередине */
      for (let f = 0; f < 4; f++) {
        const [tl, tr, bl, br] = face(f);
        const half = (a, b) => a.map((value, k) => (value + b[k]) / 2);
        const ml = half(tl, bl);
        const mr = half(tr, br);

        push([tl, tr, ml, mr], [0, 0, .5, .5], 0);
        push([ml, mr, bl, br], [.5, .5, 1, 1], 1);
      }

      push(face(4), [0, 0, 0, 0], 0);
      push(face(5), [1, 1, 1, 1], 1);

      if (layer === 0) {
        const all = [0, 1, 2, 3, 4, 5].flatMap(face);
        const mid = axis => (Math.min(...all.map(v => v[axis])) + Math.max(...all.map(v => v[axis]))) / 2;
        joints[part] = [mid(1), mid(2)];
      }
    }

    ranges.push({ offset, count: idx.length - offset });
  }

  return {
    rest: new Float32Array(verts),
    meta,
    idx: new Uint16Array(idx),
    ranges,
    joints
  };
}

/* Сгибает конечности: кольцо сустава поворачивается на половину угла и
   растягивается по глубине, поэтому щели на сгибе не появляется */
function bendGeometry(geo, angles, out) {
  out.set(geo.rest);

  let v = 0;

  for (let part = 0; part < 6; part++) {
    const end = (geo.ranges[part].offset + geo.ranges[part].count) / 6 * 4;
    const angle = angles[part] || 0;
    const [jy, jz] = geo.joints[part] || [0, 0];

    for (; v < end; v++) {
      const weight = geo.meta[v * 2];
      const lower = geo.meta[v * 2 + 1];
      const o = v * 8;

      if (weight && angle) {
        const c = Math.cos(angle * weight);
        const sn = Math.sin(angle * weight);
        const y = out[o + 1] - jy;
        const z = (out[o + 2] - jz) / (weight < 1 ? c : 1);

        out[o + 1] = jy + c * y - sn * z;
        out[o + 2] = jz + sn * y + c * z;
      }

      if (lower && angle) {
        const c = Math.cos(angle);
        const sn = Math.sin(angle);
        const ny = out[o + 6];
        const nz = out[o + 7];

        out[o + 6] = c * ny - sn * nz;
        out[o + 7] = sn * ny + c * nz;
      }
    }
  }

  return out;
}

/* Точки вращения частей: шея, центр корпуса, плечи, бёдра */
const SKIN_PIVOTS = [
  [0, 8, 0],
  [0, 2, 0],
  [-5, 6, 0],
  [5, 6, 0],
  [-1.9, -4, -.1],
  [1.9, -4, -.1]
];

/* Матрицы 4×4 в порядке столбцов, как требует WebGL */
function mat4Mul(a, b) {
  const out = new Array(16);

  for (let c = 0; c < 4; c++) {
    for (let r = 0; r < 4; r++) {
      let sum = 0;

      for (let k = 0; k < 4; k++) sum += a[k * 4 + r] * b[c * 4 + k];

      out[c * 4 + r] = sum;
    }
  }

  return out;
}

const mat4Translate = (x, y, z) => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, y, z, 1];

const mat4RotY = a => {
  const c = Math.cos(a);
  const s = Math.sin(a);

  return [c, 0, -s, 0, 0, 1, 0, 0, s, 0, c, 0, 0, 0, 0, 1];
};

const mat4RotX = a => {
  const c = Math.cos(a);
  const s = Math.sin(a);

  return [1, 0, 0, 0, 0, c, s, 0, 0, -s, c, 0, 0, 0, 0, 1];
};

const mat4RotZ = a => {
  const c = Math.cos(a);
  const s = Math.sin(a);

  return [c, s, 0, 0, -s, c, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
};

function mat4Perspective(fovy, aspect, near, far) {
  const f = 1 / Math.tan(fovy / 2);

  return [
    f / aspect, 0, 0, 0,
    0, f, 0, 0,
    0, 0, (far + near) / (near - far), -1,
    0, 0, 2 * far * near / (near - far), 0
  ];
}

/* Собственная студийная камера: fov 22°, лёгкий разворот в три четверти. */
const SKIN_FOV = 22 * Math.PI / 180;
const SKIN_VIEW_YAW = 0.58;
const SKIN_VIEW_PITCH = 0.24;
const SKIN_CAM_ROT = mat4Mul(mat4RotX(SKIN_VIEW_PITCH), mat4RotY(SKIN_VIEW_YAW));

/* Подбирает цель и дистанцию камеры: центрирует модель в кадре и
   бинарным поиском находит ближайшую дистанцию, где она занимает
   не больше 84% высоты и 88% ширины. */
function fitSkinCamera(verts, aspect) {
  const rot = SKIN_CAM_ROT;
  const tanHalf = Math.tan(SKIN_FOV / 2);
  const invTan = 1 / tanHalf;
  const right = [rot[0], rot[4], rot[8]];
  const up = [rot[1], rot[5], rot[9]];
  const target = [0, .5, 0];
  const fillHeight = .84;
  const fillWidth = .88;

  const measure = dist => {
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;

    for (let i = 0; i < verts.length; i += 8) {
      const px = verts[i] - target[0];
      const py = verts[i + 1] - target[1];
      const pz = verts[i + 2] - target[2];

      const cx = rot[0] * px + rot[4] * py + rot[8] * pz;
      const cy = rot[1] * px + rot[5] * py + rot[9] * pz;
      const cz = rot[2] * px + rot[6] * py + rot[10] * pz - dist;
      const inv = 1 / -cz;
      const nx = cx * invTan / aspect * inv;
      const ny = cy * invTan * inv;

      if (nx < minX) minX = nx;
      if (nx > maxX) maxX = nx;
      if (ny < minY) minY = ny;
      if (ny > maxY) maxY = ny;
    }

    return {
      minX,
      maxX,
      minY,
      maxY,
      fillX: (maxX - minX) / 2,
      fillY: (maxY - minY) / 2
    };
  };

  let dist = 140;

  for (let pass = 0; pass < 6; pass++) {
    const bounds = measure(dist);

    if (!isFinite(bounds.fillX) || !isFinite(bounds.fillY) ||
        bounds.fillX <= 0 || bounds.fillY <= 0) break;

    /* сдвигаем цель так, чтобы центр проекции встал в центр кадра */
    const offX = (bounds.maxX + bounds.minX) / 2;
    const offY = (bounds.maxY + bounds.minY) / 2;
    const shiftX = offX * aspect * dist * tanHalf;
    const shiftY = offY * dist * tanHalf;

    for (let k = 0; k < 3; k++) {
      target[k] += right[k] * shiftX + up[k] * shiftY;
    }

    /* бинарный поиск дистанции: близко — не влезает, далеко — влезает */
    let lo = Math.max(24, dist * .35);
    let hi = dist * 2.2;

    for (let step = 0; step < 26; step++) {
      const mid = (lo + hi) / 2;
      const b = measure(mid);
      const need = Math.max(b.fillX / fillWidth, b.fillY / fillHeight);

      if (need > 1) lo = mid;
      else hi = mid;
    }

    dist = hi;
  }

  return { tx: target[0], ty: target[1], tz: target[2], dist };
}

/* Создаёт просмотрщик. null — если в браузере нет WebGL. */
function createSkinViewer(nick) {
  const canvas = document.createElement("canvas");

  canvas.className = "idc-skin-canvas";
  canvas.tabIndex = 0;
  canvas.setAttribute("role", "img");

  canvas.setAttribute(
    "aria-label",
    `3D-модель скина игрока ${nick}. Потяните мышью, покрутите колесо или нажимайте стрелки, чтобы повернуть`
  );

  const gl = canvas.getContext("webgl", {
    alpha: true,
    antialias: true,
    premultipliedAlpha: true
  });

  if (!gl) return null;

  const compile = (type, source) => {
    const shader = gl.createShader(type);

    gl.shaderSource(shader, source);
    gl.compileShader(shader);

    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
      throw new Error(gl.getShaderInfoLog(shader) || "shader");
    }

    return shader;
  };

  const makeProgram = (vertSource, fragSource) => {
    const program = gl.createProgram();

    gl.attachShader(program, compile(gl.VERTEX_SHADER, vertSource));
    gl.attachShader(program, compile(gl.FRAGMENT_SHADER, fragSource));
    gl.linkProgram(program);

    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      throw new Error("link");
    }

    return program;
  };

  let program;
  let shadowProgram;

  try {
    program = makeProgram(SKIN_VERT, SKIN_FRAG);
    shadowProgram = makeProgram(SHADOW_VERT, SHADOW_FRAG);
  } catch {
    return null;
  }

  const aPos = gl.getAttribLocation(program, "aPos");
  const aUV = gl.getAttribLocation(program, "aUV");
  const aNrm = gl.getAttribLocation(program, "aNrm");
  const uModel = gl.getUniformLocation(program, "uModel");
  const uProjView = gl.getUniformLocation(program, "uProjView");
  const uWorldModel = gl.getUniformLocation(program, "uWorldModel");
  const uPartRot = gl.getUniformLocation(program, "uPartRot");
  const uCamPos = gl.getUniformLocation(program, "uCamPos");
  const uTex = gl.getUniformLocation(program, "uTex");

  const shadowAPos = gl.getAttribLocation(shadowProgram, "aPos");
  const shadowAUV = gl.getAttribLocation(shadowProgram, "aUV");
  const shadowUMVP = gl.getUniformLocation(shadowProgram, "uMVP");
  const shadowUTex = gl.getUniformLocation(shadowProgram, "uTex");

  const vbo = gl.createBuffer();
  const ibo = gl.createBuffer();
  const bentVbo = gl.createBuffer();
  const bentIbo = gl.createBuffer();
  let bent = null;
  let bentVerts = null;
  const shadowVbo = gl.createBuffer();
  const shadowIbo = gl.createBuffer();
  const tex = gl.createTexture();
  const shadowTex = gl.createTexture();

  gl.activeTexture(gl.TEXTURE0);
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

  /* Плоскость мягкой контактной тени 56×34 под ступнями */
  const shadowVerts = new Float32Array([
    -28, -15.95, .35 - 17, 0, 0,
    28, -15.95, .35 - 17, 1, 0,
    -28, -15.95, .35 + 17, 0, 1,
    28, -15.95, .35 + 17, 1, 1
  ]);
  const shadowIdx = new Uint16Array([0, 1, 2, 2, 1, 3]);

  gl.bindBuffer(gl.ARRAY_BUFFER, shadowVbo);
  gl.bufferData(gl.ARRAY_BUFFER, shadowVerts, gl.STATIC_DRAW);
  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, shadowIbo);
  gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, shadowIdx, gl.STATIC_DRAW);

  /* Наш радиальный градиент мягкой тени: плотное пятно под ступнями,
     плавно сходящее к нулю на краях */
  gl.activeTexture(gl.TEXTURE0);
  gl.bindTexture(gl.TEXTURE_2D, shadowTex);

  const shadowCanvas = document.createElement("canvas");

  shadowCanvas.width = 256;
  shadowCanvas.height = 256;

  const sg = shadowCanvas.getContext("2d");

  if (sg) {
    const gradient = sg.createRadialGradient(128, 128, 0, 128, 128, 128);

    gradient.addColorStop(0, "rgba(0, 0, 0, 0.21)");
    gradient.addColorStop(.22, "rgba(0, 0, 0, 0.125)");
    gradient.addColorStop(.5, "rgba(0, 0, 0, 0.05)");
    gradient.addColorStop(.8, "rgba(0, 0, 0, 0.012)");
    gradient.addColorStop(1, "rgba(0, 0, 0, 0)");

    sg.fillStyle = gradient;
    sg.fillRect(0, 0, 256, 256);

    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, shadowCanvas);
  } else {
    gl.texImage2D(
      gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0,
      gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([0, 0, 0, 0])
    );
  }

  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

  gl.enable(gl.DEPTH_TEST);

  const viewer = {
    canvas,
    dead: false,
    touched: false,
    visible: true,
    key: "",
    token: 0,
    yaw: SKIN_VIEW_YAW,
    pitch: SKIN_VIEW_PITCH,
    targetYaw: SKIN_VIEW_YAW,
    targetPitch: SKIN_VIEW_PITCH,
    drag: null,
    slim: null,
    count: 0,
    raf: 0,
    verts: null,
    fitKey: "",
    fit: null,
    progress: 0,
    lookWeight: 0,
    aimX: 0,
    aimY: 0,
    smoothAimX: 0,
    smoothAimY: 0,
    lookYaw: -SKIN_VIEW_YAW,
    spinVel: 0,
    spinHeat: 0,
    /* инерция конечностей после раскрутки: разлёт в стороны и отставание */
    flare: 0,
    flareVel: 0,
    trail: 0,
    trailVel: 0
  };

  const setSkin = skin => {
    const slim = isSlimSkin(skin);

    if (slim !== viewer.slim) {
      viewer.slim = slim;

      const geometry = buildSkinGeometry(slim);

      gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
      gl.bufferData(gl.ARRAY_BUFFER, geometry.verts, gl.STATIC_DRAW);

      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ibo);
      gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, geometry.idx, gl.STATIC_DRAW);

      viewer.count = geometry.idx.length;
      viewer.verts = geometry.verts;
      viewer.fitKey = "";

      bent = buildBentGeometry(slim);
      bentVerts = new Float32Array(bent.rest.length);
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, bentIbo);
      gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, bent.idx, gl.STATIC_DRAW);
    }

    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, skin);
  };

  const draw = () => {
    const w = canvas.clientWidth;
    const h = canvas.clientHeight;

    if (!w || !h || !viewer.count || !viewer.verts) return;

    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const pw = Math.round(w * dpr);
    const ph = Math.round(h * dpr);

    if (canvas.width !== pw || canvas.height !== ph) {
      canvas.width = pw;
      canvas.height = ph;
    }

    gl.viewport(0, 0, pw, ph);
    gl.clearColor(0, 0, 0, 0);
    gl.depthMask(true);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);

    const aspect = w / h;
    const fitKey = (viewer.slim ? "s" : "c") + aspect.toFixed(3);

    if (fitKey !== viewer.fitKey) {
      viewer.fit = fitSkinCamera(viewer.verts, aspect);
      viewer.fitKey = fitKey;
    }

    /* Стиль «Фэнтези»: герой парит и мягко покачивается, локти и колени гнутся */
    const fantasy = canvas.closest(".idc")?.dataset.style === "studio";
    const t = reduceMotion ? 0 : viewer.progress;
    const hover = fantasy ? 1 + .7 * Math.sin(1.4 * t) : 0;
    /* камера чуть дальше, чтобы разведённые руки и парение не обрезались */
    const fit = fantasy ? { ...viewer.fit, dist: viewer.fit.dist * (1.1 + .14 * Math.max(0, viewer.flare)) } : viewer.fit;
    /* поза по наброску фронтальная, поэтому модель по умолчанию стоит анфас */
    const turnBack = fantasy ? SKIN_VIEW_YAW - FANTASY_YAW : 0;
    const camRot = mat4Mul(mat4RotX(viewer.pitch), mat4RotY(viewer.yaw - turnBack));
    const base = mat4Mul(camRot, mat4Translate(-fit.tx, -fit.ty, -fit.tz));
    const view = mat4Translate(0, 0, -fit.dist);
    const proj = mat4Perspective(SKIN_FOV, aspect, 4, 400);
    const projView = mat4Mul(proj, view);

    /* Наша спокойная idle-анимация: дыхание, лёгкое покачивание и
       поворот головы/корпуса в сторону курсора. */
    const p = reduceMotion ? 0 : viewer.progress;
    const slimK = viewer.slim ? 1 : 0;
    const breath = Math.sin(.9 * p);
    const sway = Math.sin(.55 * p + .7);
    const shift = Math.sin(.22 * p + .4);
    const micro = Math.sin(1.6 * p + 1.1);
    const lookWeight = viewer.lookWeight;
    const lookYaw = viewer.lookYaw;

    /* спокойная поза без слежения за курсором */
    let headRx = -.02 + .01 * breath;
    let headRy = 0;
    let headRz = 0;
    let bodyRx = .012 + .018 * breath - .008 * slimK;
    let bodyRy = -.03 + .012 * slimK;
    let bodyRz = .012 * shift + .006 * sway;

    /* взгляд: голова ведётся за направлением, корпус подыгрывает */
    headRx += ((-.025 - .36 * viewer.smoothAimY) - headRx) * lookWeight;
    headRy += (lookYaw - headRy) * lookWeight;
    headRz += (.055 * lookYaw - headRz) * lookWeight;
    bodyRy += ((-.05 + .16 * lookYaw) - bodyRy) * lookWeight;

    let rots = [
      [headRx, headRy, headRz],
      [bodyRx, bodyRy, bodyRz],
      [-.02 + .03 * micro, 0, -.068 - .014 * shift + .012 * slimK],
      [-.035 + .026 * breath + .016 * slimK, 0, .072 - .01 * shift - .012 * slimK],
      [.028 * shift + .012 * slimK, 0, -.008],
      [-.024 * shift, 0, .008]
    ];

    /* углы в локтях и коленях и общее покачивание всей фигуры */
    let bends = null;
    let sway3 = null;

    if (fantasy) {
      /* волны с небольшим отставанием друг от друга — тело «перетекает» */
      const a = Math.sin(1.4 * t - .6);
      const b = Math.sin(1.4 * t - 1.3);
      const c = Math.sin(.7 * t);

      rots = [
        [headRx + .03 * a, headRy + turnBack * lookWeight, headRz + .05 + .02 * c],
        [0, bodyRy, bodyRz],
        /* руки опущены почти вдоль тела и отведены назад */
        [.5 + .04 * b, 0, -.24 - .035 * a],
        [.5 - .04 * b, 0, .24 + .035 * a],
        /* правая нога слегка согнута в колене, левая вытянута вниз */
        [-.12 + .04 * a, -.25, -.08 - .015 * c],
        [.05 + .025 * b, 0, -.02 + .012 * c]
      ];

      /* корпус прямой, локти согнуты чуть-чуть */
      bends = [0, 0, -.18 - .05 * b, -.18 - .05 * b, .6 + .09 * b, .08 + .03 * a];

      /* от вращения руки и ноги разлетаются, а после остановки раскачиваются */
      const f = Math.max(-.15, viewer.flare);
      const w = viewer.trail;

      rots[2][0] += .7 * w;
      rots[2][2] -= 1.15 * f;
      rots[3][0] -= .7 * w;
      rots[3][2] += 1.15 * f;
      rots[4][0] -= .45 * w;
      rots[4][2] -= .3 * f;
      rots[5][0] += .45 * w;
      rots[5][2] += .3 * f;
      bends[2] -= .5 * Math.abs(w);
      bends[3] -= .5 * Math.abs(w);
      bends[4] += .45 * Math.abs(w);
      bends[5] += .45 * Math.abs(w);

      sway3 = mat4Mul(
        mat4Translate(0, 12, 0),
        mat4Mul(mat4RotY(.05 * c), mat4Mul(mat4RotZ(.025 * a), mat4Translate(0, -12, 0)))
      );
    }

    /* 1. Персонаж */
    gl.useProgram(program);
    if (bends) {
      gl.bindBuffer(gl.ARRAY_BUFFER, bentVbo);
      gl.bufferData(gl.ARRAY_BUFFER, bendGeometry(bent, bends, bentVerts), gl.DYNAMIC_DRAW);
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, bentIbo);
    } else {
      gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ibo);
    }

    gl.enableVertexAttribArray(aPos);
    gl.enableVertexAttribArray(aUV);
    gl.enableVertexAttribArray(aNrm);

    gl.vertexAttribPointer(aPos, 3, gl.FLOAT, false, 32, 0);
    gl.vertexAttribPointer(aUV, 2, gl.FLOAT, false, 32, 12);
    gl.vertexAttribPointer(aNrm, 3, gl.FLOAT, false, 32, 20);

    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, tex);

    gl.uniform1i(uTex, 0);
    gl.uniformMatrix4fv(uProjView, false, new Float32Array(projView));

    /* Камера в мировых координатах модели: цель + dist * направление взгляда.
       Направление берём из третьей строки матрицы поворота камеры в кадр. */
    gl.uniform3f(
      uCamPos,
      fit.dist * camRot[2],
      fit.dist * camRot[6],
      fit.dist * camRot[10]
    );

    const toTarget = mat4Translate(-fit.tx, -fit.ty, -fit.tz);

    gl.disable(gl.BLEND);
    gl.depthMask(true);

    for (let part = 0; part < 6; part++) {
      const [rx, ry, rz] = rots[part];
      const [px, py, pz] = SKIN_PIVOTS[part];

      const partRot = mat4Mul(
        mat4RotX(rx),
        mat4Mul(mat4RotY(ry), mat4RotZ(rz))
      );
      let local = mat4Mul(
        mat4Translate(px, py + hover, pz),
        mat4Mul(partRot, mat4Translate(-px, -py, -pz))
      );

      /* плечи вместе с руками опущены чуть ниже */
      if (fantasy && (part === 2 || part === 3)) local = mat4Mul(mat4Translate(0, -.9, 0), local);

      /* верх фигуры целиком чуть отклонён назад от бёдер — грудь смотрит вперёд */
      if (fantasy && part < 4) {
        local = mat4Mul(
          mat4Translate(0, hover - 4, 0),
          mat4Mul(mat4RotX(-.09), mat4Mul(mat4Translate(0, 4 - hover, 0), local))
        );
      }

      if (sway3) local = mat4Mul(sway3, local);
      const model = mat4Mul(base, local);
      const worldModel = mat4Mul(toTarget, local);

      gl.uniformMatrix4fv(uModel, false, new Float32Array(model));
      gl.uniformMatrix4fv(uWorldModel, false, new Float32Array(worldModel));
      gl.uniformMatrix3fv(uPartRot, false, new Float32Array([
        partRot[0], partRot[1], partRot[2],
        partRot[4], partRot[5], partRot[6],
        partRot[8], partRot[9], partRot[10]
      ]));

      const range = bends ? bent.ranges[part] : { offset: part * 72, count: 72 };

      gl.drawElements(gl.TRIANGLES, range.count, gl.UNSIGNED_SHORT, range.offset * 2);
    }

    /* 2. Мягкая тень под ногами — прозрачная, без записи глубины */
    gl.useProgram(shadowProgram);
    gl.bindBuffer(gl.ARRAY_BUFFER, shadowVbo);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, shadowIbo);

    gl.enableVertexAttribArray(shadowAPos);
    gl.enableVertexAttribArray(shadowAUV);
    gl.vertexAttribPointer(shadowAPos, 3, gl.FLOAT, false, 20, 0);
    gl.vertexAttribPointer(shadowAUV, 2, gl.FLOAT, false, 20, 12);

    [aPos, aUV, aNrm].forEach(loc => {
      if (loc !== shadowAPos && loc !== shadowAUV) gl.disableVertexAttribArray(loc);
    });

    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, shadowTex);

    gl.uniform1i(shadowUTex, 0);
    gl.uniformMatrix4fv(shadowUMVP, false, new Float32Array(mat4Mul(projView, base)));

    gl.enable(gl.BLEND);
    gl.blendFuncSeparate(gl.ONE, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.depthMask(false);
    gl.drawElements(gl.TRIANGLES, shadowIdx.length, gl.UNSIGNED_SHORT, 0);
    gl.depthMask(true);
    gl.disable(gl.BLEND);
  };

  let last = performance.now();

  const frame = now => {
    if (viewer.dead) return;

    viewer.raf = requestAnimationFrame(frame);

    const dt = Math.min(.05, Math.max(0, (now - last) / 1000));

    last = now;

    if (document.hidden || !viewer.visible || !canvas.isConnected) return;

    /* инерция раскрутки колесом: модель продолжает вращаться и плавно замедляется */
    if (viewer.spinVel) {
      viewer.targetYaw += viewer.spinVel * dt;
      viewer.spinVel *= Math.exp(-.9 * dt);

      if (Math.abs(viewer.spinVel) < .002) viewer.spinVel = 0;
    }

    viewer.spinHeat *= Math.exp(-2.6 * dt);

    /* плавное доведение поворота после перетаскивания */
    const turn = 1 - Math.exp(-10 * dt);

    const yawStep = (viewer.targetYaw - viewer.yaw) * turn;

    viewer.yaw += yawStep;

    /* две пружины: чем быстрее крутят, тем сильнее разлёт; затухают сами */
    if (!reduceMotion && dt > 0) {
      const omega = yawStep / dt;
      const flareGoal = Math.min(1, Math.abs(omega) / 14);
      const trailGoal = Math.max(-1, Math.min(1, omega / 10));

      viewer.flareVel += (55 * (flareGoal - viewer.flare) - 4.2 * viewer.flareVel) * dt;
      viewer.flare += viewer.flareVel * dt;
      viewer.trailVel += (48 * (trailGoal - viewer.trail) - 3.4 * viewer.trailVel) * dt;
      viewer.trail += viewer.trailVel * dt;
    }
    viewer.pitch += (viewer.targetPitch - viewer.pitch) * turn;

    if (!reduceMotion) viewer.progress += dt;

    /* голова и корпус плавно поворачиваются в сторону курсора */
    viewer.lookWeight += (1 - viewer.lookWeight) * (1 - Math.exp(-4.5 * dt));

    const aimSmooth = 1 - Math.exp(-10 * dt);

    viewer.smoothAimX += (viewer.aimX - viewer.smoothAimX) * aimSmooth;
    viewer.smoothAimY += (viewer.aimY - viewer.smoothAimY) * aimSmooth;

    let lookTarget = -viewer.yaw + .55 * viewer.smoothAimX;

    lookTarget = Math.atan2(Math.sin(lookTarget), Math.cos(lookTarget));
    lookTarget = Math.max(-1.12, Math.min(1.12, lookTarget));

    const nextLook = viewer.lookYaw + (lookTarget - viewer.lookYaw) * (1 - Math.exp(-7.5 * dt));
    const maxStep = 3.5 * dt;
    const lookDiff = nextLook - viewer.lookYaw;

    viewer.lookYaw += Math.abs(lookDiff) <= maxStep
      ? lookDiff
      : Math.sign(lookDiff) * maxStep;

    draw();
  };

  const observer = new IntersectionObserver(entries => {
    viewer.visible = entries[entries.length - 1].isIntersecting;
  });

  observer.observe(canvas);

  const touch = () => {
    viewer.touched = true;
    canvas.closest(".idc-skin")?.classList.add("touched");
  };

  const clampPitch = value => Math.max(-0.12, Math.min(0.85, value));

  canvas.addEventListener("pointerdown", event => {
    viewer.drag = { x: event.clientX, y: event.clientY };
    viewer.spinVel = 0;
    viewer.spinHeat = 0;

    try {
      canvas.setPointerCapture(event.pointerId);
    } catch {
      /* синтетические события и некоторые браузеры не дают захватить указатель */
    }

    touch();

    event.preventDefault();
  });

  canvas.addEventListener("pointermove", event => {
    if (!viewer.drag) return;

    const rect = canvas.getBoundingClientRect();

    /* вращение с одинаковой чувствительностью по обеим осям */
    const speed = 5.2 / Math.max(160, rect.height || 300);

    viewer.targetYaw += (event.clientX - viewer.drag.x) * speed;
    viewer.targetPitch = clampPitch(viewer.targetPitch + (event.clientY - viewer.drag.y) * speed);

    viewer.drag.x = event.clientX;
    viewer.drag.y = event.clientY;
  });

  /* Голова и корпус смотрят в сторону курсора в любой точке страницы,
     а не только пока он находится над рамкой с моделью. */
  const followPointer = event => {
    if (event.pointerType === "touch") return;

    const rect = canvas.getBoundingClientRect();

    if (!rect.width || !rect.height) return;

    const cx = rect.left + rect.width / 2;
    const cy = rect.top + rect.height * .35;
    const spanX = Math.max(1, (window.innerWidth || rect.width) * .5);
    const spanY = Math.max(1, (window.innerHeight || rect.height) * .5);

    viewer.aimX = Math.max(-1.4, Math.min(1.4, (event.clientX - cx) / spanX));
    viewer.aimY = Math.max(-1.25, Math.min(1.25, -(event.clientY - cy) / spanY));
  };

  window.addEventListener("pointermove", followPointer, { passive: true });

  const endDrag = () => {
    viewer.drag = null;
  };

  canvas.addEventListener("pointerup", endDrag);
  canvas.addEventListener("pointercancel", endDrag);
  canvas.addEventListener("lostpointercapture", endDrag);

  /* Колесо мыши над рамкой: вниз — раскрутка вправо, вверх — влево.
     Импульс копится в угловой скорости: модель можно закрутить сильно,
     а потом она сама постепенно замедляется по инерции. */
  canvas.addEventListener("wheel", event => {
    if (event.ctrlKey) return;

    const unit = event.deltaMode === 1 ? 32 : event.deltaMode === 2 ? window.innerHeight : 1;
    let delta = event.deltaY * unit;

    if (!delta) return;

    /* сильные рывки колеса ограничиваем, чтобы модель не прыгала */
    delta = Math.max(-260, Math.min(260, delta));

    event.preventDefault();
    event.stopPropagation();

    /* каждый следующий быстрый щелчок колеса поддаёт газу сильнее */
    viewer.spinHeat = Math.min(1.2, viewer.spinHeat + Math.abs(delta) * .001);

    const impulse = delta * .0055 * (1 + viewer.spinHeat * 2.8);

    viewer.spinVel = Math.max(-38, Math.min(38, viewer.spinVel + impulse));

    touch();
  }, { passive: false });

  canvas.addEventListener("keydown", event => {
    const step = {
      ArrowLeft: [-.2, 0],
      ArrowRight: [.2, 0],
      ArrowUp: [0, -.1],
      ArrowDown: [0, .1]
    }[event.key];

    if (!step) return;

    viewer.targetYaw += step[0];
    viewer.targetPitch = clampPitch(viewer.targetPitch + step[1]);

    touch();

    event.preventDefault();
  });

  canvas.addEventListener("webglcontextlost", event => {
    event.preventDefault();
    viewer.dead = true;
  });

  /* Какой скин показывать: свой (upload) или по нику */
  viewer.setSource = (key, upload) => {
    if (key === viewer.key) return;

    const first = !viewer.key;

    viewer.key = key;

    const token = ++viewer.token;

    if (first || !upload) setSkin(fallbackSkin(nick));

    const apply = skin => {
      if (skin && token === viewer.token && !viewer.dead) setSkin(skin);
    };

    if (upload) {
      loadImage(upload)
        .then(normalizeSkin)
        .then(skin => skin ? apply(skin) : fetchSkin(nick).then(apply))
        .catch(() => { fetchSkin(nick).then(apply); });
    } else {
      fetchSkin(nick).then(apply);
    }
  };

  viewer.destroy = () => {
    if (viewer.dead && !viewer.raf) return;

    viewer.dead = true;

    cancelAnimationFrame(viewer.raf);
    viewer.raf = 0;

    observer.disconnect();
    window.removeEventListener("pointermove", followPointer);

    gl.getExtension("WEBGL_lose_context")?.loseContext();
  };

  viewer.raf = requestAnimationFrame(frame);

  return viewer;
}

/* Вставляет просмотрщики в карточки на странице. Если карточку перерисовали
   (предпросмотр в кабинете), тот же canvas переезжает в новую разметку,
   поэтому поворот не сбрасывается и WebGL не создаётся заново. */
function mountSkinViewers(root = document) {
  root.querySelectorAll(".idc-skin[data-nick]").forEach(box => {
    const nick = box.dataset.nick;
    const view = box.querySelector(".idc-skin-view");
    const upload = skinSources.get(nick) || "";
    const key = upload ? "u" + upload.length + ":" + upload.slice(-32) : "n";

    let viewer = skinViewers.get(nick);

    if (!viewer || viewer.dead) {
      viewer?.destroy();
      viewer = createSkinViewer(nick);

      if (!viewer) return;

      skinViewers.set(nick, viewer);
    }

    if (viewer.canvas.parentNode !== view) {
      view.querySelectorAll("canvas.idc-skin-canvas").forEach(old => {
        if (old !== viewer.canvas) old.remove();
      });

      view.appendChild(viewer.canvas);
    }

    box.classList.add("live");
    box.classList.toggle("touched", viewer.touched);

    viewer.setSource(key, upload);
  });

  skinViewers.forEach((viewer, nick) => {
    if (!viewer.canvas.isConnected) {
      viewer.destroy();
      skinViewers.delete(nick);
    }
  });
}

/* Пиксельные значки соцсетей: общие для player.html и предпросмотра в кабинете. */
const SOCIAL_GLYPHS = {
  telegram:["..........#","........###","......#####","....#######","..#########","...###.####","....#..####",".......###."],
  discord:[".##...##.","#########","##.###.##","##.###.##","#########",".##.#.##.","..#...#.."],
  youtube:[".#####.","#######","##.####","##..###","##.####","#######",".#####."],
  patreon:["#...####.","#..######","#.#######","#.#######","#.#######","#..######","#...####.","#........"],
  boosty:["...####.","..####..",".####...","#######.","..####..","..###...",".###....",".##....."],
  custom:[".........","##.....##","#.#####.#","#.#####.#",".#.....#.","##.....##","........."]
};

function socialIcon(key) {
  const rows = SOCIAL_GLYPHS[key] || SOCIAL_GLYPHS.custom;
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("viewBox", `0 0 ${rows[0].length} ${rows.length}`);
  svg.setAttribute("shape-rendering", "crispEdges");
  svg.setAttribute("fill", "currentColor");
  svg.setAttribute("aria-hidden", "true");
  rows.forEach((line, y) => [...line].forEach((cell, x) => {
    if (cell !== "#") return;
    const rect = document.createElementNS(ns, "rect");
    rect.setAttribute("x", x);
    rect.setAttribute("y", y);
    rect.setAttribute("width", "1");
    rect.setAttribute("height", "1");
    svg.appendChild(rect);
  }));
  return svg;
}

  window.MSBSkin = {
    socialIcon,
    setSource(nick, upload) {
      skinSources.set(String(nick), upload || "");
    },
    mount(root) {
      mountSkinViewers(root || document);
    },
    reset(nick) {
      const viewer = skinViewers.get(String(nick));
      if (!viewer || viewer.dead) return;
      viewer.targetYaw = SKIN_VIEW_YAW;
      viewer.targetPitch = SKIN_VIEW_PITCH;
      viewer.spinVel = 0;
    },
    viewer(nick) {
      return skinViewers.get(String(nick)) || null;
    },
    avatar,
    barcode,
    cardNumber
  };
})();
