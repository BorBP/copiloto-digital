import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { copyAndPruneBackup } from '../scripts/backup-scheduled.mjs';
import { workspaceRoot } from '../scripts/postgres-tools.mjs';

test('scheduled copy verifies bytes and retention removes only valid managed pairs', async () => {
  const temporary = path.join(workspaceRoot, 'tmp');
  await mkdir(temporary, { recursive: true });
  const directory = await mkdtemp(path.join(temporary, 'backup-copy-test-'));
  const project = path.join(directory, 'project');
  const destination = path.join(directory, 'offsite');
  await mkdir(project);
  await mkdir(destination);
  const bytes = Buffer.from('synthetic-copy-check');
  const file = `copiloto_backup_2026-11-02T00-00-00-000Z_${randomUUID()}.dump`;
  const manifest = {
    format: 'postgresql-custom',
    file,
    bytes: bytes.length,
    createdAt: new Date().toISOString(),
    sha256: createHash('sha256').update(bytes).digest('hex'),
  };
  const artifact = {
    outputPath: path.join(project, file),
    manifestPath: path.join(project, `${file}.manifest.json`),
    manifest,
  };
  try {
    await writeFile(artifact.outputPath, bytes);
    await writeFile(artifact.manifestPath, JSON.stringify(manifest));
    const managed = path.join(destination, 'copiloto-managed');
    await mkdir(managed);
    const old = `copiloto_backup_2020-01-01T00-00-00-000Z_${randomUUID()}.dump`;
    await writeFile(path.join(managed, old), bytes);
    await writeFile(
      path.join(managed, `${old}.manifest.json`),
      JSON.stringify({ ...manifest, file: old, createdAt: '2020-01-01T00:00:00.000Z' }),
    );
    await writeFile(path.join(managed, 'foreign.dump'), bytes);
    const result = await copyAndPruneBackup(artifact, {
      destination,
      projectRoot: project,
      retentionDays: 14,
    });
    assert.equal(result.copiedAndVerified, true);
    assert.equal(result.removedPairs, 1);
    assert.deepEqual(await readFile(path.join(managed, file)), bytes);
    assert.deepEqual(
      (await readdir(managed)).sort(),
      [file, `${file}.manifest.json`, 'foreign.dump'].sort(),
    );
    await assert.rejects(
      copyAndPruneBackup(artifact, { destination: project, projectRoot: project }),
    );
    await assert.rejects(
      copyAndPruneBackup(artifact, { destination: directory, projectRoot: project }),
    );
  } finally {
    assert.equal(path.dirname(directory), temporary);
    await rm(directory, { recursive: true, force: true });
  }
});
