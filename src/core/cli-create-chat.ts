/**
 * Create a new CLI chat.
 * Cursor CLI: `agent create-chat` prints a UUID.
 * Grok Build: no create-chat; open a headless session and read sessionId.
 */

import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const CREATE_CHAT_PROBE_MS = 8_000;
const GROK_CREATE_MS = 90_000;
const HELP_PROBE_MS = 5_000;

const GROK_CREATE_PROMPT = 'Reply with OK. Do not use tools.';

export interface CliSpawnResult {
  code: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
}

export type CliSpawnFn = (
  bin: string,
  args: string[],
  options: { cwd: string; env: NodeJS.ProcessEnv; timeoutMs: number }
) => Promise<CliSpawnResult>;

export interface CreateCliChatOptions {
  agentBin: string;
  cwd: string;
  apiKey?: string;
  timeoutMs?: number;
  spawnFn?: CliSpawnFn;
}

export function findUuid(text: string): string | undefined {
  return text
    .trim()
    .split(/\s+/)
    .find((token) => UUID_RE.test(token));
}

export function parseGrokSessionId(stdout: string): string | undefined {
  const trimmed = stdout.trim();
  if (!trimmed) return undefined;

  const fromObject = (value: unknown): string | undefined => {
    if (!value || typeof value !== 'object') return undefined;
    const obj = value as { sessionId?: unknown; session_id?: unknown };
    const id = obj.sessionId ?? obj.session_id;
    return typeof id === 'string' && UUID_RE.test(id) ? id : undefined;
  };

  try {
    const parsed = fromObject(JSON.parse(trimmed) as unknown);
    if (parsed) return parsed;
  } catch {
    /* maybe JSONL */
  }

  for (const line of trimmed.split('\n')) {
    const piece = line.trim();
    if (!piece.startsWith('{')) continue;
    try {
      const parsed = fromObject(JSON.parse(piece) as unknown);
      if (parsed) return parsed;
    } catch {
      /* ignore */
    }
  }

  return findUuid(trimmed);
}

export function isGrokCliHelp(text: string): boolean {
  return /Grok Build/i.test(text);
}

export function defaultCliSpawn(
  bin: string,
  args: string[],
  options: { cwd: string; env: NodeJS.ProcessEnv; timeoutMs: number }
): Promise<CliSpawnResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(bin, args, {
      cwd: options.cwd,
      env: options.env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    let stdout = '';
    let stderr = '';
    let timedOut = false;
    child.stdout?.on('data', (b: Buffer) => {
      stdout += b.toString();
    });
    child.stderr?.on('data', (b: Buffer) => {
      stderr += b.toString();
    });

    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGTERM');
    }, options.timeoutMs);

    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code, stdout, stderr, timedOut });
    });

    child.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
  });
}

async function createViaCursorChat(
  options: CreateCliChatOptions,
  spawnFn: CliSpawnFn,
  env: NodeJS.ProcessEnv,
  timeoutMs: number
): Promise<string | undefined> {
  const result = await spawnFn(options.agentBin, ['create-chat'], {
    cwd: options.cwd,
    env,
    timeoutMs,
  });
  if (result.timedOut) return undefined;
  if (result.code === 0) return findUuid(result.stdout);
  return undefined;
}

async function createViaGrokSession(
  options: CreateCliChatOptions,
  spawnFn: CliSpawnFn,
  env: NodeJS.ProcessEnv,
  timeoutMs: number
): Promise<string> {
  const requestedId = randomUUID();
  const result = await spawnFn(
    options.agentBin,
    [
      '-p',
      '-s',
      requestedId,
      '--cwd',
      options.cwd,
      '--always-approve',
      '--max-turns',
      '1',
      '--output-format',
      'json',
      GROK_CREATE_PROMPT,
    ],
    { cwd: options.cwd, env, timeoutMs }
  );

  if (result.timedOut) {
    throw new Error('Grok session create timed out');
  }

  const id = parseGrokSessionId(result.stdout) ?? (result.code === 0 ? requestedId : undefined);
  if (id) return id;

  const detail = result.stderr.trim() || result.stdout.trim() || `exit ${result.code}`;
  throw new Error(`Could not create a Grok CLI session: ${detail.slice(0, 400)}`);
}

export async function createCliChat(
  options: CreateCliChatOptions
): Promise<{ chatId: string }> {
  const env = { ...process.env };
  if (options.apiKey) env.CURSOR_API_KEY = options.apiKey;
  const spawnFn = options.spawnFn ?? defaultCliSpawn;

  const help = await spawnFn(options.agentBin, ['--help'], {
    cwd: options.cwd,
    env,
    timeoutMs: HELP_PROBE_MS,
  });
  const grok = isGrokCliHelp(`${help.stdout}\n${help.stderr}`);

  if (!grok) {
    const cursorId = await createViaCursorChat(
      options,
      spawnFn,
      env,
      Math.min(options.timeoutMs ?? CREATE_CHAT_PROBE_MS, CREATE_CHAT_PROBE_MS)
    );
    if (cursorId) return { chatId: cursorId };
  }

  try {
    const chatId = await createViaGrokSession(
      options,
      spawnFn,
      env,
      options.timeoutMs ?? GROK_CREATE_MS
    );
    return { chatId };
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    throw new Error(
      grok
        ? reason
        : `create-chat failed and Grok session fallback failed: ${reason}`
    );
  }
}
