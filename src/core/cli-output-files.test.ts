/**
 * Tests for CLI output file extraction and Telegram send kind.
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdirSync, writeFileSync, unlinkSync, rmdirSync, utimesSync } from 'node:fs';
import { resolve } from 'node:path';
import { tmpdir } from 'node:os';
import {
  collectCliOutputFiles,
  extractPathCandidates,
  isBlockedOutputPath,
  telegramFileKind,
  TELEGRAM_BOT_MAX_BYTES,
  TELEGRAM_PHOTO_MAX_BYTES,
} from './cli-output-files.js';

describe('extractPathCandidates', () => {
  it('finds absolute, home, file URL, quoted, and markdown paths in order', () => {
    const text = [
      'Wrote `/tmp/ttt-promo/out/ttt-launch-reel-en.mp4`',
      'See ~/Downloads/poster.png',
      'file:///tmp/notes.pdf',
      '[sheet](out/report.csv)',
      'Also clip.mov',
    ].join('\n');
    expect(extractPathCandidates(text)).toEqual([
      '/tmp/ttt-promo/out/ttt-launch-reel-en.mp4',
      '~/Downloads/poster.png',
      '/tmp/notes.pdf',
      'out/report.csv',
      'clip.mov',
    ]);
  });

  it('ignores source files and duplicates', () => {
    const text = 'edit src/app.ts then /tmp/out.mp4 and again /tmp/out.mp4';
    expect(extractPathCandidates(text)).toEqual(['/tmp/out.mp4']);
  });
});

describe('telegramFileKind', () => {
  it('picks photo, video, audio, document, and too-large', () => {
    expect(telegramFileKind('/a.png', 100)).toBe('photo');
    expect(telegramFileKind('/a.png', TELEGRAM_PHOTO_MAX_BYTES + 1)).toBe('document');
    expect(telegramFileKind('/a.mp4', 100)).toBe('video');
    expect(telegramFileKind('/a.mp3', 100)).toBe('audio');
    expect(telegramFileKind('/a.pdf', 100)).toBe('document');
    expect(telegramFileKind('/a.mp4', TELEGRAM_BOT_MAX_BYTES + 1)).toBe('too-large');
  });
});

describe('isBlockedOutputPath', () => {
  it('blocks secrets and keystores', () => {
    expect(isBlockedOutputPath('/Users/me/.ssh/id_rsa')).toBe(true);
    expect(isBlockedOutputPath('/proj/.env')).toBe(true);
    expect(isBlockedOutputPath('/proj/config.yaml')).toBe(true);
    expect(isBlockedOutputPath('/proj/release.jks')).toBe(true);
    expect(isBlockedOutputPath('/tmp/reel.mp4')).toBe(false);
  });
});

describe('collectCliOutputFiles', () => {
  let dir: string;
  let fresh: string;
  let stale: string;
  let secret: string;

  beforeEach(() => {
    dir = resolve(tmpdir(), `cli-out-${Date.now()}`);
    mkdirSync(dir, { recursive: true });
    fresh = resolve(dir, 'reel.mp4');
    stale = resolve(dir, 'old.mp4');
    secret = resolve(dir, 'config.yaml');
    writeFileSync(fresh, 'video');
    writeFileSync(stale, 'old');
    writeFileSync(secret, 'token: x');
    const past = new Date(Date.now() - 60_000);
    utimesSync(stale, past, past);
  });

  afterEach(() => {
    for (const p of [fresh, stale, secret]) {
      try {
        unlinkSync(p);
      } catch {
        /* ignore */
      }
    }
    try {
      rmdirSync(dir);
    } catch {
      /* ignore */
    }
  });

  it('keeps only existing deliverable files modified during the run', () => {
    const started = Date.now() - 5_000;
    const text = `Done: \`${fresh}\`\nAlso ${stale}\nAnd ${secret}\nMissing ${resolve(dir, 'nope.mp4')}`;
    const files = collectCliOutputFiles(text, { cwd: dir, runStartedAt: started });
    expect(files.map((f) => f.path)).toEqual([fresh]);
    expect(files[0]?.kind).toBe('video');
  });

  it('resolves relative paths against cwd and caps the list', () => {
    const started = Date.now() - 5_000;
    const extra = resolve(dir, 'b.png');
    writeFileSync(extra, 'img');
    try {
      const files = collectCliOutputFiles('reel.mp4 and b.png', {
        cwd: dir,
        runStartedAt: started,
        maxFiles: 1,
      });
      expect(files).toHaveLength(1);
      expect(files[0]?.path).toBe(fresh);
    } finally {
      try {
        unlinkSync(extra);
      } catch {
        /* ignore */
      }
    }
  });
});
