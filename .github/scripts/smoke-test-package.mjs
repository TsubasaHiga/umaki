// Packs the package and verifies that every export entry can be loaded
// from Node.js with both `import` and `require`, and that functions using
// dependencies (especially ESM-only ones) work in both module systems.
// Run after `pnpm build`: node .github/scripts/smoke-test-package.mjs
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const rootDir = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../..'
)
const packageJson = JSON.parse(
  fs.readFileSync(path.join(rootDir, 'package.json'), 'utf8')
)
const toSpecifier = (key) =>
  key === '.' ? packageJson.name : `${packageJson.name}/${key.slice(2)}`
const exportEntries = Object.entries(packageJson.exports)
const blockedSpecifiers = exportEntries
  .filter(([, target]) => target === null)
  .map(([key]) => toSpecifier(key))
// The "./*" pattern is checked against every per-function file in dist/libs
const libsDir = path.join(rootDir, 'dist/libs')
const perFunctionSpecifiers = fs
  .readdirSync(libsDir, { recursive: true, encoding: 'utf8' })
  .map((file) => file.split(path.sep).join('/'))
  .filter((file) => /^[^/]+\/[^/]+\.es\.js$/.test(file))
  .map((file) => `${packageJson.name}/${file.replace(/\.es\.js$/, '')}`)
  .filter(
    (specifier) =>
      !specifier.endsWith('/index') && !blockedSpecifiers.includes(specifier)
  )
const specifiers = [
  ...exportEntries
    .filter(([key, target]) => target !== null && !key.includes('*'))
    .map(([key]) => toSpecifier(key)),
  ...perFunctionSpecifiers
]

// [label, code that throws if the result is wrong]; `m` is the root module
const CALL_CHECKS = [
  // query-string is ESM-only (#202)
  [
    'getQueryParams',
    "if (String(m.getQueryParams('a', { searchString: '?a=1,2' })) !== '1,2') throw new Error('unexpected result')"
  ],
  [
    'htmlSanitize',
    "if (m.htmlSanitize('<script>x</script><p>ok</p>') !== '<p>ok</p>') throw new Error('unexpected result')"
  ],
  [
    'changeDateStringToSpecificFormat',
    "if (m.changeDateStringToSpecificFormat('2024-01-02T03:04:05Z', 'YYYY/MM/DD HH:mm', 'Asia/Tokyo') !== '2024/01/02 12:04') throw new Error('unexpected result')"
  ]
]

const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'umaki-smoke-'))
try {
  execFileSync('pnpm', ['pack', '--pack-destination', workDir], {
    cwd: rootDir,
    stdio: 'ignore'
  })
  const tarball = fs.readdirSync(workDir).find((file) => file.endsWith('.tgz'))
  fs.writeFileSync(path.join(workDir, 'package.json'), '{"private":true}')
  // No lockfile here, so mirror minimumReleaseAge (24h) in pnpm-workspace.yaml and skip install scripts
  const before = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString()
  execFileSync(
    'npm',
    [
      'install',
      '--no-audit',
      '--no-fund',
      '--ignore-scripts',
      `--before=${before}`,
      `./${tarball}`
    ],
    { cwd: workDir, stdio: 'ignore' }
  )

  let failed = false
  const run = (label, mode, specifier, body = '', expectedError = '') => {
    const load =
      mode === 'import'
        ? `const m = await import(${JSON.stringify(specifier)})`
        : `const m = require(${JSON.stringify(specifier)})`
    const args =
      mode === 'import'
        ? ['--input-type=module', '-e', `${load}\n${body}`]
        : ['-e', `${load}\n${body}`]
    try {
      execFileSync(process.execPath, args, { cwd: workDir, stdio: 'pipe' })
      if (expectedError) {
        failed = true
        console.error(`FAIL ${mode} ${label}: loaded without ${expectedError}`)
      } else {
        console.log(`ok   ${mode} ${label}`)
      }
    } catch (error) {
      if (expectedError && error.stderr?.toString().includes(expectedError)) {
        console.log(`ok   ${mode} ${label}`)
        return
      }
      failed = true
      const stderr = error.stderr
        ?.toString()
        .split('\n')
        .find((line) => /Error/.test(line))
      console.error(`FAIL ${mode} ${label}: ${stderr}`)
    }
  }

  for (const specifier of specifiers) {
    for (const mode of ['import', 'require']) run(specifier, mode, specifier)
  }
  // Internal modules blocked with null must not be loadable
  for (const specifier of blockedSpecifiers) {
    for (const mode of ['import', 'require']) {
      run(
        `${specifier} is not exported`,
        mode,
        specifier,
        '',
        'ERR_PACKAGE_PATH_NOT_EXPORTED'
      )
    }
  }
  for (const [label, body] of CALL_CHECKS) {
    for (const mode of ['import', 'require']) {
      run(`${packageJson.name}.${label}()`, mode, packageJson.name, body)
    }
  }
  if (failed) process.exit(1)
} finally {
  fs.rmSync(workDir, { recursive: true, force: true })
}
