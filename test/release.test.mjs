import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { checkPublished, checkTag, syncIndex } from '../scripts/release.mjs'

const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url)))
const { name } = pkg

test('release tags must match the stable version of the Freehand bundle', () => {
  checkTag(pkg, `v${pkg.version}`)
  assert.throws(() => checkTag(pkg, 'v99.99.99'))
  assert.throws(() => checkTag({ ...pkg, version: '1.0.0-rc.1' }, 'v1.0.0-rc.1'))
  assert.throws(() => checkTag({ ...pkg, name: 'other' }, `v${pkg.version}`))
})

test('a release retry accepts only the original tarball', () => {
  const published = { name, version: '1.0.0', dist: { integrity: 'sha512-original' } }
  const metadata = { versions: { '1.0.0': published } }
  assert.equal(checkPublished(metadata, '1.0.1', 'sha512-new'), false)
  assert.equal(checkPublished(metadata, '1.0.0', 'sha512-original'), true)
  assert.throws(() => checkPublished(metadata, '1.0.0', 'sha512-new'), /Different tarball/)
})

test('Discover retains stable public bundles and their original DSH requirements', () => {
  const index = { plugins: [{ name, title: { en: 'Freehand', zh: '预设' }, versions: [] }] }
  const bundle = { name, dsh: pkg.dsh }
  const metadata = {
    versions: {
      '0.0.0-stage': { version: '0.0.0-stage' },
      '1.0.0': { ...bundle, version: '1.0.0', engines: { dsh: '<0.3.0' } },
      '1.0.1': { ...bundle, version: '1.0.1', deprecated: 'withdrawn' },
      '1.0.2': { ...bundle, version: '1.0.2', private: true },
      '1.0.3': { name, version: '1.0.3' },
      '2.0.0-rc.1': { ...bundle, version: '2.0.0-rc.1' },
      '2.0.0': { ...bundle, version: '2.0.0', engines: { dsh: '>=0.3.0' } },
    },
    time: { '1.0.0': '2026-12-11T08:05:49.776Z', '2.0.0': '2026-12-12T11:48:53.028Z' },
  }
  const result = syncIndex(index, metadata, '2.0.0')
  assert.deepEqual(result.plugins[0].versions.map(v => [v.version, v.publishTimestamp, v.engines.dsh, v.source.type]), [
    ['2.0.0', 1797076133, '>=0.3.0', 'npm'],
    ['1.0.0', 1796976349, '<0.3.0', 'npm'],
  ])
  assert.equal(result.plugins[0].title.zh, '预设')
  assert.deepEqual(syncIndex(structuredClone(result), metadata, '2.0.0'), result)
  assert.throws(() => syncIndex(index, metadata, '2.0.1'), /Missing public bundle/)
})
