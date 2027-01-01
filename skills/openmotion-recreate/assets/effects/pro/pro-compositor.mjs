/** OpenMotion ProCompositor (WebGL2).
 * Pipeline: scene (transition/camera/chroma/distortion + multi-sample motion blur) -> linear HDR
 * scene target -> dual-Kawase bloom (4 downsample 5-tap, 4 upsample 9-tap tent, threshold+knee)
 * -> final pass: light wrap for an RGBA foreground layer, S-curve, saturation, vignette, grain.
 * Usage: const c = new ProCompositor(canvas); c.setTexture(0, imgA); c.setTexture(1, imgB);
 *        c.setForeground(fgPngWithAlpha); c.render({ time, mix, zoom, rotate, shakeX, shakeY,
 *        chroma, distort, bloomThreshold, bloomKnee, bloomRadius, bloomIntensity, wrapSize,
 *        wrapIntensity, wrapTint, wrapMode, contrast, saturation, vignette, grain });
 * Stage 40 adds a Lightroom/Adobe-style Develop stack (exposureEv, whites/blacks, dehaze/texture,
 * toneCurve + RGB channel curves, 8-band HSL mixer, 3-way Color Grading with blending/balance).
 * Motion blur is derived from the delta of zoom/rotate/shake between consecutive render() calls;
 * pass `motionBlur:false` to disable, or `cameraDelta:{zoom,rotate,shakeX,shakeY,samples}` to override. */

import { depthOfFieldPx } from './pro-math.mjs';
import { buildToneCurveLut, normalizeToneCurves, normalizeHslBand, normalizeColorWheel, isColorWheelActive, normalizeCurveRegions } from './pro-color.mjs';

const VERT = `#version 300 es
in vec2 aPos; out vec2 vUv;
void main() { vUv = aPos * 0.5 + 0.5; gl_Position = vec4(aPos, 0.0, 1.0); }`;

const SCENE_FRAG = `#version 300 es
precision highp float;
uniform sampler2D uA, uB, uFg;
uniform float uHasFg;
uniform float uFgScale; uniform vec2 uFgOffset;
uniform vec2 uResolution, uShake, uMbShake;
uniform float uMix, uMaskOnly, uZoom, uRotate, uChroma, uDistort, uMbZoom, uMbRotate, uMbSamples;
out vec4 outColor;

vec2 mirrorUv(vec2 uv) { vec2 t = mod(uv, 2.0); return 1.0 - abs(1.0 - t); }
vec2 sceneUv(vec2 uv, float zoom, float rotate, vec2 shake) {
  vec2 c = uv - 0.5; float a = radians(rotate);
  c = mat2(cos(a), -sin(a), sin(a), cos(a)) * c / zoom + shake;
  vec2 q = (c + 0.5) * 2.0 - 1.0;
  q *= 1.0 + uDistort * dot(q, q);
  return q * 0.5 + 0.5;
}
vec3 sampleRgb(sampler2D tex, vec2 uv, vec2 ca) {
  return vec3(texture(tex, mirrorUv(uv + ca)).r, texture(tex, mirrorUv(uv)).g, texture(tex, mirrorUv(uv - ca)).b);
}
vec3 sceneAt(vec2 uv, float zoom, float rotate, vec2 shake) {
  float rad = length(uv - 0.5); vec2 ca = (uv - 0.5) * uChroma * rad;
  vec2 p = sceneUv(uv, zoom, rotate, shake);
  return mix(sampleRgb(uA, p, ca), sampleRgb(uB, p, ca), uMix);
}
vec2 fgUv(vec2 uv) { return (uv - 0.5 - uFgOffset) / uFgScale + 0.5; }
void main() {
  vec2 uv = gl_FragCoord.xy / uResolution;
  int count = int(uMbSamples + 0.5);
  vec3 col = vec3(0.0);
  for (int i = 0; i < 16; i++) {
    if (i >= count) break;
    float f = count > 1 ? float(i) / float(count - 1) : 1.0;
    col += sceneAt(uv, uZoom - uMbZoom * (1.0 - f), uRotate - uMbRotate * (1.0 - f), uShake - uMbShake * (1.0 - f));
  }
  col /= float(count);
  // Native-background mode (uMaskOnly): the matte is control data for the full original
  // frame, so it must follow the same camera transform as that frame. In layered mode
  // it stays on its layer registration (fgUv).
  float maskA = 0.0;
  if (uHasFg > 0.5) maskA = texture(uFg, uMaskOnly > 0.5 ? sceneUv(uv, uZoom, uRotate, uShake) : fgUv(uv)).a;
  outColor = vec4(pow(max(col, 0.0), vec3(2.2)), maskA);
}`;

const DOWN_FRAG = `#version 300 es
precision highp float;
uniform sampler2D uTex; uniform vec2 uTexel; uniform float uThreshold, uKnee, uRadius, uPrefilter;
out vec4 outColor;
void main() {
  vec2 uv = gl_FragCoord.xy * uTexel; vec2 d = uTexel * uRadius;
  vec4 s = texture(uTex, uv) * 4.0;
  s += texture(uTex, uv + vec2(-d.x, -d.y)) + texture(uTex, uv + vec2(d.x, -d.y));
  s += texture(uTex, uv + vec2(-d.x, d.y)) + texture(uTex, uv + vec2(d.x, d.y));
  s /= 8.0;
  if (uPrefilter > 0.5) {
    float luma = dot(s.rgb, vec3(0.2126, 0.7152, 0.0722));
    float w = smoothstep(max(uThreshold - uKnee, 0.0), uThreshold + uKnee, luma);
    s.rgb *= w;
  }
  outColor = s;
}`;

const UP_FRAG = `#version 300 es
precision highp float;
uniform sampler2D uLower, uHigher; uniform vec2 uTexel; uniform float uRadius;
out vec4 outColor;
void main() {
  vec2 uv = gl_FragCoord.xy * uTexel; vec2 d = uTexel * uRadius;
  vec3 s = texture(uLower, uv).rgb * 4.0;
  s += (texture(uLower, uv + vec2(-d.x, 0.0)).rgb + texture(uLower, uv + vec2(d.x, 0.0)).rgb
      + texture(uLower, uv + vec2(0.0, -d.y)).rgb + texture(uLower, uv + vec2(0.0, d.y)).rgb) * 2.0;
  s += texture(uLower, uv + vec2(-d.x, -d.y)).rgb + texture(uLower, uv + vec2(d.x, -d.y)).rgb
     + texture(uLower, uv + vec2(-d.x, d.y)).rgb + texture(uLower, uv + vec2(d.x, d.y)).rgb;
  s = s / 16.0 + texture(uHigher, uv).rgb;
  outColor = vec4(s, 1.0);
}`;

