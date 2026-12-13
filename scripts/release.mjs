import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'

const name = '@minttttt/dsh-freehand'
const registry = 'https://registry.npmjs.org/'
const stable = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/
const readJSON = file => JSON.parse(readFileSync(file, 'utf8'))
const integrity = bytes => `sha512-${createHash('sha512').update(bytes).digest('base64')}`

export function checkTag(pkg, tag) {
  assert.equal(pkg.name, name)
  assert.match(pkg.version, stable)
  assert.equal(tag, `v${pkg.version}`, 'The Git tag must match the package version')
  assert.equal(pkg.publishConfig.registry, registry)
  assert.equal(pkg.dsh.bundle.patch, './cordis.patch.yml')
}

export function checkPublished(metadata, version, expectedIntegrity) {
  const published = metadata.versions[version]
  if (!published) return false
  assert.equal(published.name, name)
  assert.equal(published.version, version)
  assert.equal(published.dist.integrity, expectedIntegrity, `Different tarball already published as ${version}`)
  return true
}

// Keep the bilingual card and regenerate its version history from public npm data.
export function syncIndex(index, metadata, version) {
  const card = index.plugins.find(plugin => plugin.name === name)
  assert.ok(card, `Missing index entry for ${name}`)
  const versions = Object.values(metadata.versions)
    .filter(pkg => stable.test(pkg.version) && pkg.dsh?.bundle?.patch && !pkg.deprecated && !pkg.private)
    .map(pkg => {
      const publishTimestamp = Math.floor(Date.parse(metadata.time[pkg.version]) / 1000)
      assert.ok(Number.isSafeInteger(publishTimestamp), `Invalid timestamp for ${pkg.version}`)
      return {
        version: pkg.version,
        publishTimestamp,
        ...(pkg.engines?.dsh && { engines: { dsh: pkg.engines.dsh } }),
        source: { type: 'npm', registry },
      }
    })
    .sort((a, b) => b.publishTimestamp - a.publishTimestamp)
  assert.ok(versions.some(item => item.version === version), `Missing public bundle ${version}`)
  card.versions = versions
  return index
}

async function registryMetadata() {
  const response = await fetch(`${registry}${name.replace('/', '%2f')}`, {
    headers: { 'Cache-Control': 'no-cache' }, signal: AbortSignal.timeout(20_000),
  })
  if (!response.ok) throw new Error(`npm metadata lookup failed with HTTP ${response.status}`)
  return response.json()
}

async function publish(pkg) {
  const folder = process.env.RUNNER_TEMP
  const [pack] = JSON.parse(execFileSync('npm', ['pack', '--ignore-scripts', '--json', '--pack-destination', folder]))
  const file = join(folder, pack.filename)
  const digest = integrity(readFileSync(file))
  assert.equal(pack.integrity, digest)
  const before = await registryMetadata()
  if (!checkPublished(before, pkg.version, digest)) {
    const latest = before['dist-tags'].latest
    assert.ok(pkg.version.localeCompare(latest, 'en', { numeric: true }) > 0, `Refusing to replace latest ${latest} with ${pkg.version}`)
    execFileSync('npm', ['publish', file, '--ignore-scripts', '--access', 'public', '--provenance'], { stdio: 'inherit' })
  }

  // npm can accept an upload several minutes before serving the new tarball.
  for (let attempt = 0; attempt < 60; attempt++) {
    const metadata = await registryMetadata()
    if (checkPublished(metadata, pkg.version, digest)) {
      const url = new URL(metadata.versions[pkg.version].dist.tarball)
      assert.equal(url.origin, new URL(registry).origin)
      const response = await fetch(url, { signal: AbortSignal.timeout(30_000) })
      if (response.ok) {
        assert.equal(integrity(Buffer.from(await response.arrayBuffer())), digest)
        console.log(`Verified ${name}@${pkg.version} from npm (${digest})`)
        return
      }
    }
    console.log(`Waiting for npm to serve ${name}@${pkg.version} (${attempt + 1}/60)`)
    await delay(20_000)
  }
  throw new Error('npm publication is still pending. Rerun the job after the registry serves this version.')
}

if (import.meta.main) {
  const tag = process.env.RELEASE_TAG ?? process.env.GITHUB_REF_NAME
  switch (process.argv[2]) {
    case 'publish': {
      const pkg = readJSON('package.json')
      checkTag(pkg, tag)
      await publish(pkg)
      break
    }
    case 'index': {
      const version = tag.slice(1)
      assert.match(version, stable)
      const index = syncIndex(readJSON('index.json'), await registryMetadata(), version)
      writeFileSync('index.json', `${JSON.stringify(index, null, 2)}\n`)
      break
    }
    default: throw new Error('Expected publish or index')
  }
}
