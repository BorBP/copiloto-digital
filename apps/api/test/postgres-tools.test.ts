import assert from 'node:assert/strict';
import test from 'node:test';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { access, mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import {
  assertClusterIdentity,
  assertInsideWorkspace,
  assertOwnedRecoveryDatabase,
  canonicalJson,
  databaseUrlFor,
  newRecoveryDatabase,
  parseDatabaseUrl,
  quoteRecoveryDatabase,
  runCommand,
  snapshotDigest,
  validateContainer,
  prepareOutputDirectory,
  verifyBackupFile,
  workspaceRoot,
} from '../scripts/postgres-tools.mjs';

test('backup accepts only explicit PostgreSQL database identities', () => {
  const parsed = parseDatabaseUrl('postgresql://copiloto:secret@127.0.0.1:55432/copiloto_test');
  assert.equal(parsed.username, 'copiloto');
  assert.equal(parsed.database, 'copiloto_test');
  for (const input of [
    undefined,
    '',
    'not a url',
    'https://user:secret@host/db',
    'postgresql://user:secret@host/',
    'postgresql://user:secret@host/db/other',
    'postgresql://user:secret@host/db%2Fother',
    'postgresql://user:secret@host/db;DROP_DATABASE',
    'postgresql://user:secret@host/db#fragment',
    'postgresql://-option:secret@host/db',
    'postgresql://user%0Ainjected:secret@host/db',
  ]) {
    assert.throws(() => parseDatabaseUrl(input));
  }
});

test('identity validation errors never repeat credentials or supplied URLs', () => {
  assert.throws(
    () => parseDatabaseUrl('https://private-user:very-private-password@private-host/db'),
    (error: Error) => {
      const message = (error as Error).message;
      assert.equal(message.includes('very-private-password'), false);
      assert.equal(message.includes('private-user'), false);
      assert.equal(message.includes('private-host'), false);
      return true;
    },
  );
});

test('a dump cannot proceed when URL and container identify different PostgreSQL clusters', () => {
  assert.doesNotThrow(() => assertClusterIdentity('123456789', '123456789'));
  assert.throws(() => assertClusterIdentity('123456789', '987654321'));
  assert.throws(() => assertClusterIdentity(undefined, '123456789'));
  assert.throws(() => assertClusterIdentity('123456789', '123456789\n999'));
});

test('Docker container validation rejects options, shell characters and multiple matches', () => {
  assert.equal(validateContainer('project-postgres-1'), 'project-postgres-1');
  assert.equal(validateContainer('b'.repeat(64)), 'b'.repeat(64));
  for (const input of [
    '',
    '--privileged',
    'container;whoami',
    'container && command',
    'first\nsecond',
    'with spaces',
    '../container',
  ]) {
    assert.throws(() => validateContainer(input));
  }
});

test('output containment rejects traversal, the workspace itself and sibling-prefix tricks', () => {
  const root = path.resolve('workspace-safety-test');
  const inside = path.join(root, 'tmp', 'backups', 'own.dump');
  assert.equal(assertInsideWorkspace(root, inside), inside);
  assert.throws(() => assertInsideWorkspace(root, root));
  assert.throws(() => assertInsideWorkspace(root, path.resolve(root, '..', 'outside.dump')));
  assert.throws(() => assertInsideWorkspace(root, `${root}-other${path.sep}dump`));
});

test('output preparation rejects a symlink/junction before writing through it', async (t) => {
  const temporaryParent = path.join(workspaceRoot, 'tmp');
  await mkdir(temporaryParent, { recursive: true });
  const ownRoot = await mkdtemp(path.join(temporaryParent, 'postgres-tools-safety-'));
  const outside = await mkdtemp(path.join(temporaryParent, 'postgres-tools-outside-'));
  // Both cleanup targets are unique directories returned by mkdtemp inside tmp.
  assertInsideWorkspace(temporaryParent, ownRoot);
  assertInsideWorkspace(temporaryParent, outside);
  t.after(async () => {
    await rm(ownRoot, { recursive: true });
    await rm(outside, { recursive: true });
  });
  await symlink(
    outside,
    path.join(ownRoot, 'linked'),
    process.platform === 'win32' ? 'junction' : 'dir',
  );
  await assert.rejects(prepareOutputDirectory('linked/new-output', ownRoot));
  await assert.rejects(access(path.join(outside, 'new-output')));
});

test('recovery database operations require a generated name and this run ownership', () => {
  const own = newRecoveryDatabase();
  const another = newRecoveryDatabase();
  const created = new Set([own, 'copiloto_dev']);
  assert.match(own, /^copiloto_recovery_[0-9a-f]{32}$/);
  assert.equal(assertOwnedRecoveryDatabase(own, created), own);
  assert.equal(quoteRecoveryDatabase(own, created), `"${own}"`);
  assert.throws(() => assertOwnedRecoveryDatabase(another, created));
  assert.throws(() => assertOwnedRecoveryDatabase('copiloto_dev', created));
  assert.throws(() => assertOwnedRecoveryDatabase(`${own}";DROP DATABASE postgres`, created));
  assert.throws(() => assertOwnedRecoveryDatabase(own, new Set()));
});

test('temporary database URL preserves connection settings and changes only the database', () => {
  const name = newRecoveryDatabase();
  const url = new URL(
    databaseUrlFor('postgresql://user:private@localhost:5432/test_db?sslmode=require', name),
  );
  assert.equal(url.pathname, `/${name}`);
  assert.equal(url.username, 'user');
  assert.equal(url.port, '5432');
  assert.equal(url.searchParams.get('sslmode'), 'require');
  assert.throws(() => databaseUrlFor('postgresql://user:private@localhost/test_db', 'postgres'));
});

test('snapshot SHA-256 is stable across row and property order but detects changed content', () => {
  const first = [
    { id: '2', state: { b: 2, a: 1 }, amount: 5000 },
    { id: '1', state: null, amount: 1500 },
  ];
  const reordered = [
    { amount: 1500, state: null, id: '1' },
    { amount: 5000, state: { a: 1, b: 2 }, id: '2' },
  ];
  assert.deepEqual(snapshotDigest(first), snapshotDigest(reordered));
  assert.equal(snapshotDigest(first).rowCount, 2);
  assert.notEqual(snapshotDigest(first).sha256, snapshotDigest([...first, first[0]]).sha256);
  assert.notEqual(
    snapshotDigest(first).sha256,
    snapshotDigest([{ ...first[0], amount: 1 }, first[1]]).sha256,
  );
  assert.notEqual(canonicalJson(['a', 'b']), canonicalJson(['b', 'a']));
});

test('process runner passes metacharacters as one literal argument without a shell', async () => {
  const literal = 'literal & $() ; | > should-remain-text';
  const result = await runCommand(
    process.execPath,
    ['-e', 'process.stdout.write(process.argv[1])', literal],
    { stage: 'la prueba de argumentos' },
  );
  assert.equal(result, literal);
});

test('process failure messages never expose child stderr', async () => {
  await assert.rejects(
    runCommand(
      process.execPath,
      ['-e', 'process.stderr.write("private-test-password"); process.exit(1)'],
      { stage: 'la prueba segura' },
    ),
    (error: Error) =>
      !error.message.includes('private-test-password') &&
      error.message.includes('la prueba segura'),
  );
});

test('host backup verification checks the real file, manifest and bytes before restoration', async (t) => {
  const temporaryParent = path.join(workspaceRoot, 'tmp');
  await mkdir(temporaryParent, { recursive: true });
  const root = await mkdtemp(path.join(temporaryParent, 'postgres-tools-artifact-'));
  assertInsideWorkspace(temporaryParent, root);
  t.after(() => rm(root, { recursive: true }));
  const file = path.join(root, 'backup.dump');
  const contents = Buffer.from('PGDMP-unit-test-artifact');
  await writeFile(file, contents, { flag: 'wx' });
  const manifest = {
    format: 'postgresql-custom',
    file: 'backup.dump',
    bytes: contents.length,
    sha256: createHash('sha256').update(contents).digest('hex'),
  };
  const verified = await verifyBackupFile(file, manifest, { root });
  assert.equal(verified.bytes, contents.length);
  assert.equal(verified.sha256, manifest.sha256);
  await assert.rejects(verifyBackupFile(file, { ...manifest, file: 'another.dump' }, { root }));
  await assert.rejects(
    verifyBackupFile(file, { ...manifest, bytes: manifest.bytes + 1 }, { root }),
  );
  await assert.rejects(verifyBackupFile(file, { ...manifest, sha256: '0'.repeat(64) }, { root }));
  await assert.rejects(verifyBackupFile(file, { ...manifest, sha256: 'not-a-checksum' }, { root }));
  await assert.rejects(verifyBackupFile(file, undefined, { root }));
  // Same-sized corruption must fail SHA-256 rather than merely the size check.
  const corrupted = Buffer.from(contents);
  corrupted[corrupted.length - 1] = corrupted[corrupted.length - 1]! ^ 1;
  await writeFile(file, corrupted);
  await assert.rejects(verifyBackupFile(file, manifest, { root }));
  await writeFile(file, contents.subarray(0, contents.length - 1));
  await assert.rejects(verifyBackupFile(file, manifest, { root }));
});

test('host backup verification rejects external files, directories and symlink/junction ancestors', async (t) => {
  const temporaryParent = path.join(workspaceRoot, 'tmp');
  await mkdir(temporaryParent, { recursive: true });
  const root = await mkdtemp(path.join(temporaryParent, 'postgres-tools-artifact-root-'));
  const outside = await mkdtemp(path.join(temporaryParent, 'postgres-tools-artifact-outside-'));
  assertInsideWorkspace(temporaryParent, root);
  assertInsideWorkspace(temporaryParent, outside);
  t.after(async () => {
    await rm(root, { recursive: true });
    await rm(outside, { recursive: true });
  });
  const contents = Buffer.from('PGDMP-unit-test-fixture');
  const externalFile = path.join(outside, 'backup.dump');
  await writeFile(externalFile, contents, { flag: 'wx' });
  const manifest = {
    format: 'postgresql-custom',
    file: 'backup.dump',
    bytes: contents.length,
    sha256: createHash('sha256').update(contents).digest('hex'),
  };
  await assert.rejects(verifyBackupFile(externalFile, manifest, { root }));
  const directory = path.join(root, 'directory.dump');
  await mkdir(directory);
  await assert.rejects(
    verifyBackupFile(directory, { ...manifest, file: 'directory.dump' }, { root }),
  );
  await symlink(
    outside,
    path.join(root, 'linked'),
    process.platform === 'win32' ? 'junction' : 'dir',
  );
  await assert.rejects(
    verifyBackupFile(path.join(root, 'linked', 'backup.dump'), manifest, { root }),
  );
});
