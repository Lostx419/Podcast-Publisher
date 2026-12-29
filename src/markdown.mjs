import fs from 'node:fs';

export function parseEpisodeMarkdown(text) {
  const raw = String(text || '').replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
  const match = raw.match(/^---\n([\s\S]*?)\n---\n?([\s\S]*)$/);
  if (!match) throw new Error('episode.md must begin with a frontmatter block delimited by ---.');
  const meta = {};
  for (const [index, line] of match[1].split('\n').entries()) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const colon = line.indexOf(':');
    if (colon < 1) throw new Error(`Frontmatter line ${index + 2} has no key: value separator.`);
    const key = line.slice(0, colon).trim();
    const rawValue = line.slice(colon + 1).trim();
    let value = null;
    if (rawValue !== '') {
      try {
        value = JSON.parse(rawValue);
      } catch {
        if (/^[A-Za-z0-9._/@+-]+$/.test(rawValue)) value = rawValue;
        else throw new Error(`Frontmatter "${key}" must use a valid JSON value.`);
      }
    }
    meta[key] = value;
  }
  return { meta, description: match[2].replace(/^\n+|\n+$/g, '') };
}

const FIELD_ORDER = [
  'id', 'show', 'title', 'audio', 'cover', 'cover_square', 'cover_focus',
  'publish_mode', 'publish_at', 'privacy', 'ai_generated', 'tags', 'platforms',
];

export function serializeEpisodeMarkdown(meta, description) {
  const keys = [...FIELD_ORDER.filter((key) => Object.prototype.hasOwnProperty.call(meta, key))];
  for (const key of Object.keys(meta)) {
    if (!keys.includes(key) && key !== 'description') keys.push(key);
  }
  const lines = ['---'];
  for (const key of keys) {
    const value = meta[key] ?? null;
    lines.push(`${key}: ${JSON.stringify(value)}`);
  }
  lines.push('---', '', String(description || '').replace(/\r\n/g, '\n').replace(/^\n+|\n+$/g, ''), '');
  return lines.join('\n');
}

export function readEpisodeMarkdown(filePath) {
  return parseEpisodeMarkdown(fs.readFileSync(filePath, 'utf8'));
}

export function writeEpisodeMarkdown(filePath, meta, description) {
  fs.writeFileSync(filePath, serializeEpisodeMarkdown(meta, description), 'utf8');
}
