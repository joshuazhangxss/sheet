import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const privateDir = join(root, 'cloudflare-private');
const markerFile = join(privateDir, 'deployment.json');
const secretFile = join(privateDir, 'secrets.json');
const configFile = join(root, 'wrangler.jsonc');
const wranglerCli = join(root, 'node_modules', 'wrangler', 'bin', 'wrangler.js');

function readJSON(file) {
  return JSON.parse(readFileSync(file, 'utf8'));
}

function writeJSON(file, value, flag = 'w') {
  writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600, flag });
}

function readOrCreateJSON(file, create) {
  try {
    return readJSON(file);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    try {
      writeJSON(file, create(), 'wx');
    } catch (createError) {
      if (createError.code !== 'EEXIST') throw createError;
    }
    return readJSON(file);
  }
}

function runNode(script, args, { capture = false, env = process.env } = {}) {
  const result = spawnSync(process.execPath, [script, ...args], {
    cwd: root,
    env,
    encoding: 'utf8',
    stdio: capture ? ['inherit', 'pipe', 'inherit'] : 'inherit',
    maxBuffer: 8_000_000,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`Command failed (${args.slice(0, 3).join(' ')}). See the output above.`);
  return result.stdout;
}

function wrangler(args, options) {
  return runNode(wranglerCli, [...args, '--config', configFile], options);
}

function listDatabases() {
  return JSON.parse(wrangler(['d1', 'list', '--json'], { capture: true }));
}

function provisionDatabase(deployment) {
  const { name, databaseId } = deployment;
  let database = listDatabases().find(entry => entry.name === name);
  if (databaseId && database?.uuid !== databaseId) {
    throw new Error('This checkout is linked to a different Cloudflare database. Sign in to the original account, or use a fresh checkout for a new deployment.');
  }
  if (!database) {
    wrangler(['d1', 'create', name, '--location', 'wnam', '--update-config=false']);
    database = listDatabases().find(entry => entry.name === name);
  }
  if (!database?.uuid) throw new Error('The Cloudflare database is not visible yet. Run the publish command again.');
  writeJSON(markerFile, { name, databaseId: database.uuid });
  return database.uuid;
}

function deploy(accessKey) {
  const outputDir = mkdtempSync(join(privateDir, '.publish-'));
  const outputFile = join(outputDir, 'wrangler.ndjson');
  try {
    wrangler(['deploy', '--secrets-file', secretFile], {
      env: { ...process.env, WRANGLER_OUTPUT_FILE_PATH: outputFile },
    });
    const output = readFileSync(outputFile, 'utf8').trim().split('\n').map(line => JSON.parse(line));
    const deployment = output.findLast(event => event.type === 'deploy');
    const baseUrl = deployment?.targets?.find(target => /^https:\/\/[a-z0-9.-]+\.workers\.dev$/i.test(target));
    if (!baseUrl) throw new Error('No workers.dev address was returned. Enable the workers.dev route in Cloudflare and run the publish command again.');
    const link = new URL(`/open/${accessKey}/`, baseUrl);
    writeFileSync(join(privateDir, 'warehouse-links.md'), `# Warehouse workspace\n\n[Open your shared workspace](${link.href})\n\nAnyone with this link can use the app. Share it only with your team.\n`, { mode: 0o600 });
  } finally {
    rmSync(outputDir, { recursive: true, force: true });
  }
}

try {
  const npmCli = process.env.npm_execpath;
  if (!npmCli) throw new Error('Start this script with npm run publish:cloud.');
  runNode(npmCli, ['run', 'build:cloud']);

  mkdirSync(privateDir, { recursive: true, mode: 0o700 });
  const deployment = readOrCreateJSON(markerFile, () => ({ name: `sheet-warehouse-${randomBytes(6).toString('hex')}` }));
  if (!/^sheet-warehouse-[0-9a-f]{12}$/.test(deployment.name)) throw new Error('This checkout does not have a valid deployment marker.');
  try {
    if (readJSON(configFile).name !== deployment.name) {
      throw new Error('This checkout already has a different Wrangler configuration. Use a fresh checkout to publish a separate app.');
    }
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  const secrets = readOrCreateJSON(secretFile, () => ({ WAREHOUSE_OPEN_LINK: randomBytes(32).toString('base64url') }));
  if (Object.keys(secrets).length !== 1 || !/^[A-Za-z0-9_-]{43}$/.test(secrets.WAREHOUSE_OPEN_LINK)) {
    throw new Error('The private secrets file must contain only a valid WAREHOUSE_OPEN_LINK.');
  }

  const config = readJSON(join(root, 'wrangler.example.jsonc'));
  config.name = deployment.name;
  config.workers_dev = true;
  config.d1_databases[0].database_name = deployment.name;
  if (deployment.databaseId) config.d1_databases[0].database_id = deployment.databaseId;
  writeJSON(configFile, config);

  config.d1_databases[0].database_id = provisionDatabase(deployment);
  writeJSON(configFile, config);
  wrangler(['d1', 'migrations', 'apply', deployment.name, '--remote']);
  deploy(secrets.WAREHOUSE_OPEN_LINK);
  console.log('Published. Open cloudflare-private/warehouse-links.md for your private browser link.');
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
