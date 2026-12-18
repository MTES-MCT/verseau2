import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { copyFile, link, mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { parseArgs, promisify } from 'node:util';
import { format, resolveConfig } from 'prettier';
import type { SchemaInspection } from './scratchDataSource';

const execFileAsync = promisify(execFile);
const backendPath = 'apps/back';
const migrationsPath = `${backendPath}/src/infra/migrations`;
const baselinePath = 'devops/migrations/baseline';
const scratchDataSource = 'scratchDataSource.ts';
const requireBackend = createRequire(join(__dirname, '../../apps/back/package.json'));
const { PostgreSqlContainer } = requireBackend(
  '@testcontainers/postgresql',
) as typeof import('@testcontainers/postgresql');
const snapshotPaths = [`${backendPath}/src`, `${backendPath}/package.json`, `${backendPath}/tsconfig.json`, 'packages'];
const schemaInputPaths = [...snapshotPaths, baselinePath, 'package.json', 'pnpm-workspace.yaml', 'pnpm-lock.yaml'];

interface Baseline {
  postgresMajor: number;
  sql: string;
}

async function run(
  program: string,
  args: string[],
  cwd: string,
  signal: AbortSignal,
  env = process.env,
): Promise<string> {
  try {
    const { stdout } = await execFileAsync(program, args, { cwd, env, signal, maxBuffer: 16 * 1024 * 1024 });
    return stdout;
  } catch (error) {
    signal.throwIfAborted();
    if (error instanceof Error && 'stderr' in error && typeof error.stderr === 'string' && error.stderr.trim()) {
      throw new Error(error.stderr.trim(), { cause: error });
    }
    throw error;
  }
}

async function assertCleanInputs(root: string, signal: AbortSignal): Promise<void> {
  const changes = await run(
    'git',
    ['status', '--porcelain', '--untracked-files=all', '--', ...schemaInputPaths],
    root,
    signal,
  );
  if (changes.trim()) {
    throw new Error(`Commit the schema inputs before generating a migration:\n${changes.trimEnd()}`);
  }
}

async function assertAncestor(
  root: string,
  ancestor: string,
  revision: string,
  message: string,
  signal: AbortSignal,
): Promise<void> {
  try {
    await run('git', ['merge-base', '--is-ancestor', ancestor, revision], root, signal);
  } catch (error) {
    signal.throwIfAborted();
    throw new Error(message, { cause: error });
  }
}

async function readBaseline(root: string, base: string, head: string, signal: AbortSignal): Promise<Baseline> {
  const targetBaseline = await run('git', ['ls-tree', '--name-only', base, '--', baselinePath], root, signal);
  const baselineRevision = targetBaseline ? base : head;
  const missingBaseline = `The merge target needs a reviewed baseline in ${baselinePath}/. See devops/migrations/README.md.`;
  if (targetBaseline) {
    const changed = await run('git', ['diff', '--name-only', base, head, '--', baselinePath], root, signal);
    if (changed.trim()) {
      throw new Error('The feature must not change the baseline on the merge target.');
    }
  } else {
    const targetMigrations = await run(
      'git',
      ['ls-tree', '-r', '--name-only', base, '--', migrationsPath],
      root,
      signal,
    );
    if (targetMigrations.trim()) {
      throw new Error(missingBaseline);
    }
  }

  let manifest: unknown;
  let sql: string;
  try {
    const [json, baselineSql] = await Promise.all(
      ['manifest.json', 'schema.sql'].map((file) =>
        run('git', ['show', `${baselineRevision}:${baselinePath}/${file}`], root, signal),
      ),
    );
    manifest = JSON.parse(json) as unknown;
    sql = baselineSql;
  } catch (error) {
    signal.throwIfAborted();
    throw new Error(missingBaseline, { cause: error });
  }

  if (
    !manifest ||
    typeof manifest !== 'object' ||
    !('sourceRevision' in manifest) ||
    typeof manifest.sourceRevision !== 'string' ||
    !/^([a-f0-9]{40}|[a-f0-9]{64})$/.test(manifest.sourceRevision) ||
    !('postgresMajor' in manifest) ||
    typeof manifest.postgresMajor !== 'number' ||
    !Number.isInteger(manifest.postgresMajor) ||
    manifest.postgresMajor <= 0 ||
    !sql.trim()
  ) {
    throw new Error(
      'Invalid baseline: expected nonempty schema.sql, a full sourceRevision SHA and an integer postgresMajor.',
    );
  }

  if (targetBaseline) {
    await assertAncestor(
      root,
      manifest.sourceRevision,
      base,
      'The baseline source revision must be an ancestor of the merge target.',
      signal,
    );
  } else if (manifest.sourceRevision !== base) {
    throw new Error('A bootstrap baseline on the feature branch must describe the exact merge target revision.');
  }
  return { postgresMajor: manifest.postgresMajor, sql };
}

async function extractRevision(
  root: string,
  revision: string,
  directory: string,
  signal: AbortSignal,
): Promise<string> {
  await mkdir(directory);
  const archive = join(directory, 'source.tar');
  await run('git', ['archive', `--output=${archive}`, revision, '--', ...snapshotPaths], root, signal);
  await run('tar', ['-xf', archive], directory, signal);
  await rm(archive);
  const backend = join(directory, backendPath);
  await symlink(join(root, 'node_modules'), join(directory, 'node_modules'), 'dir');
  await symlink(join(root, backendPath, 'node_modules'), join(backend, 'node_modules'), 'dir');
  await copyFile(join(__dirname, scratchDataSource), join(backend, scratchDataSource));
  return backend;
}

async function runTypeOrm(
  args: string[],
  cwd: string,
  url: string,
  signal: AbortSignal,
  migrationFile?: string,
): Promise<void> {
  try {
    await run(
      process.execPath,
      ['-r', requireBackend.resolve('ts-node/register/transpile-only'), ...args],
      cwd,
      signal,
      {
        ...process.env,
        DATABASE_URL: url,
        DDL_SYNC: 'false',
        RUN_MIGRATIONS_ON_STARTUP: 'false',
        TS_NODE_PROJECT: join(cwd, 'tsconfig.json'),
        VERSEAU_MIGRATION_SCRATCH_URL: url,
        VERSEAU_MIGRATION_FILE: migrationFile,
      },
    );
  } catch (error) {
    signal.throwIfAborted();
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`TypeORM failed in the ${basename(join(cwd, '../..'))} revision:\n${message}`, { cause: error });
  }
}

