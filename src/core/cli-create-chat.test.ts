/**
 * Tests for CLI chat creation (Cursor create-chat vs Grok session).
 */

import { describe, it, expect } from 'vitest';
import {
  createCliChat,
  findUuid,
  isGrokCliHelp,
  parseGrokSessionId,
  type CliSpawnFn,
} from './cli-create-chat.js';

const CURSOR_ID = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
const GROK_ID = '11111111-2222-3333-4444-555555555555';

describe('findUuid', () => {
  it('picks a UUID from create-chat stdout', () => {
    expect(findUuid(`Created chat\n${CURSOR_ID}\n`)).toBe(CURSOR_ID);
  });
});

describe('parseGrokSessionId', () => {
  it('reads sessionId from a JSON object', () => {
    expect(parseGrokSessionId(JSON.stringify({ sessionId: GROK_ID, result: 'OK' }))).toBe(
      GROK_ID
    );
  });

  it('reads session_id from a JSONL result line', () => {
    const stdout = [
      JSON.stringify({ type: 'system', session_id: GROK_ID }),
      JSON.stringify({ type: 'result', session_id: GROK_ID }),
    ].join('\n');
    expect(parseGrokSessionId(stdout)).toBe(GROK_ID);
  });
});

describe('isGrokCliHelp', () => {
  it('detects Grok Build help text', () => {
    expect(isGrokCliHelp('Grok Build TUI\nUsage: agent')).toBe(true);
    expect(isGrokCliHelp('Usage: cursor-agent [options]')).toBe(false);
  });
});

describe('createCliChat', () => {
  it('uses Cursor create-chat when help is not Grok', async () => {
    const calls: string[][] = [];
    const spawnFn: CliSpawnFn = async (_bin, args) => {
      calls.push(args);
      if (args[0] === '--help') {
        return { code: 0, stdout: 'Usage: cursor-agent', stderr: '', timedOut: false };
      }
      if (args[0] === 'create-chat') {
        return { code: 0, stdout: `${CURSOR_ID}\n`, stderr: '', timedOut: false };
      }
      throw new Error(`unexpected args ${args.join(' ')}`);
    };

    await expect(
      createCliChat({ agentBin: 'agent', cwd: '/tmp', spawnFn })
    ).resolves.toEqual({ chatId: CURSOR_ID });
    expect(calls.some((a) => a[0] === 'create-chat')).toBe(true);
    expect(calls.some((a) => a.includes('-s'))).toBe(false);
  });

  it('skips create-chat and opens a Grok session when help says Grok Build', async () => {
    const calls: string[][] = [];
    const spawnFn: CliSpawnFn = async (_bin, args) => {
      calls.push(args);
      if (args[0] === '--help') {
        return { code: 0, stdout: 'Grok Build TUI\nUsage: agent', stderr: '', timedOut: false };
      }
      if (args[0] === '-p') {
        return {
          code: 0,
          stdout: JSON.stringify({ sessionId: GROK_ID, result: 'OK' }),
          stderr: '',
          timedOut: false,
        };
      }
      throw new Error(`unexpected args ${args.join(' ')}`);
    };

    await expect(
      createCliChat({ agentBin: 'agent', cwd: '/tmp/ws', spawnFn })
    ).resolves.toEqual({ chatId: GROK_ID });
    expect(calls.some((a) => a[0] === 'create-chat')).toBe(false);
    const grokCall = calls.find((a) => a[0] === '-p');
    expect(grokCall).toBeDefined();
    expect(grokCall).toContain('-s');
    expect(grokCall).toContain('--cwd');
    expect(grokCall).toContain('/tmp/ws');
  });

  it('falls back to Grok when create-chat times out', async () => {
    const spawnFn: CliSpawnFn = async (_bin, args) => {
      if (args[0] === '--help') {
        return { code: 0, stdout: 'Usage: agent', stderr: '', timedOut: false };
      }
      if (args[0] === 'create-chat') {
        return { code: null, stdout: 'Grok Build TUI', stderr: '', timedOut: true };
      }
      if (args[0] === '-p') {
        return {
          code: 0,
          stdout: JSON.stringify({ session_id: GROK_ID }),
          stderr: '',
          timedOut: false,
        };
      }
      throw new Error(`unexpected args ${args.join(' ')}`);
    };

    await expect(
      createCliChat({ agentBin: 'agent', cwd: '/tmp', spawnFn })
    ).resolves.toEqual({ chatId: GROK_ID });
  });
});
