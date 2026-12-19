/** Version provenance: what the user asked, which model answered, and what the version changed.
 * The manifest is derived from the stored snapshots, so no caller retypes it. */
export const VERSION_CHANGE_LIMIT = 100;
export const VERSION_PROMPT_LIMIT = 10;
export const VERSION_PROMPT_CHARS = 4000;
export const VERSION_MODEL_CHARS = 120;
export const VERSION_SUMMARY_CHARS = 300;

export type VersionChangeStatus = 'added' | 'modified' | 'deleted';
export type VersionFileChange = { path: string; status: VersionChangeStatus };
export type VersionChangeSet = { files: VersionFileChange[]; media: VersionFileChange[]; truncated?: boolean };
/** The two fields a stored version file contributes to a comparison. */
export type VersionFileFingerprint = { path: string; sha256: string };

const controlCharacters = /[\x00-\x08\x0b\x0c\x0e-\x1f]/;

/** The user's messages, verbatim: what was asked, never the Agent's retelling of it. */
export function validateVersionPrompts(value: unknown): string[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || !value.length || value.length > VERSION_PROMPT_LIMIT) {
    throw new Error(`prompts must be 1-${VERSION_PROMPT_LIMIT} user messages, in order`);
  }
  return value.map(prompt => {
    if (typeof prompt !== 'string' || !prompt.trim() || prompt.trim().length > VERSION_PROMPT_CHARS || controlCharacters.test(prompt)) {
      throw new Error(`each prompt must be 1-${VERSION_PROMPT_CHARS} characters of the user's own words`);
    }
    return prompt.trim();
  });
}

/** The Agent model that made this version, as attribution rather than a capability claim. */
export function validateVersionModel(value: unknown): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'string' || !value.trim() || value.trim().length > VERSION_MODEL_CHARS || controlCharacters.test(value)) {
    throw new Error(`model must be 1-${VERSION_MODEL_CHARS} characters`);
  }
  return value.trim();
}

export function validateVersionSummary(value: unknown): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value === 'string' && !value.trim()) return undefined;
  if (typeof value !== 'string' || value.trim().length > VERSION_SUMMARY_CHARS || controlCharacters.test(value)) {
    throw new Error(`summary must be 1-${VERSION_SUMMARY_CHARS} characters`);
  }
  return value.trim();
}

/** A one-line title taken from the user's first message when the Agent supplied none. */
export function versionTitle(prompts: string[] | undefined, fallback?: string) {
  const first = prompts?.[0]?.replace(/\s+/g, ' ').trim();
  return first ? first.slice(0, VERSION_SUMMARY_CHARS) : fallback;
}

/** Compares two complete stored snapshots (path and content hash). A version without a
 * predecessor has no manifest: `null` says "not recorded" rather than "nothing changed". */
export function versionChangeSet(previous: readonly VersionFileFingerprint[], current: readonly VersionFileFingerprint[]): VersionChangeSet {
  const before = new Map(previous.map(file => [file.path, file.sha256]));
  const after = new Map(current.map(file => [file.path, file.sha256]));
  const files: VersionFileChange[] = [], media: VersionFileChange[] = [];
  let truncated = false;
  for (const path of [...new Set([...before.keys(), ...after.keys()])].sort((a, b) => a.localeCompare(b))) {
    const from = before.get(path), to = after.get(path);
    if (from === to) continue;
    const status: VersionChangeStatus = from === undefined ? 'added' : to === undefined ? 'deleted' : 'modified';
    const target = path.startsWith('assets/') ? media : files;
    if (target.length >= VERSION_CHANGE_LIMIT) { truncated = true; continue; }
    target.push({ path, status });
  }
  return { files, media, ...(truncated ? { truncated } : {}) };
}

/** An empty manifest for a version that changed no files (for example a metadata-only save). */
export const EMPTY_VERSION_CHANGE_SET: VersionChangeSet = { files: [], media: [] };