const FINAL_FRAG = `#version 300 es
precision highp float;
uniform sampler2D uScene, uBloom, uFg, uWrapNarrow, uWrapWide, uMid;
uniform vec2 uResolution;
uniform float uBloomIntensity, uHasFg, uMaskOnly, uWrapSize, uWrapIntensity, uWrapMode;
uniform float uDofPx, uWrapMix, uExposure;
uniform float uScanlineStrength, uScanlineCount, uChromaBleed, uRetroJitter, uVignetteWarmth, uBlackLift;
uniform float uHasMid, uFgScale, uRimIntensity, uMaskedBloom;
uniform vec2 uFgOffset;
uniform vec3 uRimTint;
uniform float uSharpenStrength, uClarity, uHalation, uAnamorphicStreak, uGlitchAmount, uRgbSplitDir, uZoomBlurStrength, uSpinBlurAngle, uLetterboxRatio, uColorLutPreset, uRadialBlur;
uniform sampler2D uDepth, uHud, uMaterialMask;
uniform float uHasMaterialMask, uMaterialAmount, uMaterialHueCenter, uMaterialHueWidth, uMaterialSatMin, uMaterialValMin, uMaterialValMax;
uniform float uMaterialTargetHue, uMaterialTargetSat, uMaterialValueMul, uMaterialValueLift, uMaterialFlowHue, uMaterialFlowFreq, uMaterialFlowSkew, uMaterialFlowSpeed, uMaterialGlow, uMaterialStream, uMaterialMaskInvert, uMaterialLiquid, uMaterialRootStart, uMaterialRootEnd;
uniform float uAlphaCrisp;
uniform float uHasDepth, uDepthStrength, uDofFocusDistance, uDebandStrength, uHasHud;
uniform vec2 uParallaxOffset, uHudShake, uHudParallaxOffset;
uniform vec3 uWrapTint;
uniform float uContrast, uSaturation, uVignette, uGrain, uTime;
uniform float uTemperature, uTint, uHighlights, uShadows, uVibrance, uHueShift;
uniform float uGradeActive;
uniform vec3 uLift, uGamma, uGain, uSplitShadow, uSplitHighlight;
uniform float uExposureEv, uWhites, uBlacks, uDehaze, uTextureStrength;
uniform float uDisplayGradeActive, uCurveRegionActive, uToneCurveActive, uHslActive, uColorGradeActive;
uniform float uColorGradeBlending, uColorGradeBalance;
uniform vec4 uCurveRegions;
uniform float uHslHue[8], uHslSat[8], uHslLum[8];
uniform vec3 uColorGradeShadow, uColorGradeMidtone, uColorGradeHighlight;
uniform sampler2D uToneCurve;
uniform float uTrailAmount, uTrailGain;
uniform vec2 uTrailShift;
uniform sampler2D uTrail;
out vec4 outColor;
float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123); }
vec3 screenBlend(vec3 a, vec3 b) { return 1.0 - (1.0 - clamp(a, 0.0, 1.0)) * (1.0 - clamp(b, 0.0, 1.0)); }
float crispA(float a) { float t = smoothstep(0.16, 0.72, clamp(a, 0.0, 1.0)); return mix(clamp(a, 0.0, 1.0), t, clamp(uAlphaCrisp, 0.0, 1.0)); }
vec3 rgb2hsv(vec3 c) { vec4 K = vec4(0.0, -1.0 / 3.0, 2.0 / 3.0, -1.0); vec4 p = mix(vec4(c.bg, K.wz), vec4(c.gb, K.xy), step(c.b, c.g)); vec4 q = mix(vec4(p.xyw, c.r), vec4(c.r, p.yzx), step(p.x, c.r)); float d = q.x - min(q.w, q.y); float e = 1.0e-10; return vec3(abs(q.z + (q.w - q.y) / (6.0 * d + e)), d / (q.x + e), q.x); }
vec3 hsv2rgb(vec3 c) { vec3 p = abs(fract(c.xxx + vec3(0.0, 2.0 / 3.0, 1.0 / 3.0)) * 6.0 - 3.0); return c.z * mix(vec3(1.0), clamp(p - 1.0, 0.0, 1.0), c.y); }
float hslBandWeight(float hue, float center, float width) {
  float d = abs(mod(hue - center + 180.0, 360.0) - 180.0);
  return max(0.0, 1.0 - d / width);
}
float toneRegionWeight(float l, float center, float sigma) {
  float z = (l - center) / sigma;
  return exp(-0.5 * z * z);
}
float toneCurveAt(int row, float x) {
  return texture(uToneCurve, vec2((clamp(x, 0.0, 1.0) * 255.0 + 0.5) / 256.0, (float(row) + 0.5) / 4.0)).r;
}
void addColorWheel(inout vec3 col, vec3 wheel, float weight) {
  float sat = clamp(wheel.y, 0.0, 1.0);
  if (sat > 0.0001) {
    vec3 tint = hsv2rgb(vec3(fract(wheel.x / 360.0), sat, 1.0));
    tint -= vec3(dot(tint, vec3(0.2126, 0.7152, 0.0722)));
    col += tint * weight * 0.35;
  }
  col *= 1.0 + clamp(wheel.z, -1.0, 1.0) * weight * 0.30;
}
vec3 softLight(vec3 a, vec3 b) {
  vec3 lo = 2.0 * a * b + a * a * (1.0 - 2.0 * b);
  vec3 hi = sqrt(a) * (2.0 * b - 1.0) + 2.0 * a * (1.0 - b);
  return mix(lo, hi, step(0.5, b));
}
vec3 rgb2yiq(vec3 c) { return vec3(dot(c, vec3(0.299, 0.587, 0.114)), dot(c, vec3(0.596, -0.274, -0.322)), dot(c, vec3(0.211, -0.523, 0.312))); }
vec3 yiq2rgb(vec3 c) { return vec3(c.x + 0.956 * c.y + 0.621 * c.z, c.x - 0.272 * c.y - 0.647 * c.z, c.x - 1.106 * c.y + 1.703 * c.z); }
vec2 fgUv(vec2 uv) { return (uv - 0.5 - uFgOffset) / uFgScale + 0.5; }
vec2 depthBgUv(vec2 uv) {
  if (uHasDepth < 0.5 || uDepthStrength <= 0.0) return uv;
  float d = texture(uDepth, uv).r;
  vec2 p = uv + uParallaxOffset * (1.0 - d) * uDepthStrength;
  return (p - 0.5) / 1.04 + 0.5;
}
vec2 hudUv(vec2 uv) { return clamp(uv + uHudShake + uHudParallaxOffset, 0.0, 1.0); }
float bloomMaskAt(vec2 uv) {
  if (uHasFg < 0.5 || uMaskedBloom < 0.5) return 1.0;
  float fa;
  if (uMaskOnly > 0.5) fa = clamp(texture(uScene, uv).a, 0.0, 1.0);
  else fa = clamp(texture(uFg, fgUv(uv)).a, 0.0, 1.0);
  fa = crispA(fa);
  vec4 nb = texture(uWrapNarrow, uv), wb = texture(uWrapWide, uv);
  vec4 bl = mix(nb, wb, uWrapMix);
  float eroded = uMaskOnly > 0.5 ? smoothstep(0.45, 0.78, bl.a) : smoothstep(0.55, 0.92, bl.a);
  float edgeBand = fa * (1.0 - eroded);
  float fgGlow = clamp(fa + edgeBand, 0.0, 1.0);
  return mix(0.30, 1.0, fgGlow);
}
// Neighbourhoods for the final-composite filters. These sample the same
// background + bloom + foreground (with Light Wrap/Rim strictly on the alpha
// edge band) that main() composes, so sharpen/clarity/halation/streak also see
// the cut-out character instead of only uScene. Keep these helpers free of
// whole-frame operations that cannot be evaluated at arbitrary output pixels.
vec3 compositeAt(vec2 uv) {
  vec3 bg = texture(uScene, depthBgUv(uv)).rgb;
  if (uHasMid > 0.5) { vec4 mm = texture(uMid, uv); bg = mix(bg, pow(max(mm.rgb, 0.0), vec3(2.2)), clamp(mm.a, 0.0, 1.0)); }
  bg += texture(uBloom, uv).rgb * uBloomIntensity * bloomMaskAt(uv);
  if (uHasFg > 0.5) {
    float fa; vec3 fg = vec3(0.0);
    if (uMaskOnly > 0.5) fa = clamp(texture(uScene, uv).a, 0.0, 1.0);
    else { vec4 f = texture(uFg, fgUv(uv)); fa = clamp(f.a, 0.0, 1.0); fg = pow(max(f.rgb, 0.0), vec3(2.2)); }
    fa = crispA(fa);
    vec4 narrow = texture(uWrapNarrow, uv), wide = texture(uWrapWide, uv);
    vec4 blurred = mix(narrow, wide, uWrapMix);
    float eroded = uMaskOnly > 0.5 ? smoothstep(0.45, 0.78, blurred.a) : smoothstep(0.55, 0.92, blurred.a);
    // Native mode: only a confident opaque silhouette may emit Rim/Light Wrap.
    // isnet leaves broad 0.2–0.6-alpha haze on fast red-witch poses; weighting
    // that raw semi-alpha painted an entire grey overlay over the frame.
    float wrapGate = uMaskOnly > 0.5 ? smoothstep(0.70, 0.95, fa) : fa;
    float edgeBand = wrapGate * (1.0 - eroded);
    vec3 wrapLight = blurred.rgb * uWrapTint * uWrapIntensity * edgeBand;
    if (uMaskOnly > 0.5) {
      // Native frame stays untouched; the matte only gates local light on its inner band.
      bg = uWrapMode < 0.5 ? screenBlend(bg, wrapLight) : softLight(bg, wrapLight);
      bg = screenBlend(bg, uRimTint * uRimIntensity * edgeBand);
    } else {
      vec3 litFg = uWrapMode < 0.5 ? screenBlend(fg, wrapLight) : softLight(fg, wrapLight);
      litFg = screenBlend(litFg, uRimTint * uRimIntensity * edgeBand);
      bg = mix(bg, litFg, fa);
    }
  }
  return bg;
}
void main() {
  vec2 uv = gl_FragCoord.xy / uResolution;
  if (uRetroJitter > 0.0) uv += vec2(sin(uTime * 137.3) * uRetroJitter, cos(uTime * 91.7) * uRetroJitter * 0.6);
  // Stage 24 scanline / micro-slice glitch. Sparse 3-px rows get a tiny
  // horizontal offset (|dx| <= 0.010 = 19.2 px at 1920), never a 28-brick mosaic.
  if (uGlitchAmount > 0.0) {
    float amt = clamp(uGlitchAmount, 0.0, 1.0);
    float tick = floor(uTime * 18.0);
    float row = floor(uv.y * 360.0);
    float gate = step(0.86, hash(vec2(row * 0.71, tick + 3.0)));
    float gdir = hash(vec2(row + 11.0, tick * 1.9)) * 2.0 - 1.0;
    uv.x = clamp(uv.x + gate * gdir * amt * 0.010, 0.0, 1.0);
  }
  vec3 base = texture(uScene, depthBgUv(uv)).rgb;
  // Depth of field: 24 golden-angle samples on a disc; radius comes from the layer depth.
  if (uDofPx > 0.25) {
    float depthFocus = uHasDepth > 0.5 ? abs(texture(uDepth, uv).r - uDofFocusDistance) : 1.0;
    float radius = (uDofPx / uResolution.y) * depthFocus;
    vec3 acc = vec3(0.0);
    for (int i = 0; i < 24; i++) {
      float fi = float(i);
      float r = sqrt((fi + 0.5) / 24.0);
      float th = fi * 2.39996323;
      acc += texture(uScene, depthBgUv(uv + vec2(cos(th), sin(th)) * r * radius)).rgb;
    }
    base = acc / 24.0;
  }
  // Short flow-transition radial blur (used only on the 3 frames around a cut).
  if (uRadialBlur > 0.001) {
    vec3 rb = vec3(0.0);
    for (int i = 0; i < 10; i++) {
      float f = float(i) / 9.0;
      vec2 q = (uv - 0.5) * (1.0 - f * uRadialBlur * 0.075) + 0.5;
      rb += texture(uScene, q).rgb;
    }
    base = mix(base, rb / 10.0, clamp(uRadialBlur * 1.1, 0.0, 1.0));
  }
  // Mid-ground layer: particles / light rays / transition flashes sit BEHIND the cut-out foreground
  // but IN FRONT of the (DOF-blurred) background, before bloom and grade.
  if (uHasMid > 0.5) {
    vec4 m = texture(uMid, uv);
    base = mix(base, pow(max(m.rgb, 0.0), vec3(2.2)), clamp(m.a, 0.0, 1.0));
  }
  vec3 col = base + texture(uBloom, uv).rgb * uBloomIntensity * bloomMaskAt(uv);
  // VHS chroma bleed is applied to the BACKGROUND composite only (before foreground is drawn), so shifted background chroma can never bleed through the cut-out FG.
  if (uChromaBleed > 0.00001) {
    vec3 shifted = texture(uScene, uv + vec2(uChromaBleed, 0.0)).rgb + texture(uBloom, uv).rgb * uBloomIntensity;
    vec3 a = rgb2yiq(col), b = rgb2yiq(shifted);
    col = yiq2rgb(vec3(a.x, mix(a.yz, b.yz, 0.65)));
  }
  if (uHasFg > 0.5) {
    float fa; vec3 fg = vec3(0.0);
    if (uMaskOnly > 0.5) fa = clamp(texture(uScene, uv).a, 0.0, 1.0);
    else { vec4 f = texture(uFg, fgUv(uv)); fa = clamp(f.a, 0.0, 1.0); fg = pow(max(f.rgb, 0.0), vec3(2.2)); }
    fa = crispA(fa);
    // Multi-scale wrap: quarter-res (narrow) and eighth-res (wide) from the wrap pyramid.
    vec4 narrow = texture(uWrapNarrow, uv), wide = texture(uWrapWide, uv);
    vec4 blurred = mix(narrow, wide, uWrapMix);
    float aBlur = blurred.a; vec3 bgBlur = blurred.rgb;
    // Light Wrap lives STRICTLY inside a narrow silhouette band: fg.a * (1 - erodedAlpha),
    // where erodedAlpha is the blurred alpha clamped to the solid interior. No full-frame halo / spill.
    float eroded = uMaskOnly > 0.5 ? smoothstep(0.45, 0.78, aBlur) : smoothstep(0.55, 0.92, aBlur);
    float wrapGate = uMaskOnly > 0.5 ? smoothstep(0.70, 0.95, fa) : fa;
    float edgeBand = wrapGate * (1.0 - eroded);
    vec3 wrapLight = bgBlur * uWrapTint * uWrapIntensity * edgeBand;
    if (uMaskOnly > 0.5) {
      // Native background: original scene pixels are never replaced by fg/clean-plate.
      // Matting controls only the narrow local light band.
      col = uWrapMode < 0.5 ? screenBlend(col, wrapLight) : softLight(col, wrapLight);
      col = screenBlend(col, uRimTint * uRimIntensity * edgeBand);
    } else {
      vec3 litFg = uWrapMode < 0.5 ? screenBlend(fg, wrapLight) : softLight(fg, wrapLight);
      // Thin rim light on the same inner silhouette band (fg.a * (1 - erodedAlpha)).
      litFg = screenBlend(litFg, uRimTint * uRimIntensity * edgeBand);
      // Foreground stays pixel-sharp and opaque by its own alpha; nothing is added outside it.
      col = mix(col, litFg, fa);
    }
  }
  // Focus falloff (Stage 17.2): face-safe centre stays razor sharp; zoom/spin blur and
  // RGB split only act toward the edges of frame via a radial mask.
  float edgeMask = smoothstep(0.18, 0.75, length(uv - 0.5));
  float zoomAmt = uZoomBlurStrength * edgeMask;
  float spinAmt = uSpinBlurAngle * edgeMask;
  if (zoomAmt > 0.0 || spinAmt != 0.0) {
    vec3 zb = vec3(0.0);
    for (int i = 0; i < 8; i++) {
      float f = float(i) / 7.0;
      float k = 1.0 - f * zoomAmt * 0.14;
      float a = radians(spinAmt) * f;
      vec2 q = uv - 0.5; q = mat2(cos(a), -sin(a), sin(a), cos(a)) * q * k;
      zb += compositeAt(q + 0.5);
    }
    col = mix(col, zb / 8.0, clamp(max(zoomAmt * 0.6, abs(spinAmt) / 30.0), 0.0, 1.0));
  }
  if (uRgbSplitDir != 0.0) {
    float ang = radians(uRgbSplitDir * 45.0);
    vec2 sd = vec2(cos(ang), sin(ang)) * (0.0015 + uGlitchAmount * 0.0045) * edgeMask;
    float splitWeight = 0.55 * edgeMask;
    col.r = mix(col.r, compositeAt(clamp(uv + sd, 0.0, 1.0)).r, splitWeight);
    col.b = mix(col.b, compositeAt(clamp(uv - sd, 0.0, 1.0)).b, splitWeight);
  }
  // These filters belong AFTER the FG composite: they now sample compositeAt()
  // (bg + fg) rather than uScene, so LUT/sharpen/clarity/flare enhance the
  // whole scene including the cut-out character. Light Wrap and Rim above
  // remain confined to the alpha edge band and never leak into these samples.
  // Lightweight 5-tap AMD FidelityFX-style CAS: sharpen only high-contrast detail,
  // gated by the local luminance range so flat/noisy regions are not amplified.
  if (uSharpenStrength > 0.0) {
    vec2 px = 1.0 / uResolution;
    vec3 cn = compositeAt(uv + vec2(0.0, px.y)), cs = compositeAt(uv - vec2(0.0, px.y));
    vec3 ce = compositeAt(uv + vec2(px.x, 0.0)), cw = compositeAt(uv - vec2(px.x, 0.0));
    float ln = dot(cn, vec3(0.2126, 0.7152, 0.0722)), ls = dot(cs, vec3(0.2126, 0.7152, 0.0722));
    float le = dot(ce, vec3(0.2126, 0.7152, 0.0722)), lw = dot(cw, vec3(0.2126, 0.7152, 0.0722));
    float localRange = max(max(ln, ls), max(le, lw)) - min(min(ln, ls), min(le, lw));
    float adapt = smoothstep(0.012, 0.14, localRange);
    col += (col - (cn + cs + ce + cw) * 0.25) * uSharpenStrength * (0.25 + 0.75 * adapt) * 1.6;
  }
  if (uClarity > 0.0) {
    vec3 sw = compositeAt(uv + vec2(0.012, 0.0)) + compositeAt(uv - vec2(0.012, 0.0)) + compositeAt(uv + vec2(0.0, 0.012)) + compositeAt(uv - vec2(0.0, 0.012));
    col += (col - sw * 0.25) * uClarity * 1.1;
  }
  // Lightroom-style Texture: finer, luminance-only local contrast (Clarity uses a wider radius).
  if (uTextureStrength != 0.0) {
    vec3 tw = compositeAt(uv + vec2(0.003, 0.0)) + compositeAt(uv - vec2(0.003, 0.0)) + compositeAt(uv + vec2(0.0, 0.003)) + compositeAt(uv - vec2(0.0, 0.003));
    float tl = dot(col, vec3(0.2126, 0.7152, 0.0722));
    float ta = dot(tw * 0.25, vec3(0.2126, 0.7152, 0.0722));
    col += vec3(tl - ta) * uTextureStrength * 1.2;
  }
  if (uHalation > 0.0) {
    vec3 hsum = vec3(0.0);
    for (int i = 0; i < 8; i++) { float ha = float(i) * 0.785398; vec3 hs = compositeAt(uv + vec2(cos(ha), sin(ha)) * 0.009); hsum += vec3(max(dot(hs, vec3(0.2126, 0.7152, 0.0722)) - 0.92, 0.0)); }
    col += hsum / 8.0 * vec3(1.0, 0.28, 0.10) * uHalation * 0.72;
  }
  if (uAnamorphicStreak > 0.0) {
    vec3 ssum = vec3(0.0);
    for (int i = 0; i < 12; i++) { float dx = (float(i) - 5.5) * 0.014; vec3 ss = compositeAt(clamp(uv + vec2(dx, 0.0), 0.0, 1.0)); ssum += vec3(max(dot(ss, vec3(0.2126, 0.7152, 0.0722)) - 0.92, 0.0)); }
    col += ssum / 12.0 * vec3(0.45, 0.72, 1.0) * uAnamorphicStreak * 1.04;
  }
  // Real 16-tap dithered deband: average only neighbours inside the same low-contrast plateau,
  // then add a triangular sub-LSB dither after gamma so yuv420p cannot re-quantise the gradient.
  if (uDebandStrength > 0.001) {
    float th = 0.015 * uDebandStrength;
    vec3 c0 = col; vec3 acc = c0; float cnt = 1.0;
    for (int i = 0; i < 16; i++) {
      float fi = float(i);
      float ang = fi * 2.39996323 + hash(gl_FragCoord.xy + fi) * 1.3;
      float rad = 0.8 + 0.9 * hash(gl_FragCoord.yx + fi * 1.7);
      vec3 nc = compositeAt(clamp(uv + vec2(cos(ang), sin(ang)) * rad / uResolution.y, 0.0, 1.0));
      float dl = abs(dot(nc - c0, vec3(0.2126, 0.7152, 0.0722)));
      float dm = max(abs(nc.r - c0.r), max(abs(nc.g - c0.g), abs(nc.b - c0.b)));
      if (dl < th && dm < th) { acc += nc; cnt += 1.0; }
    }
    col = mix(col, acc / cnt, clamp(uDebandStrength, 0.0, 1.0) * 0.75);
  }
  // Stage 17.2: soft highlight roll-off instead of a hard clamp. Reinhard compression plus a
  // soft knee keeps faces/detail in highlight-heavy scenes; the S-curve stays inside [0,1].
  col = max(col, 0.0);
  col = col / (1.0 + col * 0.35);
  col = min(col, vec3(0.8)) + 0.2 * (1.0 - exp(-max(col - 0.8, 0.0) * 2.4));
  if (abs(uExposureEv) > 0.0001) col *= exp2(uExposureEv);
  col = mix(col, col * col * (3.0 - 2.0 * col), uContrast);
  float luma = dot(col, vec3(0.2126, 0.7152, 0.0722));
  col = mix(vec3(luma), col, uSaturation);
  col = col * (1.0 - uBlackLift) + uBlackLift;
  // Stage 39: Colorista-class grading controls on the composed, tone-mapped colour.
  // White balance -> lift/gamma/gain -> tonal -> vibrance/hue -> split tone.
  // The whole chain is gated so ungraded presets stay bit-identical to the old shader.
  if (uGradeActive > 0.5) {
    float gradeLum = dot(col, vec3(0.2126, 0.7152, 0.0722));
    col *= vec3(1.0 + 0.18 * uTemperature, 1.0, 1.0 - 0.18 * uTemperature);
    col *= vec3(1.0 + 0.06 * uTint, 1.0 - 0.12 * uTint, 1.0 + 0.06 * uTint);
    col = pow(max(col, vec3(0.00001)), vec3(1.0) / max(uGamma, vec3(0.1)));
    col *= uGain;
    col += uLift * (1.0 - smoothstep(0.0, 0.55, gradeLum)) * 0.5;
    col *= 1.0 + uHighlights * smoothstep(0.55, 1.0, gradeLum) * 0.35;
    col *= 1.0 + uShadows * (1.0 - smoothstep(0.0, 0.45, gradeLum)) * 0.35;
    float zoneLum = pow(max(dot(col, vec3(0.2126, 0.7152, 0.0722)), 0.0), 1.0 / 2.2);
    col *= 1.0 + uWhites * smoothstep(0.62, 1.0, zoneLum) * 0.28;
    col += vec3(uBlacks * (1.0 - smoothstep(0.0, 0.40, zoneLum)) * 0.012);
    col = max(col, 0.0);
    float gradeSat = max(max(col.r, col.g), col.b) - min(min(col.r, col.g), col.b);
    col = mix(vec3(gradeLum), col, 1.0 + uVibrance * (1.0 - smoothstep(0.0, 0.6, gradeSat)) * 0.7);
    if (abs(uHueShift) > 0.001) { vec3 hsvShift = rgb2hsv(clamp(col, 0.0, 4.0)); hsvShift.x = fract(hsvShift.x + uHueShift / 360.0); col = hsv2rgb(hsvShift); }
    gradeLum = dot(col, vec3(0.2126, 0.7152, 0.0722));
    col += uSplitShadow * (1.0 - smoothstep(0.0, 0.5, gradeLum)) * 0.25 + uSplitHighlight * smoothstep(0.45, 1.0, gradeLum) * 0.25;
  }
  // Stage 40: Lightroom/Adobe-style Develop stack in display-referred space.
  // Dehaze -> parametric/point Tone Curve -> 8-band HSL Color Mixer -> 3-way Color Grading.
  // Gated separately so legacy presets never pay for the gamma round-trip or the LUT.
  if (uDisplayGradeActive > 0.5) {
    vec3 disp = pow(max(col, 0.0), vec3(1.0 / 2.2));
    if (uDehaze > 0.0001) {
      float k = clamp(uDehaze, 0.0, 1.0);
      disp = clamp((disp - vec3(0.09 * k)) / (1.0 - 0.12 * k), 0.0, 1.0);
      float dl = dot(disp, vec3(0.2126, 0.7152, 0.0722));
      disp = mix(vec3(dl), disp, 1.0 + 0.18 * k);
    } else if (uDehaze < -0.0001) {
      float k = clamp(-uDehaze, 0.0, 1.0);
      disp = mix(disp, disp * 0.80 + vec3(0.16, 0.18, 0.20), 0.5 * k);
    }
    disp = clamp(disp, 0.0, 1.0);
    if (uCurveRegionActive > 0.5) {
      float l = dot(disp, vec3(0.2126, 0.7152, 0.0722));
      float delta = uCurveRegions.x * toneRegionWeight(l, 0.12, 0.18)
        + uCurveRegions.y * toneRegionWeight(l, 0.36, 0.16)
        + uCurveRegions.z * toneRegionWeight(l, 0.68, 0.16)
        + uCurveRegions.w * toneRegionWeight(l, 0.90, 0.14);
      disp = clamp(disp + vec3(delta * 0.25), 0.0, 1.0);
    }
    if (uToneCurveActive > 0.5) {
      disp = vec3(toneCurveAt(0, disp.r), toneCurveAt(0, disp.g), toneCurveAt(0, disp.b));
      disp = vec3(toneCurveAt(1, disp.r), toneCurveAt(2, disp.g), toneCurveAt(3, disp.b));
    }
    if (uHslActive > 0.5) {
      vec3 hsl = rgb2hsv(clamp(disp, 0.0, 1.0));
      float hueDeg = hsl.x * 360.0;
      float w0 = hslBandWeight(hueDeg, 0.0, 45.0), w1 = hslBandWeight(hueDeg, 30.0, 45.0);
      float w2 = hslBandWeight(hueDeg, 60.0, 45.0), w3 = hslBandWeight(hueDeg, 120.0, 45.0);
      float w4 = hslBandWeight(hueDeg, 180.0, 45.0), w5 = hslBandWeight(hueDeg, 240.0, 45.0);
      float w6 = hslBandWeight(hueDeg, 270.0, 45.0), w7 = hslBandWeight(hueDeg, 300.0, 45.0);
      float sumW = w0 + w1 + w2 + w3 + w4 + w5 + w6 + w7;
      if (sumW > 0.0001) {
        float hueShift = (w0 * uHslHue[0] + w1 * uHslHue[1] + w2 * uHslHue[2] + w3 * uHslHue[3]
          + w4 * uHslHue[4] + w5 * uHslHue[5] + w6 * uHslHue[6] + w7 * uHslHue[7]) / sumW;
        float satShift = (w0 * uHslSat[0] + w1 * uHslSat[1] + w2 * uHslSat[2] + w3 * uHslSat[3]
          + w4 * uHslSat[4] + w5 * uHslSat[5] + w6 * uHslSat[6] + w7 * uHslSat[7]) / sumW;
        float lumShift = (w0 * uHslLum[0] + w1 * uHslLum[1] + w2 * uHslLum[2] + w3 * uHslLum[3]
          + w4 * uHslLum[4] + w5 * uHslLum[5] + w6 * uHslLum[6] + w7 * uHslLum[7]) / sumW;
        float colorfulness = smoothstep(0.02, 0.18, hsl.y);
        hsl.x = fract(hsl.x + colorfulness * hueShift * 30.0 / 360.0);
        hsl.y = clamp(hsl.y * (1.0 + colorfulness * satShift), 0.0, 2.0);
        hsl.z = clamp(hsl.z * (1.0 + colorfulness * lumShift * 0.55), 0.0, 4.0);
        disp = hsv2rgb(hsl);
      }
    }
    if (uColorGradeActive > 0.5) {
      float l = dot(disp, vec3(0.2126, 0.7152, 0.0722));
      float pivot = 0.5 - 0.20 * clamp(uColorGradeBalance, -1.0, 1.0);
      float overlap = mix(0.16, 0.40, clamp(uColorGradeBlending, 0.0, 1.0));
      float sw = 1.0 - smoothstep(pivot - overlap, pivot + 0.35 * overlap, l);
      float hw = smoothstep(pivot - 0.35 * overlap, pivot + overlap, l);
      float mw = 1.0 - smoothstep(0.0, overlap * 1.15, abs(l - pivot));
      addColorWheel(disp, uColorGradeShadow, sw);
      addColorWheel(disp, uColorGradeMidtone, mw);
      addColorWheel(disp, uColorGradeHighlight, hw);
    }
    col = pow(clamp(disp, 0.0, 1.0), vec3(2.2));
  }
  // Applied to the already-composited bg+fg color (not to uScene).
  if (uColorLutPreset > 0.5) {
    float lum = dot(col, vec3(0.2126, 0.7152, 0.0722));
    if (uColorLutPreset < 1.5) { col *= vec3(1.07, 0.99, 0.94); col += vec3(-0.025, 0.02, 0.035) * (1.0 - smoothstep(0.0, 0.55, lum)); }
    else if (uColorLutPreset < 2.5) { col = mix(vec3(lum), col, 0.62); col = col * 1.08 + 0.02; }
    else if (uColorLutPreset < 3.5) { col *= vec3(1.10, 1.02, 0.86); col += vec3(0.03, 0.015, 0.0) * (1.0 - smoothstep(0.0, 0.6, lum)); }
    else if (uColorLutPreset < 4.5) { col *= vec3(0.88, 0.98, 1.10); }
    else if (uColorLutPreset < 5.5) { col = mix(vec3(lum), col, 1.22); }
    else if (uColorLutPreset < 6.5) { // filmWarm print: warm highlights, teal shadows, rich mids
      col = mix(vec3(lum), col, 1.06);
      col *= vec3(1.06, 1.0, 0.92);
      col += vec3(-0.004, 0.003, 0.008) * (1.0 - smoothstep(0.0, 0.24, lum));
      col += vec3(0.014, 0.006, -0.005) * smoothstep(0.3, 0.85, lum);
    }
    else if (uColorLutPreset < 7.5) { // filmCool print: cyan-green cast, cool highlights
      col *= vec3(0.92, 1.0, 1.06);
      col += vec3(-0.004, 0.006, 0.010) * (1.0 - smoothstep(0.0, 0.4, lum));
      col += vec3(-0.004, 0.007, 0.008) * smoothstep(0.5, 1.0, lum);
    }
    else { // filmVivid: saturated print with warm mids
      col = mix(vec3(lum), col, 1.20);
      col *= vec3(1.035, 1.0, 0.97);
    }
  }
  float vigMask = smoothstep(0.35, 0.85, length(uv - 0.5));
  col *= 1.0 - uVignette * vigMask;
  col *= mix(vec3(1.0), vec3(1.0, 0.8, 0.6), vigMask * clamp(uVignetteWarmth, 0.0, 1.0));
  float scan = 0.5 + 0.5 * sin((uv.y * uScanlineCount + uTime * 2.0) * 6.28318);
  col *= 1.0 - uScanlineStrength * scan;
  col += (hash(uv * uResolution + uTime * 311.0) - 0.5) * uGrain;
  if (uLetterboxRatio > 0.0) {
    float vis = (uResolution.x / uResolution.y) / uLetterboxRatio;
    float bar = clamp((1.0 - vis) * 0.5, 0.0, 0.45);
    if (uv.y < bar || uv.y > 1.0 - bar) col = vec3(0.0);
  }
  col *= uExposure;
  vec3 finalCol = pow(max(col, 0.0), vec3(1.0 / 2.2));
  if (uDebandStrength > 0.001) {
    float ign = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
    float ign2 = fract(52.9829189 * fract(dot(gl_FragCoord.yx + 17.0, vec2(0.06711056, 0.00583715))));
    finalCol += vec3(ign + ign2 - 1.0) * (0.5 / 255.0) * uDebandStrength;
  }
  // Selective material colour grade (hair, cloth, metal): hue/saturation/value key + optional mask,
  // with a moving emerald-like hue/brightness flow along the material. Display-space so hue values are intuitive.
  if (uMaterialAmount > 0.001) {
    vec3 origMat = finalCol; vec3 hsvMat = rgb2hsv(origMat);
    float hd = abs(hsvMat.x - uMaterialHueCenter); hd = min(hd, 1.0 - hd);
    float hm = 1.0 - smoothstep(uMaterialHueWidth, uMaterialHueWidth + 0.06, hd);
    hm *= smoothstep(uMaterialSatMin - 0.04, uMaterialSatMin + 0.04, hsvMat.y);
    hm *= smoothstep(uMaterialValMin - 0.05, uMaterialValMin + 0.05, hsvMat.z);
    hm *= 1.0 - smoothstep(uMaterialValMax, uMaterialValMax + 0.10, hsvMat.z);
    if (uHasFg > 0.5) { float ma = uMaskOnly > 0.5 ? texture(uScene, uv).a : texture(uFg, fgUv(uv)).a; hm *= smoothstep(0.05, 0.55, ma); }
    if (uHasMaterialMask > 0.5) { float mm = texture(uMaterialMask, uv).r; if (uMaterialMaskInvert > 0.5) mm = 1.0 - mm; hm *= smoothstep(0.08, 0.85, mm); }
    if (uMaterialLiquid > 0.5) {
      // Liquid root→tip hair: luminous silver roots, emerald gradient at the ends, crown→tip sheen.
      float lum = clamp(dot(origMat, vec3(0.2126, 0.7152, 0.0722)), 0.0, 1.0);
      float lumLifted = clamp(lum + uMaterialValueLift, 0.0, 1.0);
      float down = 1.0 - uv.y;
      float tipMix = smoothstep(uMaterialRootStart, uMaterialRootEnd, down);
      float rootLum = clamp(lumLifted * 1.55 + 0.12, 0.0, 1.0);
      vec3 rootCol = vec3(rootLum * 0.93, rootLum * 0.98, rootLum * 1.02);
      float phase = fract(down * uMaterialFlowFreq + uv.x * uMaterialFlowSkew - uTime * uMaterialFlowSpeed);
      float band = smoothstep(0.0, 0.10, phase) * (1.0 - smoothstep(0.22, 0.62, phase));
      float sheen = pow(band, 1.5) * tipMix;
      float streamBand = smoothstep(0.0, 0.16, phase) * (1.0 - smoothstep(0.28, 0.84, phase));
      float streamGlow = pow(streamBand, 1.5) * tipMix * uMaterialStream;
      vec3 streamCol = hsv2rgb(vec3(fract(uMaterialTargetHue - 0.05), clamp(uMaterialTargetSat + 0.10, 0.0, 1.0), 1.0));
      vec3 deepE = vec3(0.006, 0.040, 0.028);
      vec3 midE = hsv2rgb(vec3(fract(uMaterialTargetHue), clamp(uMaterialTargetSat + 0.08, 0.0, 1.0), 0.52 + 0.10 * band));
      vec3 hiE = vec3(0.62, 1.0, 0.78);
      float lit = smoothstep(0.06, 0.68, lumLifted);
      vec3 tipCol = mix(deepE, midE, lit);
      float highlightMix = clamp(smoothstep(0.68, 0.97, lum) * 0.42 + sheen * (0.18 + 0.25 * lumLifted), 0.0, 1.0);
      tipCol = mix(tipCol, hiE, highlightMix);
      tipCol *= mix(0.88, 1.15, clamp(uMaterialValueMul, 0.0, 1.2));
      float grayE = dot(tipCol, vec3(0.2126, 0.7152, 0.0722));
      tipCol = mix(vec3(grayE), tipCol, clamp(uMaterialTargetSat + 0.22, 0.0, 1.0));
      tipCol += hiE * sheen * uMaterialGlow * (0.12 + 0.30 * lum);
      vec3 streamTone = streamCol * (0.45 + 0.75 * lumLifted);
      tipCol = mix(tipCol, streamTone, clamp(streamGlow * 0.85, 0.0, 1.0));
      vec3 recol = mix(rootCol, tipCol, tipMix);
      finalCol = mix(origMat, recol, clamp(hm * uMaterialAmount, 0.0, 1.0));
      finalCol += streamCol * streamGlow * hm * uMaterialAmount * 0.06;
      if (uHasMaterialMask > 0.5) {
        // Soft emerald halo around the coloured tips (outside the mask), like backlit dye.
        float halo = 0.0;
        for (int gi = 0; gi < 8; gi++) { float ga = float(gi) * 0.785398; halo += texture(uMaterialMask, clamp(uv + vec2(cos(ga), sin(ga)) * (0.006 + 0.006 * tipMix), 0.0, 1.0)).r; }
        halo /= 8.0;
        float tipGlow = smoothstep(uMaterialRootStart, uMaterialRootEnd, down) * pow(clamp(halo, 0.0, 1.0), 2.0) * (1.0 - clamp(hm, 0.0, 1.0));
        finalCol += hiE * tipGlow * uMaterialGlow * 0.55;
      }
    } else {
      float fw = uTime * uMaterialFlowSpeed;
      float wave = sin((uv.y * uMaterialFlowFreq + uv.x * uMaterialFlowSkew - fw) * 6.2831853);
      float wave2 = sin((uv.y * uMaterialFlowFreq * 1.7 - uv.x * uMaterialFlowSkew * 0.7 - fw * 0.7) * 6.2831853 + 1.3);
      float flow = 0.5 + 0.5 * mix(wave, wave2, 0.35);
      float targetHue = fract(uMaterialTargetHue + (wave - 0.5) * uMaterialFlowHue);
      float targetSat = clamp(uMaterialTargetSat + (flow - 0.5) * 0.12, 0.0, 1.0);
      float targetVal = clamp(hsvMat.z * uMaterialValueMul + uMaterialValueLift + uMaterialGlow * flow * (0.35 + 0.65 * hsvMat.z), 0.0, 1.0);
      vec3 recol = hsv2rgb(vec3(targetHue, targetSat, targetVal));
      float matMix = clamp(hm * uMaterialAmount * (0.78 + 0.22 * flow), 0.0, 1.0);
      finalCol = mix(origMat, recol, matMix);
    }
  }
  // Stage 35: temporal echo / trail from the previous composed frame (screen blend,
  // optional uv shift for a directional smear) and a short negative impact flash.
  if (uTrailAmount > 0.0005) {
    vec3 trailPrev = texture(uTrail, clamp(uv + uTrailShift, 0.0, 1.0)).rgb * clamp(uTrailGain, 0.0, 1.0);
    finalCol = mix(finalCol, screenBlend(finalCol, trailPrev), clamp(uTrailAmount, 0.0, 1.0));
  }
  // Stage 17.2: crisp HUD on top of everything (no zoom blur, RGB split, deband, glow ring).
  if (uHasHud > 0.5) {
    vec4 h = texture(uHud, hudUv(uv));
    finalCol = mix(finalCol, clamp(h.rgb, 0.0, 1.0), clamp(h.a, 0.0, 1.0));
  }
  outColor = vec4(clamp(finalCol, 0.0, 1.0), 1.0);
}`;

