import * as fs from 'node:fs'
import * as path from 'node:path'
import packageJson from '../../package.json' with { type: 'json' }

const libsDir = path.resolve(import.meta.dirname)
const exportsMap: Record<string, unknown> = packageJson.exports

describe('package.json exports', () => {
  // The "./*" pattern would otherwise expose internal modules as public API
  it('blocks every internal (_-prefixed) module from the per-function subpaths', () => {
    const internalSubpaths = fs
      .readdirSync(libsDir, { recursive: true, encoding: 'utf8' })
      .map((file) => file.split(path.sep).join('/'))
      .filter(
        (file) => /^[^/]+\/_[^/]+\.ts$/.test(file) && !file.endsWith('.test.ts')
      )
      .map((file) => `./${file.replace(/\.ts$/, '')}`)

    expect(internalSubpaths.length).toBeGreaterThan(0)
    for (const subpath of internalSubpaths) {
      expect(exportsMap[subpath], subpath).toBeNull()
    }
  })

  it('maps per-function subpaths to dist/libs', () => {
    expect(exportsMap['./*']).toEqual({
      import: { types: './dist/libs/*.d.mts', default: './dist/libs/*.es.js' },
      require: { types: './dist/libs/*.d.cts', default: './dist/libs/*.cjs' }
    })
  })
})
