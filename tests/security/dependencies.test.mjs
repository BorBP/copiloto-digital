import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const desktop = createRequire(new URL('../../apps/desktop/package.json', import.meta.url));
const builder = createRequire(desktop.resolve('electron-builder'));
const packager = createRequire(builder.resolve('app-builder-lib'));

for (const [name, context] of [
  ['app-builder-lib', packager],
  ['electron-universal', createRequire(packager.resolve('@electron/universal'))],
]) {
  test('security: ' + name + ' uses bounded modern minimatch preprocessing', () => {
    const { Minimatch } = context('minimatch');
    const version = context('minimatch/package.json').version;
    assert.match(version, /^11\./);
    const pattern = Array(8).fill('**/../a/b').join('/');
    const compiled = new Minimatch(pattern, { optimizationLevel: 2, braceExpandMax: 32 });
    assert.ok(
      compiled.set.length <= 32,
      'The configured expansion cap must be enforced before quadratic processing.',
    );
  });
}

test('security: legacy ASAR matcher retains its callable API and lacks the affected optimizer', () => {
  const asar = createRequire(packager.resolve('@electron/asar'));
  const matcher = asar('minimatch');
  assert.equal(typeof matcher, 'function');
  assert.equal(matcher('dist/index.html', 'dist/**/*'), true);
  assert.equal(typeof matcher.Minimatch.prototype.firstPhasePreProcess, 'undefined');
});

test('security: legacy filelist matcher also lacks the advisory preprocessing path', () => {
  const ejs = createRequire(packager.resolve('ejs'));
  const jake = createRequire(ejs.resolve('jake'));
  const filelist = createRequire(jake.resolve('filelist'));
  const matcher = filelist('minimatch');
  assert.equal(typeof matcher, 'function');
  assert.equal(matcher('dist/index.html', 'dist/**/*'), true);
  assert.equal(typeof matcher.Minimatch.prototype.firstPhasePreProcess, 'undefined');
});