/** Tiny passthrough used to blit the trail target to the canvas. */
const BLIT_FRAG = `#version 300 es
precision highp float;
uniform sampler2D uTex;
uniform float uInvert, uMonoImpact, uMonoThreshold;
in vec2 vUv; out vec4 outColor;
void main() {
  vec3 c = texture(uTex, vUv).rgb;
  float l = dot(c, vec3(0.2126, 0.7152, 0.0722));
  float m = smoothstep(uMonoThreshold - 0.06, uMonoThreshold + 0.06, l);
  c = mix(c, vec3(m), clamp(uMonoImpact, 0.0, 1.0));
  outColor = vec4(mix(c, vec3(1.0) - clamp(c, 0.0, 1.0), clamp(uInvert, 0.0, 1.0)), 1.0);
}`;

function compile(gl, type, source) {
  const shader = gl.createShader(type);
  gl.shaderSource(shader, source); gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw new Error('shader: ' + gl.getShaderInfoLog(shader));
  return shader;
}
function program(gl, fragment) {
  const p = gl.createProgram();
  gl.attachShader(p, compile(gl, gl.VERTEX_SHADER, VERT));
  gl.attachShader(p, compile(gl, gl.FRAGMENT_SHADER, fragment));
  gl.linkProgram(p);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error('link: ' + gl.getProgramInfoLog(p));
  return p;
}

