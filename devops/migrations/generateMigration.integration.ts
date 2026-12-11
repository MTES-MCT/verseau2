import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { test, type TestContext } from 'node:test';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const realRoot = resolve(__dirname, '../..');
const backendPath = 'apps/back';
const baselinePath = 'devops/migrations/baseline';
const migrationsPath = `${backendPath}/src/infra/migrations`;
const targetMigration = '1700000000000-AddActive.ts';
const featureMigration = '1700000000001-AddDescription.ts';
const generator = join(__dirname, 'generateMigration.ts');
const requireBackend = createRequire(join(realRoot, backendPath, 'package.json'));
const dataSourcePath = `${backendPath}/src/infra/database/migrationDatasource.ts`;

const entity = `
import { Column, Entity, PrimaryColumn } from 'typeorm';
import { descriptionType } from '@lib/schema';

@Entity('sample')
export class Sample {
  @PrimaryColumn('integer', { primaryKeyConstraintName: 'sample_pk' })
  id!: number;

  @Column('boolean', { nullable: true })
  active?: boolean;
}

@Entity('external', { schema: 'roseau', synchronize: false })
export class External {
  @PrimaryColumn('integer')
  id!: number;
}
`;

async function fixture(
  t: TestContext,
  options: { drift?: boolean; existingRow?: boolean; missingBaseline?: boolean; bootstrap?: boolean } = {},
) {
  const root = await mkdtemp(join(tmpdir(), 'verseau2-migration-test-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const git = async (...args: string[]) => (await execFileAsync('git', args, { cwd: root })).stdout.trim();

  async function write(path: string, value: string) {
    const destination = join(root, path);
    await mkdir(dirname(destination), { recursive: true });
    await writeFile(destination, value);
  }

  await git('init', '--quiet', '--initial-branch=main');
  await git('config', 'user.name', 'Verseau2 migration test');
  await git('config', 'user.email', 'migration-test@example.invalid');
  await git('config', 'commit.gpgSign', 'false');
  await write('.gitignore', 'node_modules/\n');
  await write(`${backendPath}/package.json`, '{"name":"back"}\n');
  await write(
    `${backendPath}/tsconfig.json`,
    JSON.stringify({
      compilerOptions: {
        target: 'ES2023',
        module: 'NodeNext',
        rootDir: '../..',
        experimentalDecorators: true,
        emitDecoratorMetadata: true,
        paths: { '@lib/schema': ['../../packages/schema/src/index.ts'] },
      },
    }),
  );
  await write(dataSourcePath, await readFile(join(realRoot, dataSourcePath), 'utf8'));
  await write('packages/schema/src/index.ts', "export const descriptionType = 'text';\n");
  await write(`${backendPath}/src/sample.entity.ts`, entity);
  await symlink(join(realRoot, 'node_modules'), join(root, 'node_modules'), 'dir');
  await symlink(join(realRoot, backendPath, 'node_modules'), join(root, backendPath, 'node_modules'), 'dir');
  await git('add', '.');
  await git('commit', '--quiet', '-m', 'Initial schema');
  const sourceRevision = await git('rev-parse', 'HEAD');

  if (!options.missingBaseline && !options.bootstrap) {
    const drift = options.drift ? ', unexpected integer NOT NULL DEFAULT 1' : '';
    await write(
      `${baselinePath}/schema.sql`,
      `CREATE TABLE sample (id integer NOT NULL, CONSTRAINT sample_pk PRIMARY KEY (id)${drift});\n`,
    );
    await write(`${baselinePath}/manifest.json`, JSON.stringify({ sourceRevision, postgresMajor: 16 }));
  }
  if (!options.bootstrap) {
    await write(
      `${migrationsPath}/${targetMigration}`,
      `
import type { MigrationInterface, QueryRunner } from 'typeorm';
export class AddActive1700000000000 implements MigrationInterface {
  async up(queryRunner: QueryRunner) {
    await queryRunner.query('ALTER TABLE sample ADD COLUMN active boolean');
    ${options.existingRow ? "await queryRunner.query('INSERT INTO sample (id) VALUES (1)');" : ''}
  }
  async down(queryRunner: QueryRunner) {
    await queryRunner.query('ALTER TABLE sample DROP COLUMN active');
  }
}
`,
    );
    await git('add', '.');
    await git('commit', '--quiet', '-m', 'Add target migration');
  }
  await git('switch', '--quiet', '--create', 'feature');

  async function changeEntity(content: string) {
    await write(`${backendPath}/src/sample.entity.ts`, content);
    await git('add', `${backendPath}/src/sample.entity.ts`);
    await git('commit', '--quiet', '-m', 'Update the entity');
  }

  async function generate(base: string | null = 'main') {
    const args = ['-r', requireBackend.resolve('ts-node/register/transpile-only'), generator, 'AddDescription'];
    if (base !== null) {
      args.push('--base', base);
    }
    return execFileAsync(process.execPath, args, {
      cwd: root,
      env: {
        ...process.env,
        TS_NODE_PROJECT: join(__dirname, 'tsconfig.json'),
        DATABASE_URL: 'postgresql://unused@127.0.0.1:1/unused',
      },
      timeout: 90_000,
    });
  }

  return { root, changeEntity, generate, git, write, migrations: () => readdir(join(root, migrationsPath)) };
}

function description(nullable: boolean): string {
  return entity.replace(
    '  active?: boolean;',
    `  active?: boolean;\n\n  @Column(descriptionType, { nullable: ${String(nullable)} })\n  description?: string;`,
  );
}

test('generates and verifies only the feature diff after replaying target migrations', async (t) => {
  const repo = await fixture(t);
  await repo.changeEntity(description(true));
  await repo.write('local-notes.md', 'Untracked notes should not block generation.');

  const { stdout } = await repo.generate();
  assert.match(stdout, /Generated .*AddDescription\.ts/);
  const generated = (await repo.migrations()).filter((file) => file !== targetMigration);
  assert.equal(generated.length, 1);
  const migration = await readFile(join(repo.root, migrationsPath, generated[0]), 'utf8');
  assert.match(migration, /ADD "description" text/);
  assert.doesNotMatch(migration, /"active"|roseau|CREATE TABLE/);
  assert.equal(await repo.git('diff', '--cached', '--name-only'), '');

  await repo.git('add', migrationsPath);
  await repo.git('commit', '--quiet', '-m', 'Add the reviewed migration');
  const { stdout: repeated } = await repo.generate();
  assert.match(repeated, /No migration needed\./);
  assert.equal((await repo.migrations()).length, 2);
});

test('generates only the remaining diff after a committed feature migration', async (t) => {
  const repo = await fixture(t);
  await repo.write(
    `${migrationsPath}/${featureMigration}`,
    `
import type { MigrationInterface, QueryRunner } from 'typeorm';
export class AddDescription1700000000001 implements MigrationInterface {
  async up(queryRunner: QueryRunner) {
    await queryRunner.query('ALTER TABLE sample ADD COLUMN description text');
  }
  async down(queryRunner: QueryRunner) {
    await queryRunner.query('ALTER TABLE sample DROP COLUMN description');
  }
}
`,
  );
  await repo.git('add', migrationsPath);
  await repo.git('commit', '--quiet', '-m', 'Add feature migration');
  await repo.changeEntity(
    description(true).replace(
      '  description?: string;',
      "  description?: string;\n\n  @Column('text', { nullable: true })\n  note?: string;",
    ),
  );

  await repo.generate();
  const generated = (await repo.migrations()).filter((file) => ![targetMigration, featureMigration].includes(file));
  assert.equal(generated.length, 1);
  const migration = await readFile(join(repo.root, migrationsPath, generated[0]), 'utf8');
  assert.match(migration, /ADD "note" text/);
  assert.doesNotMatch(migration, /"description"|"active"/);
  assert.ok(generated[0] > featureMigration);
});

test('rejects edits to a merge target migration', async (t) => {
  const repo = await fixture(t);
  const path = `${migrationsPath}/${targetMigration}`;
  const contents = await readFile(join(repo.root, path), 'utf8');
  await repo.write(path, `${contents}\n// Edited by the feature.\n`);
  await repo.git('add', path);
  await repo.git('commit', '--quiet', '-m', 'Edit the target migration');
  await assert.rejects(repo.generate(), { stderr: /must not modify or remove merge target migration files/ });
  assert.deepEqual(await repo.migrations(), [targetMigration]);
});

test('accepts a bootstrap baseline pinned to the exact target without migrations', async (t) => {
  const repo = await fixture(t, { bootstrap: true });
  await repo.write(
    `${baselinePath}/schema.sql`,
    'CREATE TABLE sample (id integer NOT NULL, active boolean, CONSTRAINT sample_pk PRIMARY KEY (id));\n',
  );
  const manifest = `${baselinePath}/manifest.json`;
  await repo.write(manifest, JSON.stringify({ sourceRevision: '0'.repeat(40), postgresMajor: 16 }));
  await repo.git('add', baselinePath);
  await repo.git('commit', '--quiet', '-m', 'Add unpinned baseline');
  await assert.rejects(repo.generate(null), { stderr: /must describe the exact merge target revision/ });

  await repo.write(
    manifest,
    JSON.stringify({ sourceRevision: await repo.git('rev-parse', 'main'), postgresMajor: 16 }),
  );
  await repo.git('add', manifest);
  await repo.git('commit', '--quiet', '-m', 'Pin the baseline to main');
  await repo.changeEntity(description(true));
  const { stdout } = await repo.generate(null);
  assert.match(stdout, /Generated .*AddDescription\.ts/);
  assert.equal((await repo.migrations()).length, 1);
});

test('defaults to local main without a remote and reports a schema no-op', async (t) => {
  const repo = await fixture(t);
  const { stdout } = await repo.generate(null);
  assert.match(stdout, /with main \(/);
  assert.match(stdout, /No migration needed\./);
  assert.deepEqual(await repo.migrations(), [targetMigration]);
});

test('rejects a removed table that the TypeORM diff would miss', async (t) => {
  const repo = await fixture(t);
  await repo.changeEntity(entity.replace(/@Entity\('sample'\)[\s\S]*?(?=@Entity\('external')/, ''));
  await assert.rejects(repo.generate(), { stderr: /Managed tables or views were removed or renamed: public\.sample/ });
  assert.deepEqual(await repo.migrations(), [targetMigration]);
});

test('rejects drift in the restored target instead of generating a repair', async (t) => {
  const repo = await fixture(t, { drift: true });
  await repo.changeEntity(description(true));
  await assert.rejects(repo.generate(), { stderr: /The restored merge target has schema drift/ });
  assert.deepEqual(await repo.migrations(), [targetMigration]);
});

test('rejects a missing baseline and dirty schema inputs before starting PostgreSQL', async (t) => {
  const repo = await fixture(t, { missingBaseline: true });
  await assert.rejects(repo.generate(), { stderr: /The merge target needs a reviewed baseline/ });
  await repo.write(`${backendPath}/src/sample.entity.ts`, description(true));
  await assert.rejects(repo.generate(), { stderr: /Commit the schema inputs before generating a migration/ });
  assert.deepEqual(await repo.migrations(), [targetMigration]);
});

test('cleans up PostgreSQL and publishes nothing when applying the generated migration fails', async (t) => {
  const repo = await fixture(t, { existingRow: true });
  await repo.changeEntity(description(false));
  const listContainers = async () =>
    (
      await execFileAsync('docker', ['ps', '-aq', '--filter', 'label=org.verseau2.migration-generator=true'])
    ).stdout.trim();
  const before = await listContainers();
  await assert.rejects(repo.generate(), { stderr: /column "description" of relation "sample" contains null values/ });
  assert.deepEqual(await repo.migrations(), [targetMigration]);
  assert.equal(await listContainers(), before);
});