async function inspect(
  backend: string,
  url: string,
  signal: AbortSignal,
  migrationFile?: string,
): Promise<SchemaInspection> {
  const resultPath = join(backend, 'schema-inspection.json');
  await runTypeOrm([join(backend, scratchDataSource), resultPath], backend, url, signal, migrationFile);
  return JSON.parse(await readFile(resultPath, 'utf8')) as SchemaInspection;
}

async function generateOnScratchDatabase(
  directory: string,
  target: string,
  feature: string,
  baseline: Baseline,
  name: string,
  destinationDirectory: string,
  signal: AbortSignal,
): Promise<string | undefined> {
  const baselineFile = join(directory, 'baseline.sql');
  const containerFile = '/tmp/verseau2-baseline.sql';
  await writeFile(baselineFile, baseline.sql);
  signal.throwIfAborted();
  const postgres = await new PostgreSqlContainer(`postgres:${baseline.postgresMajor}-alpine`)
    .withPassword(randomUUID())
    .withLabels({ 'org.verseau2.migration-generator': 'true' })
    .withCopyFilesToContainer([{ source: baselineFile, target: containerFile }])
    .start()
    .catch((error: unknown) => {
      const message = error instanceof Error ? error.message : String(error);
      throw new Error(`Could not start disposable PostgreSQL ${baseline.postgresMajor}: ${message}`, { cause: error });
    });
  try {
    signal.throwIfAborted();
    const restore = await postgres.exec([
      'psql',
      '-X',
      '--set=ON_ERROR_STOP=1',
      '--single-transaction',
      '--username',
      postgres.getUsername(),
      '--dbname',
      postgres.getDatabase(),
      '--file',
      containerFile,
    ]);
    if (restore.exitCode !== 0) {
      throw new Error(`Could not restore the migration baseline:\n${restore.output}`);
    }

    const url = postgres.getConnectionUri();
    const targetSchema = await inspect(target, url, signal);
    if (targetSchema.changes.length > 0) {
      throw new Error(`The restored merge target has schema drift:\n${targetSchema.changes.join(';\n')}`);
    }

    const featureSchema = await inspect(feature, url, signal);
    let latestMigrationTimestamp = targetSchema.appliedMigrationTimestamps.at(-1) ?? 0;
    for (const timestamp of featureSchema.appliedMigrationTimestamps) {
      if (timestamp <= latestMigrationTimestamp) {
        throw new Error('Feature migrations must have distinct timestamps later than the merge target migrations.');
      }
      latestMigrationTimestamp = timestamp;
    }
    const removed = targetSchema.tables.filter((table) => !featureSchema.tables.includes(table));
    if (removed.length > 0) {
      throw new Error(
        `Managed tables or views were removed or renamed: ${removed.join(', ')}. Prepare an explicit pre-merge migration.`,
      );
    }
    if (featureSchema.changes.length === 0) {
      return;
    }

    const output = join(feature, 'generated');
    await mkdir(output);
    await runTypeOrm(
      [
        requireBackend.resolve('typeorm/cli.js'),
        'migration:generate',
        join(output, name),
        '-d',
        join(feature, scratchDataSource),
        '--pretty',
      ],
      feature,
      url,
      signal,
    );
    const files = await readdir(output);
    if (files.length !== 1 || !new RegExp(`^\\d{13}-${name}\\.ts$`).test(files[0])) {
      throw new Error('TypeORM did not write the expected migration file.');
    }
    if (Number(files[0].slice(0, 13)) <= latestMigrationTimestamp) {
      throw new Error('The generated timestamp is not later than the existing migrations. Check the system clock.');
    }
    const generated = join(output, files[0]);
    const filepath = join(destinationDirectory, files[0]);
    const config = await resolveConfig(filepath);
    await writeFile(generated, await format(await readFile(generated, 'utf8'), { ...config, filepath }));

    const verified = await inspect(feature, url, signal, generated);
    if (verified.changes.length > 0) {
      throw new Error(`The generated migration leaves schema drift:\n${verified.changes.join(';\n')}`);
    }
    return generated;
  } finally {
    await postgres.stop({ timeout: 10_000 });
  }
}