/** Hard pixel budget for any camera-derived smearing at an output pixel. */
export const MAX_MOTION_BLUR_PX = 4;

/** Scale a frame-to-frame camera delta down so its worst-case sample
 *  displacement cannot exceed the px budget. The camera itself still snaps;
 *  only the blur kernel is capped. */
export function clampMotionBlurDelta(delta = {}, width = 1920, height = 1080, maxPx = MAX_MOTION_BLUR_PX) {
  const zoom = Number(delta.zoom ?? 0), rotate = Number(delta.rotate ?? 0), shakeX = Number(delta.shakeX ?? 0), shakeY = Number(delta.shakeY ?? 0);
  const radius = 0.5 * Math.hypot(width, height);
  const rawShiftPx = (Math.abs(zoom) + Math.abs(rotate) * Math.PI / 180) * radius + Math.hypot(shakeX * width, shakeY * height);
  const scale = rawShiftPx > maxPx && rawShiftPx > 0 ? maxPx / rawShiftPx : 1;
  return { ...delta, zoom: zoom * scale, rotate: rotate * scale, shakeX: shakeX * scale, shakeY: shakeY * scale,
    maxPx, rawShiftPx, appliedShiftPx: rawShiftPx * scale, scale };
}

/** Reduce zoomBlurStrength until the ratio-difference at the farthest corner
 *  is <= maxPx. At 1920x1080 this turns legacy 0.8–0.9 values into <0.023. */
