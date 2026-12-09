import { spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const wrangler = 'node_modules/wrangler/bin/wrangler.js';
const database = 'warehouse-workspace';
const databaseOptions = ['--local', '--config', 'wrangler.example.jsonc', '--persist-to', '.wrangler/workspace-state'];
const workspaceEnv = '.wrangler/workspace.env';
const host = '127.0.0.1';
const port = '5194';

function run(script, args, env = process.env) {
  const result = spawnSync(process.execPath, [script, ...args], { cwd: root, env, stdio: 'inherit' });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
}

function build() {
  const tsc = 'node_modules/typescript/bin/tsc';
  run(tsc, ['-b']);
  run('node_modules/vite/bin/vite.js', ['build'], { ...process.env, VITE_SHARED_WAREHOUSE: '1' });
  run(tsc, ['-p', 'tsconfig.worker.json']);
}

function migrate() {
  run(wrangler, ['d1', 'migrations', 'apply', database, ...databaseOptions, '--force']);
}

function dev() {
  build();
  migrate();
  const directory = new URL('../.wrangler/', import.meta.url);
  const envFile = new URL(`../${workspaceEnv}`, import.meta.url);
  mkdirSync(directory, { recursive: true });
  try {
    writeFileSync(envFile, `WAREHOUSE_OPEN_LINK=${randomBytes(32).toString('base64url')}\n`, { flag: 'wx', mode: 0o600 });
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
  }
  const linkKey = /^WAREHOUSE_OPEN_LINK=([A-Za-z0-9_-]{43})\s*$/.exec(readFileSync(envFile, 'utf8'))?.[1];
  if (!linkKey) throw new Error(`Invalid local link configuration in ${workspaceEnv}.`);

  const server = spawn(process.execPath, [wrangler, 'dev', ...databaseOptions, '--env-file', workspaceEnv,
    '--ip', host, '--port', port, '--show-interactive-dev-session=false'], { cwd: root, stdio: 'inherit' });
  console.log(`\nLocal order workspace (open when Wrangler is ready)\nhttp://${host}:${port}/open/${linkKey}/\n`);
  for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => server.kill(signal));
  server.once('error', error => {
    console.error(error.message);
    process.exitCode = 1;
  });
  server.once('exit', (code, signal) => {
    process.exitCode = code ?? (signal === 'SIGINT' ? 130 : signal === 'SIGTERM' ? 143 : 1);
  });
}

try {
  switch (process.argv[2]) {
    case 'build': build(); break;
    case 'migrate': migrate(); break;
    case 'dev': dev(); break;
    default: throw new Error('Choose build, migrate, or dev.');
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
