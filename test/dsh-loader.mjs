/**
 * Node v22 module loader hook for running tests against the installed DSH
 * runtime without duplicating `@deepseek-ai/*` packages inside this bundle.
 */

import { registerHooks } from 'node:module'
import { existsSync } from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

const defaultDshRoot = process.platform === 'win32'
  ? path.join(process.env.APPDATA || '', 'npm', 'node_modules', '@deepseek-ai', 'dsh')
  : path.join('/usr/local/lib/node_modules', '@deepseek-ai', 'dsh')

const dshRoot = process.env.DSH_INSTALL_DIR || defaultDshRoot
const dshPkgJson = path.join(dshRoot, 'package.json')
if (!existsSync(dshPkgJson)) {
  throw new Error(`dsh-loader: cannot locate installed @deepseek-ai/dsh at ${dshRoot}; set DSH_INSTALL_DIR`)
}

const dshAnchor = pathToFileURL(dshPkgJson).href
const pkgRoot = path.resolve(import.meta.dirname, '..')

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === '@minttttt/dsh-freehand') {
      return { url: pathToFileURL(path.join(pkgRoot, 'lib', 'index.js')).href, shortCircuit: true }
    }
    if (specifier === '@minttttt/dsh-freehand/context-control') {
      return { url: pathToFileURL(path.join(pkgRoot, 'lib', 'context-control.js')).href, shortCircuit: true }
    }
    if (specifier === '@minttttt/dsh-freehand/compaction') {
      return { url: pathToFileURL(path.join(pkgRoot, 'lib', 'compaction.js')).href, shortCircuit: true }
    }
    if (specifier === '@minttttt/dsh-freehand/persona') {
      return { url: pathToFileURL(path.join(pkgRoot, 'lib', 'persona.js')).href, shortCircuit: true }
    }
    if (specifier === '@minttttt/dsh-freehand/ptc') {
      return { url: pathToFileURL(path.join(pkgRoot, 'lib', 'ptc.js')).href, shortCircuit: true }
    }
    if (specifier === '@minttttt/dsh-freehand/settings') {
      return { url: pathToFileURL(path.join(pkgRoot, 'lib', 'settings.js')).href, shortCircuit: true }
    }
    if (specifier === '@minttttt/dsh-freehand/preset-ptc') {
      return { url: pathToFileURL(path.join(pkgRoot, 'lib', 'preset-ptc.js')).href, shortCircuit: true }
    }

    // Resolve the preset's dynamic plugin names and static imports from the same
    // host, even if an ancestor of the tarball contains older DSH packages.
    if (specifier.startsWith('@deepseek-ai/') || specifier === 'js-yaml') {
      return nextResolve(specifier, { ...context, parentURL: dshAnchor })
    }
    return nextResolve(specifier, context)
  },
})