export function clampZoomBlurStrength(value, width = 1920, height = 1080, maxPx = MAX_MOTION_BLUR_PX) {
  const strength = Math.max(0, Number(value) || 0), radius = 0.5 * Math.hypot(width, height);
  const rawRadiusPx = strength * 0.14 * radius, limit = radius > 0 ? maxPx / (0.14 * radius) : 0;
  const applied = Math.min(strength, limit);
  return { requested: strength, applied, maxPx, rawRadiusPx, appliedRadiusPx: applied * 0.14 * radius };
}

export class ProCompositor {
  constructor(canvas) {
    this.canvas = canvas;
    const gl = canvas.getContext('webgl2', { alpha: false, antialias: false, preserveDrawingBuffer: true });
    if (!gl) throw new Error('WebGL2 is not available');
    this.gl = gl;
    this.programs = { scene: program(gl, SCENE_FRAG), down: program(gl, DOWN_FRAG), up: program(gl, UP_FRAG), final: program(gl, FINAL_FRAG), blit: program(gl, BLIT_FRAG) };
    const buffer = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    this.attributes = {};
    for (const name of Object.keys(this.programs)) this.attributes[name] = gl.getAttribLocation(this.programs[name], 'aPos');
    this.uniforms = {};
    for (const [name, prog] of Object.entries(this.programs)) {
      const map = {}; const count = gl.getProgramParameter(prog, gl.ACTIVE_UNIFORMS);
      for (let i = 0; i < count; i++) { const info = gl.getActiveUniform(prog, i); if (info) map[info.name.replace(/\[0\]$/, '')] = gl.getUniformLocation(prog, info.name); }
      this.uniforms[name] = map;
    }
    this.floatTargets = Boolean(gl.getExtension('EXT_color_buffer_float'));
    gl.getExtension('OES_texture_float_linear');
    const w = canvas.width, h = canvas.height;
    if (gl.drawingBufferWidth !== w || gl.drawingBufferHeight !== h) throw new Error('ProCompositor requires a native 1:1 canvas/drawing buffer');
    this.scene = this.target(w, h);
    this.down = []; this.up = [];
    let dw = w, dh = h;
    for (let i = 0; i < 4; i++) { dw = Math.max(1, Math.floor(dw / 2)); dh = Math.max(1, Math.floor(dh / 2)); this.down.push(this.target(dw, dh)); }
    for (let i = 0; i < 3; i++) this.up.push(this.target(this.down[i].w, this.down[i].h));
    // Ping-pong targets for the optional temporal echo/trail (previous composed frame).
    this.trailA = this.target(w, h); this.trailB = this.target(w, h);
    this.trailRead = this.trailA; this.trailWrite = this.trailB; this.lastTrailTime = null;
    // Wrap pyramid: scene RGB + foreground alpha (stored in the scene target's alpha) at half, quarter and eighth.
    this.wrap = [];
    let fw = w, fh = h;
    for (let i = 0; i < 3; i++) { fw = Math.max(1, Math.floor(fw / 2)); fh = Math.max(1, Math.floor(fh / 2)); this.wrap.push(this.target(fw, fh)); }
    this.quad = buffer;
    this.prevCamera = null;
  }

