/** WebGL2 post/compositor for the professional effects layer (single canvas, no dependencies).
 * One pass: shot transition, rotation/zoom/shake, barrel distortion, radial chromatic aberration,
 * multi-radius bright glow in linear light, S-curve, saturation, vignette and film grain.
 * Create after the DOM:
 *   const comp = new ProCompositor(canvas); comp.setTexture(0, imageA); comp.setTexture(1, imageB);
 *   comp.render({ time, mix, zoom, rotate, shakeX, shakeY, chroma, distort, glow, threshold, contrast, saturation, vignette, grain });
 */
const VERT = `#version 300 es
in vec2 aPos; out vec2 vUv;
void main() { vUv = aPos * 0.5 + 0.5; gl_Position = vec4(aPos, 0.0, 1.0); }`;

const FRAG = `#version 300 es
precision highp float;
uniform sampler2D uA, uB;
uniform vec2 uResolution, uShake;
uniform float uMix, uZoom, uRotate, uChroma, uDistort, uGlow, uThreshold;
uniform float uContrast, uSaturation, uVignette, uGrain, uTime;
out vec4 outColor;

float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123); }

vec2 mirrorUv(vec2 uv) { vec2 t = mod(uv, 2.0); return 1.0 - abs(1.0 - t); }

vec2 sceneUv(vec2 uv) {
  vec2 c = uv - 0.5;
  float a = radians(uRotate);
  c = mat2(cos(a), -sin(a), sin(a), cos(a)) * c / uZoom + uShake;
  vec2 p = c + 0.5;
  vec2 q = p * 2.0 - 1.0;
  q *= 1.0 + uDistort * dot(q, q);
  return q * 0.5 + 0.5;
}

vec3 sampleRgb(sampler2D tex, vec2 uv, vec2 ca) {
  vec3 c;
  c.r = texture(tex, mirrorUv(uv + ca)).r;
  c.g = texture(tex, mirrorUv(uv)).g;
  c.b = texture(tex, mirrorUv(uv - ca)).b;
  return c;
}

vec3 linearize(vec3 c) { return pow(max(c, 0.0), vec3(2.2)); }
vec3 encode(vec3 c) { return pow(max(c, 0.0), vec3(1.0 / 2.2)); }

vec3 sceneAt(vec2 uv, float chroma) {
  float rad = length(uv - 0.5);
  vec2 ca = (uv - 0.5) * chroma * rad;
  vec3 a = sampleRgb(uA, sceneUv(uv), ca);
  vec3 b = sampleRgb(uB, sceneUv(uv), ca);
  return mix(a, b, uMix);
}

void main() {
  vec2 uv = gl_FragCoord.xy / uResolution;
  vec3 col = sceneAt(uv, uChroma);
  col = linearize(col);

  // Multi-radius glow: thresholded bright pass, two rings of 8 directional samples.
  vec3 bright = max(col - uThreshold, 0.0);
  vec3 glow = vec3(0.0);
  float aspect = uResolution.x / uResolution.y;
  for (int ring = 0; ring < 2; ring++) {
    float radius = (ring == 0 ? 0.012 : 0.032) * uGlow;
    for (int i = 0; i < 8; i++) {
      float ang = float(i) * 0.785398 + float(ring) * 0.4;
      vec2 off = vec2(cos(ang) / aspect, sin(ang)) * radius;
      vec3 s = linearize(sceneAt(uv + off, 0.0));
      glow += max(s - uThreshold, 0.0);
    }
  }
  col += glow * (uGlow * 0.06);

  // S-curve, saturation, vignette, grain in linear-ish space.
  col = mix(col, col * col * (3.0 - 2.0 * col), uContrast);
  float luma = dot(col, vec3(0.2126, 0.7152, 0.0722));
  col = mix(vec3(luma), col, uSaturation);
  float d = length(uv - 0.5);
  col *= 1.0 - uVignette * smoothstep(0.35, 0.85, d);
  col += (hash(uv * uResolution + uTime * 311.0) - 0.5) * uGrain;

  outColor = vec4(encode(col), 1.0);
}`;

function compile(gl, type, source) {
  const shader = gl.createShader(type);
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw new Error('shader: ' + gl.getShaderInfoLog(shader));
  return shader;
}

export class ProCompositor {
  constructor(canvas) {
    this.canvas = canvas;
    const gl = canvas.getContext('webgl2', { alpha: false, antialias: false, preserveDrawingBuffer: true });
    if (!gl) throw new Error('WebGL2 is not available');
    this.gl = gl;
    const program = gl.createProgram();
    gl.attachShader(program, compile(gl, gl.VERTEX_SHADER, VERT));
    gl.attachShader(program, compile(gl, gl.FRAGMENT_SHADER, FRAG));
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error('link: ' + gl.getProgramInfoLog(program));
    this.program = program;
    gl.useProgram(program);
    const buffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    const location = gl.getAttribLocation(program, 'aPos');
    gl.enableVertexAttribArray(location);
    gl.vertexAttribPointer(location, 2, gl.FLOAT, false, 0, 0);
    this.uniforms = {};
    for (const name of ['uA', 'uB', 'uResolution', 'uShake', 'uMix', 'uZoom', 'uRotate', 'uChroma', 'uDistort',
      'uGlow', 'uThreshold', 'uContrast', 'uSaturation', 'uVignette', 'uGrain', 'uTime']) {
      this.uniforms[name] = gl.getUniformLocation(program, name);
    }
    this.textures = [];
  }

  setTexture(slot, image, { flipY = false } = {}) {
    const gl = this.gl;
    if (!this.textures[slot]) { this.textures[slot] = gl.createTexture(); }
    gl.activeTexture(gl.TEXTURE0 + slot);
    gl.bindTexture(gl.TEXTURE_2D, this.textures[slot]);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, flipY);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, image);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.useProgram(this.program);
    gl.uniform1i(this.uniforms[slot === 0 ? 'uA' : 'uB'], slot);
  }

  render({ time = 0, mix = 0, zoom = 1, rotate = 0, shakeX = 0, shakeY = 0, chroma = 0, distort = 0,
    glow = 0.4, threshold = 0.55, contrast = 0.35, saturation = 1.05, vignette = 0.25, grain = 0.02 } = {}) {
    const gl = this.gl, u = this.uniforms;
    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    gl.useProgram(this.program);
    gl.uniform1f(u.uMix, mix); gl.uniform1f(u.uZoom, zoom); gl.uniform1f(u.uRotate, rotate);
    gl.uniform2f(u.uShake, shakeX, shakeY);
    gl.uniform1f(u.uChroma, chroma); gl.uniform1f(u.uDistort, distort); gl.uniform1f(u.uGlow, glow);
    gl.uniform1f(u.uThreshold, threshold); gl.uniform1f(u.uContrast, contrast); gl.uniform1f(u.uSaturation, saturation);
    gl.uniform1f(u.uVignette, vignette); gl.uniform1f(u.uGrain, grain); gl.uniform1f(u.uTime, time);
    gl.uniform2f(u.uResolution, this.canvas.width, this.canvas.height);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }
}
