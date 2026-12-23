import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { UPSCALE_MODEL, UPSCALE_SCALE, upscaleCacheSignature, upscaleTargetHeight, defaultUpscalerPaths } from '../../skills/openmotion-recreate/assets/effects/pro/pro-upscale.mjs';

test('Stage 21 upscale signature changes with source, raster, model and scale', () => {
  assert.equal(UPSCALE_MODEL, 'realesr-animevideov3');
  assert.equal(UPSCALE_SCALE, 2, '2x source reconstruction + Lanczos gave the sharper final V23; see the Stage 21 report');
  const base = { video: '/src.mp4:1000:1', fps: 24, width: 1920, scale: 2, model: 'realesr-animevideov3', dedupe: false, dedupThreshold: 0.003 };
  assert.equal(upscaleCacheSignature(base), upscaleCacheSignature({ ...base }));
  assert.notEqual(upscaleCacheSignature(base), upscaleCacheSignature({ ...base, video: '/src.mp4:1000:2' }));
  assert.notEqual(upscaleCacheSignature(base), upscaleCacheSignature({ ...base, width: 1280 }));
  assert.notEqual(upscaleCacheSignature(base), upscaleCacheSignature({ ...base, scale: 4 }));
  assert.notEqual(upscaleCacheSignature(base), upscaleCacheSignature({ ...base, dedupe: true }));
  assert.notEqual(upscaleCacheSignature(base), upscaleCacheSignature({ ...base, model: 'realesrgan-x4plus-anime' }));
});

test('Stage 21 Lanczos target keeps aspect and an even delivery height', () => {
  assert.equal(upscaleTargetHeight(1920, 1080, 1920), 1080);
  assert.equal(upscaleTargetHeight(1280, 720, 1920), 1080);
  assert.equal(upscaleTargetHeight(720, 405, 1920), 1080);
  assert.equal(upscaleTargetHeight(853, 480, 1920), 1080);
});

test('Stage 21 upscale stage lives in the Pro pipeline and uses cache.upscaleSig', () => {
  const src = readFileSync(fileURLToPath(new URL('../../skills/openmotion-recreate/assets/effects/pro/openmotion-pro.mjs', import.meta.url)), 'utf8');
  assert.match(src, /--upscale/);
  assert.match(src, /cache\.upscaleSig = upscaleSig/);
  assert.match(src, /upscaleCacheSignature\(\{ video: fileSig\(video\), fps, width,/);
  assert.match(src, /videoForUpscale/);
  assert.match(src, /const losslessIntermediate = Boolean\(upscaleInfo\) \|\| Boolean\(config\.timeline\)/);
  assert.equal((src.match(/intermediateLossless: losslessIntermediate/g) || []).length, 2);
  assert.ok(defaultUpscalerPaths().exe.endsWith('realesrgan-ncnn-vulkan.exe'));
});