  target(w, h) {
    const gl = this.gl;
    const texture = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, texture);
    const internal = this.floatTargets ? gl.RGBA16F : gl.RGBA8, type = this.floatTargets ? gl.HALF_FLOAT : gl.UNSIGNED_BYTE;
    gl.texImage2D(gl.TEXTURE_2D, 0, internal, w, h, 0, gl.RGBA, type, null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    const fbo = gl.createFramebuffer(); gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
    if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) throw new Error('incomplete framebuffer ' + w + 'x' + h);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    return { texture, fbo, w, h };
  }

  upload(slot) {
    const gl = this.gl;
    this.tex = this.tex || {};
    if (!this.tex[slot]) { this.tex[slot] = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, this.tex[slot]);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE); }
    return this.tex[slot];
  }
  setTexture(slot, image) {
    const gl = this.gl; const texture = this.upload(slot);
    gl.activeTexture(gl.TEXTURE0 + slot); gl.bindTexture(gl.TEXTURE_2D, texture);
    // WebGL texture row 0 is the bottom row: flip image uploads so uv.y=0 == image bottom (upright DOM orientation).
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true); gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, image);
    return texture;
  }
  setForeground(image) {
    const texture = this.upload(2); const gl = this.gl;
    gl.activeTexture(gl.TEXTURE2); gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true); gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, image);
    this.hasForeground = true; return texture;
  }
  /** Custom background replacement for the foreground cut-out (alias of setTexture(0, image)). */
  setBackground(image) { return this.setTexture(0, image); }
  /** Optional 8-bit depth map (Depth Anything V2): white=far, black=near. */
  setDepth(image) {
    const texture = this.upload(4); const gl = this.gl;
    gl.activeTexture(gl.TEXTURE4); gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true); gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, image);
    this.hasDepth = true; return texture;
  }
  /** RGBA HUD overlay drawn above the final composite, with scene camera parallax and a soft glow. */
  setHudOverlay(image) {
    const texture = this.upload(5); const gl = this.gl;
    gl.activeTexture(gl.TEXTURE5); gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true); gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, image);
    this.hasHud = true; return texture;
  }
  /** Optional grayscale/RGB mask (white = recolour) selecting a material (e.g. hair). */
  setMaterialMask(image) {
    const texture = this.upload(6); const gl = this.gl;
    gl.activeTexture(gl.TEXTURE6); gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true); gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, image);
    this.hasMaterialMask = true; return texture;
  }
  /** Mid-ground RGBA layer: particles / light rays / transitions between background and foreground. */
  setMidGround(image) {
    const texture = this.upload(3); const gl = this.gl;
    gl.activeTexture(gl.TEXTURE3); gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true); gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, image);
    this.hasMid = true; return texture;
  }

  draw(programName) {
    const gl = this.gl, p = this.programs[programName];
    gl.useProgram(p); gl.bindBuffer(gl.ARRAY_BUFFER, this.quad);
    const loc = this.attributes[programName]; gl.enableVertexAttribArray(loc); gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }
  bind(unit, texture, name) {
    const gl = this.gl; gl.activeTexture(gl.TEXTURE0 + unit); gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.uniform1i(name, unit);
  }

  render(options = {}) {
    const gl = this.gl, canvas = this.canvas, w = canvas.width, h = canvas.height, U = this.uniforms;
    if (w !== this.scene.w || h !== this.scene.h || gl.drawingBufferWidth !== w || gl.drawingBufferHeight !== h) {
      throw new Error('ProCompositor: canvas must stay at native 1:1 resolution (expected ' + this.scene.w + 'x' + this.scene.h + ')');
    }
    const { time = 0, mix = 0, maskOnly = false, zoom = 1, rotate = 0, shakeX = 0, shakeY = 0, chroma = 0, distort = 0,
      bloomThreshold = 0.66, bloomKnee = 0.18, bloomRadius = 1, bloomIntensity = 0.35,
      contrast = 0.3, saturation = 1.05, vignette = 0.25, grain = 0.008,
      temperature = 0, tint = 0, highlights = 0, shadows = 0, vibrance = 0, hue = 0,
      lift = [0, 0, 0], gamma = [1, 1, 1], gain = [1, 1, 1], splitShadow = [0, 0, 0], splitHighlight = [0, 0, 0],
      exposureEv = 0, whites = 0, blacks = 0, dehaze = 0, texture = 0,
      toneCurve = null, toneCurveR = null, toneCurveG = null, toneCurveB = null, toneCurveRegions = [0, 0, 0, 0],
      hslHue = null, hslSaturation = null, hslLuminance = null,
      colorGradeShadow = [0, 0, 0], colorGradeMidtone = [0, 0, 0], colorGradeHighlight = [0, 0, 0],
      colorGradeBlending = 0.5, colorGradeBalance = 0,
      wrapSize = 0.02, wrapIntensity = 0.5, wrapTint = [1, 1, 1], wrapMode = 'screen', motionBlur = true, motionBlurSamples = 14,
      dofFocusDistance = 0, dofBlurRadius = 0, dofAperture = 0, dofBgDepth = 1, exposure = 1, maskedBloom = true,
      scanlineStrength = 0, scanlineCount = 240, chromaBleed = 0, retroJitter = 0, vignetteWarmth = 0, blackLift = 0,
      bgParallaxScale = 1, fgScale = 1, fgOffset = [0, 0], rimIntensity = 0, rimTint = [1, 0.92, 0.75],
      sharpenStrength = 0, clarity = 0, halation = 0, anamorphicStreak = 0, glitchAmount = 0, rgbSplitDir = 0, radialBlur = 0,
      zoomBlurStrength = 0, spinBlurAngle = 0, letterboxRatio = 0,
      debandStrength = 0, depthStrength = 0, parallaxOffset = [0, 0], hudParallaxScale = 1.035, hudParallaxOffset = [0, 0],
      materialAmount = 0, materialHueCenter = 0.08, materialHueWidth = 0.05, materialSatMin = 0.10, materialValMin = 0.12, materialValMax = 0.95,
      materialTargetHue = 0.42, materialTargetSat = 0.7, materialValueMul = 1.0, materialValueLift = 0.0, materialFlowHue = 0.04, materialFlowFreq = 2.0, materialFlowSkew = 0.5,
      materialFlowSpeed = 0.22, materialGlow = 0.3, materialStream = 0.0, materialMaskInvert = false, materialLiquid = false, materialRootStart = 0.12, materialRootEnd = 0.42, alphaCrisp = 0,
      invert = 0, monoImpact = 0, monoThreshold = 0.48, trail = 0, trailShift = [0, 0], trailGain = 0.65, frameStep = 0 } = options;
    // Stage 35: temporal echo/trail. The history target holds the previous composed
    // frame; a jump in time (preflight, seeking, re-render of the same frame) starts a
    // fresh history so outputs stay deterministic instead of smearing across seeks.
    const trailAmount = Math.max(0, Math.min(0.95, Number(trail) || 0));
    const trailOn = trailAmount > 0.001;
    const invertAmount = Math.max(0, Math.min(1, Number(invert) || 0));
    const monoAmount = Math.max(0, Math.min(1, Number(monoImpact) || 0));
    const monoThresholdValue = Math.max(0.05, Math.min(0.95, Number.isFinite(Number(monoThreshold)) ? Number(monoThreshold) : 0.48));
    // The negative flash is applied in the final blit, after the history target
    // has stored the normal-colour frame, so an impact frame never leaves a
    // negative-coloured echo behind it.
    const compositeTarget = trailOn || invertAmount > 0.001 || monoAmount > 0.001;
    const trailPrev = this.lastTrailTime;
    const trailReset = trailPrev === null || time <= trailPrev + 1e-5 || (frameStep > 0 && time - trailPrev > frameStep * 1.5);
    const trailApplied = trailOn && !trailReset ? trailAmount : 0;
    const LUT = { none: 0, tealOrange: 1, bleachBypass: 2, goldenHour: 3, coldSteel: 4, vibrantAnime: 5, filmWarm: 6, filmCool: 7, filmVivid: 8 };
    const lutIndex = typeof options.colorLutPreset === 'string' ? (LUT[options.colorLutPreset] ?? 0) : Number(options.colorLutPreset ?? 0);
    // Z-depth to defocus: pro-math.depthOfFieldPx(depth, focus, aperture), clamped to blurRadius px.
    const dofPx = dofBlurRadius > 0 && dofAperture > 0
      ? Math.min(dofBlurRadius, depthOfFieldPx(dofBgDepth, dofFocusDistance, dofAperture)) : 0;
    // wrapSize picks the blend between the 1/4 (narrow) and 1/8 (wide) pyramid levels.
    const wrapMix = Math.min(1, Math.max(0, (wrapSize - 0.008) / 0.04));
    const camera = { zoom, rotate, shakeX, shakeY };
    let delta = options.cameraDelta;
    if (!delta) {
      const prev = this.prevCamera ?? camera;
      delta = motionBlur ? { zoom: zoom - prev.zoom, rotate: rotate - prev.rotate, shakeX: shakeX - prev.shakeX, shakeY: shakeY - prev.shakeY } : { zoom: 0, rotate: 0, shakeX: 0, shakeY: 0 };
    }
    const blurBudget = Math.max(0, Number(options.motionBlurMaxPx ?? MAX_MOTION_BLUR_PX));
    const motionInfo = clampMotionBlurDelta(delta, w, h, blurBudget);
    delta = motionInfo;
    const zoomInfo = clampZoomBlurStrength(zoomBlurStrength, w, h, blurBudget);
    const zoomBlurApplied = zoomInfo.applied;
    const samples = motionBlur ? Math.max(1, Math.min(16, delta.samples ?? motionBlurSamples)) : 1;
    this.prevCamera = camera;

    // 1. scene -> linear HDR target
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.scene.fbo); gl.viewport(0, 0, w, h);
    this.setProgram('scene'); const s = U.scene;
    this.bind(0, this.tex[0], s.uA); this.bind(1, this.tex[1], s.uB);
    if (this.tex[2]) this.bind(2, this.tex[2], s.uFg);
    gl.uniform1f(s.uHasFg, this.hasForeground && this.tex[2] ? 1 : 0);
    gl.uniform2f(s.uResolution, w, h); gl.uniform2f(s.uShake, shakeX, shakeY);
    gl.uniform1f(s.uMix, mix); gl.uniform1f(s.uMaskOnly, maskOnly ? 1 : 0); gl.uniform1f(s.uZoom, zoom * bgParallaxScale); gl.uniform1f(s.uRotate, rotate);
    gl.uniform1f(s.uFgScale, fgScale); gl.uniform2f(s.uFgOffset, fgOffset[0], fgOffset[1]);
    gl.uniform1f(s.uChroma, chroma); gl.uniform1f(s.uDistort, distort);
    gl.uniform1f(s.uMbZoom, (delta.zoom ?? 0) * bgParallaxScale); gl.uniform1f(s.uMbRotate, delta.rotate ?? 0);
    gl.uniform2f(s.uMbShake, delta.shakeX ?? 0, delta.shakeY ?? 0); gl.uniform1f(s.uMbSamples, samples);
    this.draw('scene');

    // 1b. wrap pyramid: downsample scene rgb + foreground alpha at half, quarter, eighth (5-tap, no threshold)
    for (let i = 0; i < 3; i++) {
      const source = i === 0 ? this.scene : this.wrap[i - 1], target = this.wrap[i];
      gl.bindFramebuffer(gl.FRAMEBUFFER, target.fbo); gl.viewport(0, 0, target.w, target.h);
      this.setProgram('down'); const wd = U.down;
      this.bind(0, source.texture, wd.uTex);
      gl.uniform2f(wd.uTexel, 1 / target.w, 1 / target.h); gl.uniform1f(wd.uRadius, 1);
      gl.uniform1f(wd.uThreshold, 0); gl.uniform1f(wd.uKnee, 0); gl.uniform1f(wd.uPrefilter, 0);
      this.draw('down');
    }

    // 2. dual-Kawase downsample chain, threshold+knee on the first (half-res) pass
    for (let i = 0; i < 4; i++) {
      const source = i === 0 ? this.scene : this.down[i - 1], target = this.down[i];
      gl.bindFramebuffer(gl.FRAMEBUFFER, target.fbo); gl.viewport(0, 0, target.w, target.h);
      this.setProgram('down'); const d = U.down;
      this.bind(0, source.texture, d.uTex);
      gl.uniform2f(d.uTexel, 1 / target.w, 1 / target.h); gl.uniform1f(d.uRadius, bloomRadius);
      gl.uniform1f(d.uThreshold, bloomThreshold); gl.uniform1f(d.uKnee, bloomKnee); gl.uniform1f(d.uPrefilter, i === 0 ? 1 : 0);
      this.draw('down');
    }
    // 3. trough: 9-tap tent upsample from the smallest to half res, adding each down level
    let lower = this.down[3];
    for (let i = 2; i >= 0; i--) {
      const target = this.up[i];
      gl.bindFramebuffer(gl.FRAMEBUFFER, target.fbo); gl.viewport(0, 0, target.w, target.h);
      this.setProgram('up'); const u = U.up;
      this.bind(0, lower.texture, u.uLower); this.bind(1, this.down[i].texture, u.uHigher);
      gl.uniform2f(u.uTexel, 1 / target.w, 1 / target.h); gl.uniform1f(u.uRadius, bloomRadius);
      this.draw('up'); lower = target;
    }
    // 4. final composite: to the canvas directly, or into the trail write target
    // when echo or the invert flash needs the blit pass below.
    gl.bindFramebuffer(gl.FRAMEBUFFER, compositeTarget ? this.trailWrite.fbo : null); gl.viewport(0, 0, w, h);
    this.setProgram('final'); const f = U.final;
    this.bind(0, this.scene.texture, f.uScene); this.bind(1, lower.texture, f.uBloom);
    if (this.tex[2]) this.bind(2, this.tex[2], f.uFg);
    if (this.tex[3]) this.bind(5, this.tex[3], f.uMid);
    gl.uniform1f(f.uHasMid, this.hasMid && this.tex[3] ? 1 : 0);
    gl.uniform1f(f.uMaskedBloom, maskedBloom ? 1 : 0);
    gl.uniform1f(f.uFgScale, fgScale); gl.uniform2f(f.uFgOffset, fgOffset[0], fgOffset[1]);
    gl.uniform1f(f.uRimIntensity, rimIntensity); gl.uniform3f(f.uRimTint, rimTint[0], rimTint[1], rimTint[2]);
    this.bind(3, this.wrap[1].texture, f.uWrapNarrow); this.bind(4, this.wrap[2].texture, f.uWrapWide);
    if (this.tex[4]) this.bind(6, this.tex[4], f.uDepth); if (this.tex[5]) this.bind(7, this.tex[5], f.uHud);
    if (this.tex[6]) this.bind(8, this.tex[6], f.uMaterialMask);
    gl.uniform1f(f.uHasMaterialMask, this.hasMaterialMask && this.tex[6] ? 1 : 0);
    gl.uniform1f(f.uMaterialAmount, materialAmount); gl.uniform1f(f.uMaterialHueCenter, materialHueCenter); gl.uniform1f(f.uMaterialHueWidth, materialHueWidth);
    gl.uniform1f(f.uMaterialSatMin, materialSatMin); gl.uniform1f(f.uMaterialValMin, materialValMin); gl.uniform1f(f.uMaterialValMax, materialValMax);
    gl.uniform1f(f.uMaterialTargetHue, materialTargetHue); gl.uniform1f(f.uMaterialTargetSat, materialTargetSat); gl.uniform1f(f.uMaterialValueMul, materialValueMul); gl.uniform1f(f.uMaterialValueLift, materialValueLift);
    gl.uniform1f(f.uMaterialFlowHue, materialFlowHue); gl.uniform1f(f.uMaterialFlowFreq, materialFlowFreq); gl.uniform1f(f.uMaterialFlowSkew, materialFlowSkew);
    gl.uniform1f(f.uMaterialFlowSpeed, materialFlowSpeed); gl.uniform1f(f.uMaterialGlow, materialGlow); gl.uniform1f(f.uMaterialStream, materialStream); gl.uniform1f(f.uMaterialMaskInvert, materialMaskInvert ? 1 : 0); gl.uniform1f(f.uMaterialLiquid, materialLiquid ? 1 : 0); gl.uniform1f(f.uMaterialRootStart, materialRootStart); gl.uniform1f(f.uMaterialRootEnd, materialRootEnd); gl.uniform1f(f.uAlphaCrisp, alphaCrisp);
    gl.uniform1f(f.uHasDepth, this.hasDepth && this.tex[4] ? 1 : 0); gl.uniform1f(f.uDepthStrength, this.hasDepth ? depthStrength : 0);
    gl.uniform2f(f.uParallaxOffset, parallaxOffset[0], parallaxOffset[1]); gl.uniform1f(f.uDofFocusDistance, dofFocusDistance);
    gl.uniform1f(f.uHasHud, this.hasHud && this.tex[5] ? 1 : 0); gl.uniform2f(f.uHudShake, shakeX * 0.35, shakeY * 0.35);
    gl.uniform2f(f.uHudParallaxOffset, hudParallaxOffset[0], hudParallaxOffset[1]);
    gl.uniform1f(f.uDebandStrength, debandStrength);
    gl.uniform2f(f.uResolution, w, h); gl.uniform1f(f.uBloomIntensity, bloomIntensity);
    gl.uniform1f(f.uHasFg, this.hasForeground && this.tex[2] ? 1 : 0);
    gl.uniform1f(f.uMaskOnly, maskOnly ? 1 : 0);
    gl.uniform1f(f.uWrapSize, wrapSize); gl.uniform1f(f.uWrapIntensity, wrapIntensity);
    gl.uniform3f(f.uWrapTint, wrapTint[0], wrapTint[1], wrapTint[2]); gl.uniform1f(f.uWrapMode, wrapMode === 'softlight' ? 1 : 0);
    gl.uniform1f(f.uWrapMix, wrapMix); gl.uniform1f(f.uDofPx, dofPx); gl.uniform1f(f.uExposure, exposure);
    gl.uniform1f(f.uScanlineStrength, scanlineStrength); gl.uniform1f(f.uScanlineCount, scanlineCount);
    gl.uniform1f(f.uChromaBleed, chromaBleed); gl.uniform1f(f.uRetroJitter, retroJitter);
    gl.uniform1f(f.uVignetteWarmth, vignetteWarmth); gl.uniform1f(f.uBlackLift, blackLift);
    gl.uniform1f(f.uSharpenStrength, sharpenStrength); gl.uniform1f(f.uClarity, clarity); gl.uniform1f(f.uHalation, halation);
    gl.uniform1f(f.uAnamorphicStreak, anamorphicStreak); gl.uniform1f(f.uGlitchAmount, glitchAmount); gl.uniform1f(f.uRgbSplitDir, rgbSplitDir);
    gl.uniform1f(f.uZoomBlurStrength, zoomBlurApplied); gl.uniform1f(f.uSpinBlurAngle, spinBlurAngle);
    gl.uniform1f(f.uRadialBlur, Math.max(0, Number(radialBlur) || 0));
    gl.uniform1f(f.uLetterboxRatio, letterboxRatio); gl.uniform1f(f.uColorLutPreset, lutIndex);
    gl.uniform1f(f.uContrast, contrast); gl.uniform1f(f.uSaturation, saturation); gl.uniform1f(f.uVignette, vignette);
    const vec3opt = (v, fallback) => Array.isArray(v) && v.length >= 3 && [0, 1, 2].every(i => Number.isFinite(Number(v[i])))
      ? [Number(v[0]), Number(v[1]), Number(v[2])] : fallback;
    const clampOpt = (v, lo, hi) => Math.max(lo, Math.min(hi, Number.isFinite(Number(v)) ? Number(v) : 0));
    const temperatureV = clampOpt(temperature, -1, 1), tintV = clampOpt(tint, -1, 1);
    const highlightsV = clampOpt(highlights, -1, 1), shadowsV = clampOpt(shadows, -1, 1);
    const vibranceV = clampOpt(vibrance, -1, 1), hueV = clampOpt(hue, -180, 180);
    const liftV = vec3opt(lift, [0, 0, 0]), gammaV = vec3opt(gamma, [1, 1, 1]), gainV = vec3opt(gain, [1, 1, 1]);
    const splitShadowV = vec3opt(splitShadow, [0, 0, 0]), splitHighlightV = vec3opt(splitHighlight, [0, 0, 0]);
    const exposureEvV = clampOpt(exposureEv, -5, 5), whitesV = clampOpt(whites, -1, 1), blacksV = clampOpt(blacks, -1, 1);
    const dehazeV = clampOpt(dehaze, -1, 1), textureV = clampOpt(texture, -1, 1);
    const curves = normalizeToneCurves({ toneCurve, toneCurveR, toneCurveG, toneCurveB });
    const curveRegionsV = normalizeCurveRegions(toneCurveRegions);
    const hslHueV = normalizeHslBand(hslHue), hslSatV = normalizeHslBand(hslSaturation), hslLumV = normalizeHslBand(hslLuminance);
    const hslActive = [...hslHueV, ...hslSatV, ...hslLumV].some(v => Math.abs(v) > 1e-6);
    const cgShadowV = normalizeColorWheel(colorGradeShadow), cgMidV = normalizeColorWheel(colorGradeMidtone), cgHighV = normalizeColorWheel(colorGradeHighlight);
    const cgActive = [cgShadowV, cgMidV, cgHighV].some(isColorWheelActive);
    const curveRegionsActive = curveRegionsV.some(v => Math.abs(v) > 1e-6);
    const displayGradeActive = Boolean(dehazeV || curves.active || curveRegionsActive || hslActive || cgActive);
    const near = (v, target) => Math.abs(v - target) > 1e-6;
    const gradeActive = temperatureV !== 0 || tintV !== 0 || highlightsV !== 0 || shadowsV !== 0 || vibranceV !== 0 || hueV !== 0
      || whitesV !== 0 || blacksV !== 0
      || [...liftV, ...splitShadowV, ...splitHighlightV].some(v => near(v, 0))
      || [...gammaV, ...gainV].some(v => near(v, 1));
    gl.uniform1f(f.uGradeActive, gradeActive ? 1 : 0);
    gl.uniform1f(f.uTemperature, temperatureV); gl.uniform1f(f.uTint, tintV);
    gl.uniform1f(f.uHighlights, highlightsV); gl.uniform1f(f.uShadows, shadowsV);
    gl.uniform1f(f.uVibrance, vibranceV); gl.uniform1f(f.uHueShift, hueV);
    gl.uniform3f(f.uLift, ...liftV); gl.uniform3f(f.uGamma, ...gammaV); gl.uniform3f(f.uGain, ...gainV);
    gl.uniform3f(f.uSplitShadow, ...splitShadowV); gl.uniform3f(f.uSplitHighlight, ...splitHighlightV);
    gl.uniform1f(f.uExposureEv, exposureEvV); gl.uniform1f(f.uWhites, whitesV); gl.uniform1f(f.uBlacks, blacksV);
    gl.uniform1f(f.uDehaze, dehazeV); gl.uniform1f(f.uTextureStrength, textureV);
    gl.uniform1f(f.uDisplayGradeActive, displayGradeActive ? 1 : 0);
    gl.uniform1f(f.uCurveRegionActive, curveRegionsActive ? 1 : 0); gl.uniform1f(f.uToneCurveActive, curves.active ? 1 : 0);
    gl.uniform1f(f.uHslActive, hslActive ? 1 : 0); gl.uniform1f(f.uColorGradeActive, cgActive ? 1 : 0);
    gl.uniform1f(f.uColorGradeBlending, clampOpt(colorGradeBlending, 0, 1)); gl.uniform1f(f.uColorGradeBalance, clampOpt(colorGradeBalance, -1, 1));
    gl.uniform4f(f.uCurveRegions, ...curveRegionsV);
    gl.uniform1fv(f.uHslHue, new Float32Array(hslHueV)); gl.uniform1fv(f.uHslSat, new Float32Array(hslSatV)); gl.uniform1fv(f.uHslLum, new Float32Array(hslLumV));
    gl.uniform3f(f.uColorGradeShadow, ...cgShadowV); gl.uniform3f(f.uColorGradeMidtone, ...cgMidV); gl.uniform3f(f.uColorGradeHighlight, ...cgHighV);
    if (curves.active) {
      if (!this.toneCurveTexture) {
        this.toneCurveTexture = gl.createTexture();
        gl.activeTexture(gl.TEXTURE10); gl.bindTexture(gl.TEXTURE_2D, this.toneCurveTexture);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      }
      if (this.toneCurveSignature !== curves.signature) {
        gl.activeTexture(gl.TEXTURE10); gl.bindTexture(gl.TEXTURE_2D, this.toneCurveTexture);
        gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false); gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 256, 4, 0, gl.RGBA, gl.UNSIGNED_BYTE, buildToneCurveLut(curves));
        this.toneCurveSignature = curves.signature;
      }
      this.bind(10, this.toneCurveTexture, f.uToneCurve);
    }
    gl.uniform1f(f.uGrain, grain); gl.uniform1f(f.uTime, time);
    this.bind(9, this.trailRead.texture, f.uTrail);
    gl.uniform1f(f.uTrailAmount, trailApplied);
    gl.uniform2f(f.uTrailShift, Number(trailShift?.[0]) || 0, Number(trailShift?.[1]) || 0);
    gl.uniform1f(f.uTrailGain, Math.max(0, Math.min(1, Number(trailGain) || 0)));
    this.draw('final');
    if (compositeTarget) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.viewport(0, 0, w, h);
      this.setProgram('blit'); const b = U.blit;
      this.bind(0, this.trailWrite.texture, b.uTex);
      gl.uniform1f(b.uInvert, invertAmount);
      gl.uniform1f(b.uMonoImpact, monoAmount);
      gl.uniform1f(b.uMonoThreshold, monoThresholdValue);
      this.draw('blit');
      if (trailOn) {
        const swap = this.trailRead; this.trailRead = this.trailWrite; this.trailWrite = swap;
        this.lastTrailTime = time;
      } else {
        this.lastTrailTime = null;
      }
    } else {
      this.lastTrailTime = null;
    }
    this.lastBloom = { levels: this.down.map(level => level.w + 'x' + level.h), float: this.floatTargets };
    this.lastFrame = { canvas: { width: w, height: h }, scene: { width: this.scene.w, height: this.scene.h }, final: { width: w, height: h }, maskOnly,
      depth: Boolean(this.hasDepth && this.tex[4]), hud: Boolean(this.hasHud && this.tex[5]), debandStrength: Number(debandStrength),
      trail: { requested: trailAmount, applied: trailApplied, gain: Math.max(0, Math.min(1, Number(trailGain) || 0)), reset: trailOn ? trailReset : null },
      invert: invertAmount, mono: { impact: monoAmount, threshold: monoThresholdValue },
      grading: { exposureEv: exposureEvV, whites: whitesV, blacks: blacksV, dehaze: dehazeV, texture: textureV,
        toneCurve: curves.active, curveRegions: curveRegionsActive, hsl: hslActive, colorGrade: cgActive, displayActive: displayGradeActive },
      zoomBlur: zoomInfo, radialBlur: Math.max(0, Number(radialBlur) || 0), motionBlur: { requestedShiftPx: Number(motionInfo.rawShiftPx.toFixed(4)), appliedShiftPx: Number(motionInfo.appliedShiftPx.toFixed(4)),
        maxPx: blurBudget, samples } };
  }
  setProgram(name) { this.gl.useProgram(this.programs[name]); }
}
