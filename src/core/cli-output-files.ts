/**
 * Find deliverable files cited in a CLI reply so Telegram can send them.
 */

import { existsSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, extname, isAbsolute, resolve } from 'node:path';

export const CLI_OUTPUT_FILE_HINT =
  'If this run produced a file the user should open (image, video, audio, PDF, or document), put each absolute path on its own line in your final reply. Do not send files to Telegram yourself.';

export const MAX_CLI_OUTPUT_FILES = 8;
export const TELEGRAM_PHOTO_MAX_BYTES = 10 * 1024 * 1024;
export const TELEGRAM_BOT_MAX_BYTES = 50 * 1024 * 1024;

const PHOTO_EXT = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp']);
const VIDEO_EXT = new Set(['.mp4', '.mov', '.webm']);
const AUDIO_EXT = new Set(['.mp3', '.m4a', '.wav', '.ogg']);
const DOC_EXT = new Set(['.pdf', '.docx', '.xlsx', '.pptx', '.zip', '.txt', '.md', '.csv']);

const DELIVERABLE_EXT = new Set([...PHOTO_EXT, ...VIDEO_EXT, ...AUDIO_EXT, ...DOC_EXT]);

const BLOCKED_BASENAMES = new Set([
  '.env',
  'config.yaml',
  'config.yml',
  'id_rsa',
  'id_ed25519',
]);

const BLOCKED_EXT = new Set(['.jks', '.keystore', '.pem', '.p12', '.key']);

export type TelegramFileKind = 'photo' | 'video' | 'audio' | 'document' | 'too-large';

export interface CliOutputFile {
  path: string;
  size: number;
  kind: TelegramFileKind;
}

export interface CollectCliOutputFilesOptions {
  cwd: string;
  runStartedAt: number;
  maxFiles?: number;
}

/** Paths mentioned in text, in order of appearance (not yet checked on disk). */
export function extractPathCandidates(text: string): string[] {
  const ext =
    'png|jpe?g|gif|webp|mp4|mov|webm|mp3|m4a|wav|ogg|pdf|docx|xlsx|pptx|zip|txt|md|csv';
  const token = new RegExp(
    [
      '[`"\']([^`"\']+\\.(?:' + ext + '))[`"\']',
      '\\[[^\\]]*\\]\\(([^)]+\\.(?:' + ext + '))\\)',
      '(?:file:\\/\\/)?(?:~\\/|\\/)[^\\s`"\'<>)\\]]+\\.(?:' + ext + ')',
      '(?:\\.\\/|\\.\\.\\/)?(?:[\\w.-]+\\/)+[\\w.-]+\\.(?:' + ext + ')',
      '\\b[\\w.-]+\\.(?:' + ext + ')\\b',
    ].join('|'),
    'gi'
  );

  const found: string[] = [];
  const seen = new Set<string>();
  for (const match of text.matchAll(token)) {
    const raw = (match[1] || match[2] || match[0] || '').trim();
    const cleaned = raw.replace(/^file:\/\//i, '').replace(/[),.;:]+$/g, '');
    if (!cleaned || seen.has(cleaned)) continue;
    seen.add(cleaned);
    found.push(cleaned);
  }
  return found;
}

export function resolveCliOutputPath(candidate: string, cwd: string): string {
  let path = candidate.trim();
  if (path.toLowerCase().startsWith('file://')) {
    path = path.slice('file://'.length);
  }
  if (path === '~') return homedir();
  if (path.startsWith('~/')) return resolve(homedir(), path.slice(2));
  if (isAbsolute(path)) return path;
  return resolve(cwd, path);
}

export function isBlockedOutputPath(filePath: string): boolean {
  const base = basename(filePath).toLowerCase();
  if (BLOCKED_BASENAMES.has(base)) return true;
  if (base.startsWith('.env')) return true;
  const ext = extname(base);
  if (BLOCKED_EXT.has(ext)) return true;
  const parts = filePath.split(/[/\\]/);
  return parts.includes('.ssh') || parts.includes('.gnupg');
}

export function isDeliverableExtension(filePath: string): boolean {
  return DELIVERABLE_EXT.has(extname(filePath).toLowerCase());
}

export function telegramFileKind(filePath: string, size: number): TelegramFileKind {
  if (size > TELEGRAM_BOT_MAX_BYTES) return 'too-large';
  const ext = extname(filePath).toLowerCase();
  if (PHOTO_EXT.has(ext)) {
    return size <= TELEGRAM_PHOTO_MAX_BYTES ? 'photo' : 'document';
  }
  if (VIDEO_EXT.has(ext)) return 'video';
  if (AUDIO_EXT.has(ext)) return 'audio';
  return 'document';
}

export function collectCliOutputFiles(
  text: string,
  options: CollectCliOutputFilesOptions
): CliOutputFile[] {
  const maxFiles = options.maxFiles ?? MAX_CLI_OUTPUT_FILES;
  const out: CliOutputFile[] = [];
  const seen = new Set<string>();

  for (const candidate of extractPathCandidates(text)) {
    if (out.length >= maxFiles) break;
    const abs = resolveCliOutputPath(candidate, options.cwd);
    if (seen.has(abs)) continue;
    if (!isDeliverableExtension(abs) || isBlockedOutputPath(abs)) continue;
    if (!existsSync(abs)) continue;

    let st;
    try {
      st = statSync(abs);
    } catch {
      continue;
    }
    if (!st.isFile()) continue;
    if (st.mtimeMs < options.runStartedAt) continue;

    seen.add(abs);
    out.push({
      path: abs,
      size: st.size,
      kind: telegramFileKind(abs, st.size),
    });
  }

  return out;
}

/** Re-check a queued file at send time (path may have disappeared). */
export function refreshCliOutputFile(file: CliOutputFile): CliOutputFile | null {
  if (!existsSync(file.path) || isBlockedOutputPath(file.path)) return null;
  try {
    const st = statSync(file.path);
    if (!st.isFile()) return null;
    return {
      path: file.path,
      size: st.size,
      kind: telegramFileKind(file.path, st.size),
    };
  } catch {
    return null;
  }
}