async function main(signal: AbortSignal): Promise<void> {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: { base: { type: 'string' }, help: { type: 'boolean', short: 'h' } },
  });
  const usage = 'Usage: pnpm migration:generate <PascalCaseName> [--base <local-ref>]';
  if (values.help) {
    console.log(usage);
    return;
  }
  const [name] = positionals;
  if (positionals.length !== 1 || !/^[A-Z][A-Za-z0-9]*$/.test(name)) {
    throw new Error(usage);
  }

  const root = (await run('git', ['rev-parse', '--show-toplevel'], process.cwd(), signal)).trim();
  await assertCleanInputs(root, signal);
  const targetRef = values.base ?? 'main';
  const baseRef = values.base ?? 'refs/heads/main';
  const [base, head] = await Promise.all(
    [baseRef, 'HEAD'].map(async (ref) =>
      (await run('git', ['rev-parse', '--verify', '--end-of-options', `${ref}^{commit}`], root, signal)).trim(),
    ),
  );
  await assertAncestor(
    root,
    base,
    head,
    `Update the feature branch with ${targetRef} before generating a migration.`,
    signal,
  );

  const rewrittenMigrations = await run(
    'git',
    ['diff', '--name-status', '--find-renames', '--diff-filter=a', base, head, '--', migrationsPath],
    root,
    signal,
  );
  if (rewrittenMigrations.trim()) {
    throw new Error(
      `The feature must not modify or remove merge target migration files:\n${rewrittenMigrations.trimEnd()}`,
    );
  }
  const baseline = await readBaseline(root, base, head, signal);
  console.log(`Comparing ${head} with ${targetRef} (${base}), using PostgreSQL ${baseline.postgresMajor}.`);

  const directory = await mkdtemp(join(tmpdir(), 'verseau2-migration-'));
  try {
    const target = await extractRevision(root, base, join(directory, 'target'), signal);
    const feature = await extractRevision(root, head, join(directory, 'feature'), signal);
    const destinationDirectory = join(root, migrationsPath);
    const generated = await generateOnScratchDatabase(
      directory,
      target,
      feature,
      baseline,
      name,
      destinationDirectory,
      signal,
    );
    if ((await run('git', ['rev-parse', 'HEAD'], root, signal)).trim() !== head) {
      throw new Error('HEAD changed during generation; rerun the command.');
    }
    if (!generated) {
      await assertCleanInputs(root, signal);
      console.log('No migration needed.');
      return;
    }

    await mkdir(destinationDirectory, { recursive: true });
    // Serialize the clean-input check and publication on this working tree.
    const staging = join(destinationDirectory, '.generate');
    await mkdir(staging);
    try {
      await assertCleanInputs(root, signal);
      const file = basename(generated);
      const staged = join(staging, file);
      await copyFile(generated, staged);
      signal.throwIfAborted();
      await link(staged, join(destinationDirectory, file));
      console.log(`Generated ${migrationsPath}/${file}. Review and commit it with the feature.`);
    } finally {
      await rm(staging, { recursive: true, force: true });
    }
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

const controller = new AbortController();
const interrupt = () => controller.abort(new Error('Migration generation interrupted.'));
process.once('SIGINT', interrupt);
process.once('SIGTERM', interrupt);

void main(controller.signal)
  .catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  })
  .finally(() => {
    process.removeListener('SIGINT', interrupt);
    process.removeListener('SIGTERM', interrupt);
  });
