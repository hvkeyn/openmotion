#!/usr/bin/env node
/** openmotion-mcp.mjs — unified local OpenMotion Pro MCP entry point.
 * Run with no args for stdio JSON-RPC, or `--print-config` for a ready client configuration. */
import { existsSync, readdirSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { serveStdio } from './pro-mcp.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));

function findBundledFfmpeg() {
  if (process.env.HYPERFRAMES_FFMPEG_PATH) return process.env.HYPERFRAMES_FFMPEG_PATH;
  const root = path.join(os.homedir(), 'AppData', 'Local', 'openmotion', 'cache', 'native', 'win-x64');
  try {
    for (const m of readdirSync(root)) {
      if (!m.startsWith('media-')) continue;
      const base = path.join(root, m);
      for (const f of readdirSync(base)) {
        if (!f.startsWith('ffmpeg-')) continue;
        const exe = path.join(base, f, 'bin', 'ffmpeg.exe');
        if (existsSync(exe)) return exe;
      }
    }
  } catch {}
  return null;
}

export function buildClientConfig() {
  const env = {};
  const ffmpeg = findBundledFfmpeg();
  if (ffmpeg) { env.HYPERFRAMES_FFMPEG_PATH = ffmpeg; env.HYPERFRAMES_FFPROBE_PATH = path.join(path.dirname(ffmpeg), 'ffprobe.exe'); }
  const python = process.env.OPENMOTION_PYTHON || path.join(os.homedir(), '.dsh', 'dsh-runtimes', 'dsh-primary-runtime', 'dependencies', 'python', 'python.exe');
  if (existsSync(python)) env.OPENMOTION_PYTHON = python;
  const depth = process.env.OPENMOTION_DEPTH_ONNX || path.join(os.homedir(), '.openmotion', 'models', 'depth_anything_v2_vits_fp16.onnx');
  if (existsSync(depth)) env.OPENMOTION_DEPTH_ONNX = depth;
  for (const key of ['RIFE_HOME', 'RIFE_BIN', 'RIFE_MODEL', 'REALESRGAN_HOME', 'REALESRGAN_BIN', 'REALESRGAN_GPU', 'OPENMOTION_PRO_HELP_DIR']) if (process.env[key]) env[key] = process.env[key];
  return { mcpServers: { 'openmotion-pro': { command: 'node', args: [fileURLToPath(import.meta.url)], env } } };
}

if (process.argv.includes('--print-config')) {
  console.log(JSON.stringify(buildClientConfig(), null, 2));
} else if (process.argv.includes('--help')) {
  console.log('OpenMotion Pro MCP (stdio)\n\n  node openmotion-mcp.mjs                  run server on stdin/stdout\n  node openmotion-mcp.mjs --print-config   print mcpServers config for Claude Code / Codex / DSH\n  node openmotion-mcp.mjs --help            this help\n\nHelp topics are also available through the openmotion_pro_help tool and openmotion://pro/help/<slug> resources.');
} else {
  serveStdio().catch(error => { console.error('OPENMOTION_MCP_ERROR: ' + error.message); process.exitCode = 1; });
}
