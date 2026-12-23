#!/usr/bin/env node
/** Stage 21: AI anime super-resolution before the RIFE/preset/compositor path.
 *
 * Extracts the source timeline, dedupes it with the same conservative method as
 * retimeWithRife, runs realesr-animevideov3 on the unique frames, then a
 * Lanczos downscale lands exactly on the requested output width. The result is
 * a lossless 4:4:4 intermediate so RIFE and the final compositor work on the
 * restored line art rather than a second-generation JPEG. */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import { dedupeGrayFrames, DEFAULT_DEDUP_THRESHOLD } from './rife-velocity.mjs';

export const UPSCALE_SCHEMA = 'openmotion.upscale.v1';
export const UPSCALE_MODEL = 'realesr-animevideov3';
// 2x reconstruction followed by Lanczos to the delivery width measured sharper
// in the final graded V23 than the 4x experiment (which over-smoothed fine ink).
export const UPSCALE_SCALE = 2;
export const UPSCALE_RESAMPLE = 'lanczos3';

/** Mirrors defaultRifePaths(): env override first, local _tools checkout next. */
export function defaultUpscalerPaths() {
  const home = process.env.REALESRGAN_HOME || 'H:\\PROJECTS\\_tools\\realesrgan-ncnn-vulkan';
  return {
    exe: process.env.REALESRGAN_BIN || path.join(home, 'realesrgan-ncnn-vulkan.exe'),
    modelsDir: process.env.REALESRGAN_MODEL_DIR || path.join(home, 'models'),
    model: process.env.REALESRGAN_MODEL || UPSCALE_MODEL,
  };
}

/** Cache key for the SR stage. Changes with source bytes, geometry, fps,
 * scale/model and dedupe settings. Stored as cache.upscaleSig. */
export function upscaleCacheSignature(input) {
  return createHash('sha1').update(JSON.stringify(input)).digest('hex').slice(0, 16);
}

/** Width-preserving even height for the target delivery raster. */
export function upscaleTargetHeight(sourceWidth, sourceHeight, targetWidth) {
  return Math.max(2, Math.round((sourceHeight * targetWidth) / sourceWidth / 2) * 2);
}

function proc(bin, args, { encoding = 'utf8' } = {}) {
  const r = spawnSync(bin, args, { windowsHide: true, encoding, maxBuffer: 128 * 1024 * 1024 });
  if (r.status !== 0) {
    const stderr = encoding ? String(r.stderr || '') : String(r.stderr || '');
    throw new Error(`${path.basename(bin)} failed (${r.status}): ${stderr.slice(-600)}`);
  }
  return r;
}

