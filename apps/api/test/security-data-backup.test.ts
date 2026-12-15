import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import {
  link,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { copyAndPruneBackup } from '../scripts/backup-scheduled.mjs';
import { assertInsideWorkspace, workspaceRoot } from '../scripts/postgres-tools.mjs';

async function fixture(t: test.TestContext) {
  const temporary = path.join(workspaceRoot, 'tmp');
  await mkdir(temporary, { recursive: true });
  const directory = await mkdtemp(path.join(temporary, 'security-data-backup-'));
  const project = path.join(directory, 'project'),
    destination = path.join(directory, 'independent');
  await mkdir(project);
  await mkdir(destination);
  const managed = path.join(destination, 'copiloto-managed');
  await mkdir(managed);
  t.after(async () => {
    assertInsideWorkspace(await realpath(temporary), await realpath(directory));
    await rm(directory, { recursive: true });
  });
  const bytes = Buffer.from('PGDMP-synthetic-backup-security-fixture');
  const name = `copiloto_backup_2026-11-03T00-00-00-000Z_${randomUUID()}.dump`;
  const manifest = {
    format: 'postgresql-custom',
    file: name,
    bytes: bytes.length,
    sha256: createHash('sha256').update(bytes).digest('hex'),
    createdAt: '2026-11-03T00:00:00.000Z',
  };
  const artifact = {
    outputPath: path.join(project, name),
    manifestPath: path.join(project, name + '.manifest.json'),
    manifest,
  };
  await writeFile(artifact.outputPath, bytes);
  await writeFile(artifact.manifestPath, JSON.stringify(manifest));
  const old = `copiloto_backup_2020-01-01T00-00-00-000Z_${randomUUID()}.dump`;
  await writeFile(path.join(managed, old), bytes);
  await writeFile(
    path.join(managed, old + '.manifest.json'),
    JSON.stringify({ ...manifest, file: old, createdAt: '2020-01-01T00:00:00Z' }),
  );
  return { artifact, bytes, project, destination, managed, old, directory };
}

test('an altered manifest cannot be copied as a verified backup or trigger retention', async (t) => {
  const f = await fixture(t);
  await writeFile(f.artifact.manifestPath, 'SYNTHETIC_PRIVATE_SETTING=fixture-only');
  await assert.rejects(
    copyAndPruneBackup(f.artifact, { destination: f.destination, projectRoot: f.project }),
  );
  assert.deepEqual((await readdir(f.managed)).sort(), [f.old, f.old + '.manifest.json'].sort());
});

test('manifest identity must match its dump and in-memory metadata before offsite copy', async (t) => {
  const f = await fixture(t);
  await writeFile(
    f.artifact.manifestPath,
    JSON.stringify({ ...f.artifact.manifest, sha256: '0'.repeat(64) }),
  );
  await assert.rejects(
    copyAndPruneBackup(f.artifact, { destination: f.destination, projectRoot: f.project }),
  );
  const outside = path.join(f.directory, 'outside.json');
  await writeFile(outside, JSON.stringify(f.artifact.manifest));
  await assert.rejects(
    copyAndPruneBackup(
      { ...f.artifact, manifestPath: outside },
      { destination: f.destination, projectRoot: f.project },
    ),
  );
  assert.deepEqual((await readdir(f.managed)).sort(), [f.old, f.old + '.manifest.json'].sort());
});

test('a linked manifest cannot export a local private file during scheduled backup', async (t) => {
  const f = await fixture(t);
  const privateFile = path.join(f.directory, 'synthetic-private.env');
  await writeFile(privateFile, 'SYNTHETIC_SECRET=fixture-only');
  await rm(f.artifact.manifestPath);
  try {
    await symlink(privateFile, f.artifact.manifestPath, 'file');
  } catch (error) {
    if (process.platform !== 'win32' || (error as NodeJS.ErrnoException).code !== 'EPERM')
      throw error;
    // Windows may deny file symlinks without Developer Mode. A hardlink within
    // this owned fixture demonstrates the same unintended byte-copy boundary.
    await link(privateFile, f.artifact.manifestPath);
    t.diagnostic(
      'Windows fixture used a hardlink; no privilege or private file access was requested.',
    );
  }
  await assert.rejects(
    copyAndPruneBackup(f.artifact, { destination: f.destination, projectRoot: f.project }),
  );
  assert.deepEqual((await readdir(f.managed)).sort(), [f.old, f.old + '.manifest.json'].sort());
  assert.equal(await readFile(privateFile, 'utf8'), 'SYNTHETIC_SECRET=fixture-only');
});

test('unknown manifest fields cannot be exported through a verified backup pair', async (t) => {
  const f = await fixture(t);
  await writeFile(
    f.artifact.manifestPath,
    JSON.stringify({ ...f.artifact.manifest, unexpected: 'fixture-only' }),
  );
  await assert.rejects(
    copyAndPruneBackup(f.artifact, { destination: f.destination, projectRoot: f.project }),
  );
  assert.deepEqual((await readdir(f.managed)).sort(), [f.old, f.old + '.manifest.json'].sort());
});
