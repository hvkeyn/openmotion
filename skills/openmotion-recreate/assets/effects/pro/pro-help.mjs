/** pro-help.mjs — extensible help system for the OpenMotion Pro MCP server.
 * Help is plain Markdown under ./help plus user notes written by openmotion_pro_help(add_note).
 * Set OPENMOTION_PRO_HELP_DIR to keep notes elsewhere. Every .md file is a topic. */
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const HELP_SCHEMA = 'openmotion.pro-help.v1';
export function helpDir() { return process.env.OPENMOTION_PRO_HELP_DIR || path.join(HERE, 'help'); }

function readMeta(text) {
  const title = (text.match(/^#\s+(.+)$/m) || [])[1]?.trim() || null;
  const stripped = text.replace(/^---[\s\S]*?---\s*/, '').replace(/^#.*$/m, '');
  const excerpt = stripped.split(/\r?\n/).map(s => s.trim()).find(s => s && !s.startsWith('#')) || '';
  return { title, excerpt: excerpt.slice(0, 180) };
}

export function listHelp() {
  const dir = helpDir();
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter(n => n.endsWith('.md')).sort().map(name => {
    const slug = name.slice(0, -3); const file = path.join(dir, name);
    const text = readFileSync(file, 'utf8'); const m = readMeta(text);
    return { slug, title: m.title || slug, excerpt: m.excerpt, bytes: statSync(file).size, note: slug.startsWith('note-'), path: file };
  });
}

export function readHelp(slug) {
  const clean = String(slug || '').replace(/[^a-z0-9_-]/gi, '');
  const file = path.join(helpDir(), clean + '.md');
  if (!clean || !existsSync(file)) return null;
  const text = readFileSync(file, 'utf8'); const m = readMeta(text);
  return { schema: HELP_SCHEMA, slug: clean, title: m.title || clean, text, path: file };
}

export function searchHelp(query, limit = 5) {
  const words = String(query || '').toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  const dir = helpDir(); const hits = [];
  if (!existsSync(dir)) return hits;
  for (const name of readdirSync(dir).filter(n => n.endsWith('.md'))) {
    const text = readFileSync(path.join(dir, name), 'utf8'); const low = text.toLowerCase();
    let score = 0; for (const w of words) { const c = low.split(w).length - 1; score += c; }
    if (score > 0) {
      const first = words.find(w => low.includes(w)) || words[0]; const i = low.indexOf(first);
      hits.push({ slug: name.slice(0, -3), title: readMeta(text).title || name, score,
        snippet: text.slice(Math.max(0, i - 90), i + 260).replace(/\s+/g, ' ').trim() });
    }
  }
  return hits.sort((a, b) => b.score - a.score).slice(0, Math.max(1, Number(limit) || 5));
}

export function addHelpNote({ title, body, tags = [] } = {}) {
  if (!title || !body) throw new Error('title and body are required to add a help note');
  const dir = helpDir(); mkdirSync(dir, { recursive: true });
  const stem = String(title).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48) || 'note';
  const slug = `note-${stem}-${Date.now().toString(36)}`;
  const file = path.join(dir, slug + '.md');
  const tagLine = Array.isArray(tags) && tags.length ? `tags: ${tags.join(', ')}\n` : '';
  writeFileSync(file, `---\ntitle: ${String(title).replace(/\n/g, ' ')}\ncreated: ${new Date().toISOString()}\n${tagLine}---\n\n# ${title}\n\n${body}\n`, 'utf8');
  return readHelp(slug);
}