export async function upscaleVideo({ video, outDir, fps = 24, width = 1920, scale = UPSCALE_SCALE, model = UPSCALE_MODEL,
  dedupe = true, dedupThreshold = DEFAULT_DEDUP_THRESHOLD, ffmpeg = process.env.HYPERFRAMES_FFMPEG_PATH || 'ffmpeg',
  exe = null, modelsDir = null, gpu = process.env.REALESRGAN_GPU || '0', log = () => {} } = {}) {
  if (!video || !existsSync(video)) throw new Error('upscale input not found: ' + video);
  if (![2, 3, 4].includes(Number(scale))) throw new Error('upscale scale must be 2, 3 or 4');
  if (!(Number(width) >= 64)) throw new Error('upscale target width must be >= 64');
  const paths = defaultUpscalerPaths();
  exe = exe || paths.exe; modelsDir = modelsDir || paths.modelsDir;
  if (!existsSync(exe)) throw new Error('realesrgan-ncnn-vulkan not found: ' + exe);
  if (!existsSync(path.join(modelsDir, `${model}-x${scale}.param`))) throw new Error(`upscale model ${model} x${scale} not found in ${modelsDir}`);

  const sourceDir = path.join(outDir, 'src'), uniqueDir = path.join(outDir, 'unique'), srDir = path.join(outDir, 'sr');
  const resizedDir = path.join(outDir, 'resized'), framesDir = path.join(outDir, 'frames');
  for (const dir of [sourceDir, uniqueDir, srDir, resizedDir, framesDir]) mkdirSync(dir, { recursive: true });
  const pad = (n) => String(n).padStart(5, '0');

  proc(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-y', '-i', video, '-vf', `fps=${fps}`, '-pix_fmt', 'rgb24', path.join(sourceDir, 'frame-%05d.png')]);
  const sourceFiles = readdirSync(sourceDir).filter(f => f.endsWith('.png')).sort();
  const frameCount = sourceFiles.length;
  if (!frameCount) throw new Error('upscale input produced no frames');

  // Same 64x36 grey comparison as RIFE dedupe, so "unique source frames" means
  // the same unique phases the retime stage would select.
  const gray = spawnSync(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-i', video, '-vf', `fps=${fps},scale=64:36,format=gray`, '-f', 'rawvideo', '-'], { windowsHide: true, maxBuffer: 128 * 1024 * 1024 }).stdout;
  const grayFrames = []; const grayBytes = 64 * 36;
  for (let i = 0; i + grayBytes <= gray.length; i += grayBytes) grayFrames.push(gray.subarray(i, i + grayBytes));
  const dd = dedupe ? dedupeGrayFrames(grayFrames.slice(0, frameCount), dedupThreshold) : { unique: Array.from({ length: frameCount }, (_, i) => i), duplicates: 0 };
  const unique = dd.unique;

  for (let u = 0; u < unique.length; u++) copyFileSync(path.join(sourceDir, sourceFiles[unique[u]]), path.join(uniqueDir, `u-${pad(u + 1)}.png`));
  log(`AI upscale: ${unique.length}/${frameCount} unique source frames → ${model} x${scale} (Vulkan)`);
  const sr = spawnSync(exe, ['-i', uniqueDir, '-o', srDir, '-n', model, '-s', String(scale), '-m', modelsDir, '-g', String(gpu), '-f', 'png', '-j', '1:2:2'], { windowsHide: true, encoding: 'utf8', maxBuffer: 128 * 1024 * 1024 });
  const srErr = String(sr.stderr || '').trim();
  if (sr.status !== 0) throw new Error('realesrgan-ncnn-vulkan failed: ' + srErr.slice(-600));
  for (let u = 1; u <= unique.length; u++) if (!existsSync(path.join(srDir, `u-${pad(u)}.png`))) throw new Error(`realesrgan produced no output for u-${pad(u)}: ${srErr.slice(-600)}`);

  const meta = await sharp(path.join(sourceDir, sourceFiles[0])).metadata();
  const sourceWidth = Number(meta.width), sourceHeight = Number(meta.height);
  const targetWidth = Math.round(Number(width)), targetHeight = upscaleTargetHeight(sourceWidth, sourceHeight, targetWidth);
  for (let u = 1; u <= unique.length; u++) {
    await sharp(path.join(srDir, `u-${pad(u)}.png`))
      .resize({ width: targetWidth, height: targetHeight, fit: 'fill', kernel: 'lanczos3' })
      .png({ compressionLevel: 4 }).toFile(path.join(resizedDir, `u-${pad(u)}.png`));
    if (u % 30 === 0 || u === unique.length) log(`AI upscale: Lanczos3 → ${targetWidth}×${targetHeight} ${u}/${unique.length}`);
  }
  let ui = 0;
  for (let i = 0; i < frameCount; i++) {
    while (ui + 1 < unique.length && unique[ui + 1] <= i) ui++;
    copyFileSync(path.join(resizedDir, `u-${pad(ui + 1)}.png`), path.join(framesDir, `frame-${pad(i + 1)}.png`));
  }

  const upscaledVideo = path.join(outDir, 'upscaled.mp4');
  proc(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-y', '-framerate', String(fps), '-i', path.join(framesDir, 'frame-%05d.png'),
    '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '0', '-pix_fmt', 'yuv444p', '-an', upscaledVideo]);
  const manifest = { schema: UPSCALE_SCHEMA, model, scale: Number(scale), resample: UPSCALE_RESAMPLE,
    fps: Number(fps), sourceWidth, sourceHeight, targetWidth, targetHeight, frames: frameCount, uniqueFrames: unique.length,
    duplicateFrames: frameCount - unique.length, dedupe: Boolean(dedupe), dedupThreshold, video: upscaledVideo };
  writeFileSync(path.join(outDir, 'upscale-manifest.json'), JSON.stringify(manifest, null, 1));
  return manifest;
}
