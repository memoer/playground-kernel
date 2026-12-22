import { chmod, mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { KernelCli } from '@/adapter/outbound/kernel/kernel-cli.js';
import { SetupKernel } from '../../../resources/script/setup-kernel.js';

interface FakeState {
  signedIn: boolean;
  refuseProjectCreate: boolean;
  refuseKeyCreate: boolean;
  failKeyList: boolean;
  garbleKeyList: boolean;
  projects: { id: string; name: string }[];
  keys: { id: string; name: string }[];
}

const SECRET = 'sk-test-secret-value-123';
const LOCAL_DATABASE_URL = 'postgres://browser_agent:browser_agent@127.0.0.1:5432/browser_agent';

describe('setup-kernel', () => {
  let work: string;
  let cwd: string;
  let lines: string[];

  beforeEach(async () => {
    const prefix = join(tmpdir(), 'setup-kernel-');
    work = await mkdtemp(prefix);
    cwd = join(work, 'project');
    await mkdir(cwd);
    await mkdir(join(work, 'bin'));

    const fakeKernel = `#!/usr/bin/env node
const fs = require('node:fs');
const dir = process.env.FAKE_KERNEL_DIR;
const statePath = dir + '/state.json';
const state = JSON.parse(fs.readFileSync(statePath, 'utf8'));
const args = process.argv.slice(2);
fs.appendFileSync(dir + '/calls.log', JSON.stringify(args) + '\\n');
const save = () => fs.writeFileSync(statePath, JSON.stringify(state));
const fail = (message) => { process.stderr.write(message + '\\n'); process.exit(1); };
if (!state.signedIn) fail('not signed in');
const key = args[0] + ' ' + args[1];
if (key === 'projects list') {
  process.stdout.write(JSON.stringify({ projects: state.projects }));
} else if (key === 'projects create') {
  if (state.refuseProjectCreate) fail('project limit reached for your plan');
  state.projects.push({ id: 'proj-' + args[2], name: args[2] });
  save();
  process.stdout.write('created\\n');
} else if (key === 'api-keys list') {
  if (state.failKeyList) fail('upstream exploded');
  if (state.garbleKeyList) { process.stdout.write('<html>gateway</html>'); process.exit(0); }
  const name = args[args.indexOf('--name') + 1];
  process.stdout.write(JSON.stringify(state.keys.filter((k) => k.name === name)));
} else if (key === 'api-keys create') {
  if (state.refuseKeyCreate) fail('ERROR: Insufficient_scope: This operation requires api_keys:create on projects/proj-default/*');
  const name = args[args.indexOf('--name') + 1];
  state.keys.push({ id: 'key-' + name, name });
  save();
  process.stdout.write(JSON.stringify({ id: 'key-' + name, name, key: '${SECRET}' }));
} else {
  fail('unexpected ' + args.join(' '));
}
`;
    await writeFile(join(work, 'bin', 'kernel'), fakeKernel, { mode: 0o755 });
    await writeState({});
    await writeFile(join(work, 'bin', 'calls.log'), '');
    lines = [];
  });

  afterEach(() => rm(work, { recursive: true, force: true }));

  const writeState = (patch: Partial<FakeState>): Promise<void> =>
    writeFile(
      join(work, 'bin', 'state.json'),
      JSON.stringify({
        signedIn: true,
        refuseProjectCreate: false,
        refuseKeyCreate: false,
        failKeyList: false,
        garbleKeyList: false,
        projects: [{ id: 'proj-default', name: 'Default' }],
        keys: [],
        ...patch,
      }),
    );
  const calls = async (): Promise<string[][]> =>
    (await readFile(join(work, 'bin', 'calls.log'), 'utf8'))
      .split('\n')
      .filter(Boolean)
      .map((line) => JSON.parse(line) as string[]);
  const run = (...argv: string[]): Promise<number> =>
    new SetupKernel({
      cwd,
      kernel: new KernelCli({
        ...process.env,
        PATH: `${join(work, 'bin')}:${process.env.PATH}`,
        FAKE_KERNEL_DIR: join(work, 'bin'),
      }),
      print: (line) => lines.push(line),
    }).run(argv);
  const settingsFile = (name: string): string => join(cwd, name);

  it('[when]:first staging run on an account with only Default, [then]:creates the key in that project and writes the settings file', async () => {
    const code = await run('staging');

    expect(code).toBe(0);
    const created = (await calls()).find((c) => c[0] === 'api-keys' && c[1] === 'create');
    expect(created).toBeDefined();
    const args = created as string[];
    expect(args[args.indexOf('--name') + 1]).toBe('browser-agent-staging');
    expect(args[args.indexOf('--project-id') + 1]).toBe('proj-default');
    expect(args[args.indexOf('--days-to-expire') + 1]).toBe('90');
    expect(args).toContain('json');
    const policy = JSON.parse(args[args.indexOf('--policy') + 1] as string) as {
      statements: { action: string; resource: string }[];
    };
    expect(policy.statements.map((s) => s.action)).toEqual([
      'browsers:create',
      'browsers:use',
      'browsers:write',
      'browsers:delete',
      'profiles:create',
      'profiles:read',
      'profiles:use',
      'profiles:write',
      'profiles:delete',
      'vaults:create',
      'vaults:read',
      'vaults:use',
      'vaults:write',
      'vaults:delete',
      'tasks:create',
      'tasks:read',
      'tasks:write',
    ]);
    const resources = new Set(policy.statements.map((s) => s.resource));
    expect(resources).toEqual(new Set(['projects/proj-default/*']));
    const file = await readFile(settingsFile('.env.staging'), 'utf8');
    expect(file).toContain('APP_ENV=staging\n');
    expect(file).toContain(`KERNEL_API_KEY=${SECRET}\n`);
    expect(file).toContain('KERNEL_PROJECT_ID=proj-default\n');
    expect(file).toContain(`DATABASE_URL=${LOCAL_DATABASE_URL}\n`);
  });

  it('[when]:second run after a complete first run, [then]:creates nothing and leaves the file as it was', async () => {
    await run('staging');
    const before = await readFile(settingsFile('.env.staging'), 'utf8');
    const callsBefore = (await calls()).length;

    const code = await run('staging');

    expect(code).toBe(0);
    const envFile = settingsFile('.env.staging');
    expect(await readFile(envFile, 'utf8')).toBe(before);
    const added = (await calls()).slice(callsBefore);
    expect(added.some((c) => c[1] === 'create')).toBe(false);
  });

  it('[when]:Kernel refuses the key because a sign-in cannot manage keys, [then]:tells how to make the key by hand, shows no raw error and writes no file', async () => {
    await writeState({ refuseKeyCreate: true });

    const code = await run('staging');

    expect(code).toBe(1);
    const text = lines.join('\n');
    expect(text).toContain('api_keys:create');
    expect(text).toContain('proj-default');
    expect(text).toContain('전체 권한');
    expect(text).toContain('Tasks');
    expect(text).not.toContain('browsers:create');
    expect(text).not.toContain('tasks:create');
    expect(text).toContain('KERNEL_API_KEY');
    expect(text).not.toContain('KernelCliError');
    const envFile = settingsFile('.env.staging');
    await expect(readFile(envFile, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
    expect((await calls()).filter((c) => c[0] === 'api-keys' && c[1] === 'create')).toHaveLength(1);
  });

  it('[when]:Kernel is not signed in, [then]:stops with a sign-in hint and writes no file', async () => {
    await writeState({ signedIn: false });

    const code = await run('staging');

    expect(code).toBe(1);
    expect(lines.join('\n')).toContain('kernel login');
    const envFile = settingsFile('.env.staging');
    await expect(stat(envFile)).rejects.toThrow();
  });

  it('[when]:production needs a new project and the plan refuses it, [then]:explains the Start-Up plan and makes no key', async () => {
    await writeState({ refuseProjectCreate: true });

    const code = await run('production');

    expect(code).toBe(1);
    expect(lines.join('\n')).toContain('Start-Up');
    expect((await calls()).some((c) => c[0] === 'api-keys' && c[1] === 'create')).toBe(false);
    const envFile = settingsFile('.env.production');
    await expect(stat(envFile)).rejects.toThrow();
  });

  it('[when]:production has no project named production, [then]:creates one and scopes the key to it', async () => {
    const code = await run('production');

    expect(code).toBe(0);
    const all = await calls();
    expect(all).toContainEqual(['projects', 'create', 'production']);
    const created = all.find((c) => c[0] === 'api-keys' && c[1] === 'create') as string[];
    expect(created[created.indexOf('--project-id') + 1]).toBe('proj-production');
    expect(created[created.indexOf('--name') + 1]).toBe('browser-agent-production');
    const envFile = settingsFile('.env.production');
    expect(await readFile(envFile, 'utf8')).toContain('APP_ENV=production\n');
  });

  it('[when]:staging has several projects and one is named staging, [then]:uses that one', async () => {
    await writeState({
      projects: [
        { id: 'proj-default', name: 'Default' },
        { id: 'proj-staging', name: 'staging' },
      ],
    });

    await run('staging');

    const envFile = settingsFile('.env.staging');
    expect(await readFile(envFile, 'utf8')).toContain('KERNEL_PROJECT_ID=proj-staging\n');
  });

  it('[when]:a key of that name exists but the file holds no key, [then]:stops, says how to rotate and creates nothing', async () => {
    await writeState({ keys: [{ id: 'key-browser-agent-staging', name: 'browser-agent-staging' }] });

    const code = await run('staging');

    expect(code).toBe(1);
    expect(lines.join('\n')).toContain('kernel api-keys rotate key-browser-agent-staging');
    expect((await calls()).some((c) => c[0] === 'api-keys' && c[1] === 'create')).toBe(false);
    const envFile = settingsFile('.env.staging');
    await expect(stat(envFile)).rejects.toThrow();
  });

  it('[when]:the file already holds other settings, [then]:keeps them and the existing DATABASE_URL', async () => {
    await writeFile(
      settingsFile('.env.staging'),
      'PORT=4000\nDATABASE_URL=postgres://other/db\nANTHROPIC_API_KEY=abc\n',
    );

    await run('staging');

    const file = await readFile(settingsFile('.env.staging'), 'utf8');
    expect(file).toContain('PORT=4000\n');
    expect(file).toContain('ANTHROPIC_API_KEY=abc\n');
    expect(file).toContain('DATABASE_URL=postgres://other/db\n');
    expect(file).not.toContain(LOCAL_DATABASE_URL);
    expect(file).toContain(`KERNEL_API_KEY=${SECRET}\n`);
  });

  it.each([[[]], [['development']], [['staging', 'extra']]])(
    '[when]:the arguments are %j, [then]:stops with usage and calls no Kernel command',
    async (argv) => {
      const code = await run(...argv);

      expect(code).toBe(1);
      expect(lines.join('\n')).toContain('staging');
      expect(lines.join('\n')).toContain('production');
      expect(await calls()).toEqual([]);
    },
  );

  it('[when]:the file is written over an existing wider-mode file, [then]:its mode is 600', async () => {
    await writeFile(settingsFile('.env.staging'), 'PORT=4000\n');
    await chmod(settingsFile('.env.staging'), 0o644);

    await run('staging');

    const envFile = settingsFile('.env.staging');
    expect((await stat(envFile)).mode & 0o777).toBe(0o600);
  });

  it('[when]:a new file is written, [then]:its mode is 600', async () => {
    await run('staging');

    const envFile = settingsFile('.env.staging');
    expect((await stat(envFile)).mode & 0o777).toBe(0o600);
  });

  it('[when]:setup runs end to end, [then]:no printed line holds the key', async () => {
    await run('staging');
    await run('staging');

    expect(lines.length).toBeGreaterThan(0);
    expect(lines.some((line) => line.includes(SECRET))).toBe(false);
  });

  it('[when]:the key list command fails unexpectedly, [then]:the thrown error names the command and its output', async () => {
    await writeState({ failKeyList: true });

    const failure = await run('staging').catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(Error);
    expect((failure as Error).message).toContain('api-keys list');
    expect((failure as Error).message).toContain('upstream exploded');
  });

  it('[when]:the key list answer is not JSON, [then]:the setup stops with a message that says what could not be read', async () => {
    await writeState({ garbleKeyList: true });

    expect(await run('staging')).toBe(1);

    expect(lines.join('\n')).toContain('api-keys list');
  });
});
