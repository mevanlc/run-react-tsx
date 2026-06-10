#!/usr/bin/env node
import { parseArgs } from 'node:util'
import path from 'node:path'
import fs from 'node:fs'
import os from 'node:os'
import crypto from 'node:crypto'
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'
import { spawnSync } from 'node:child_process'
import { isKnownFrontendPackage } from './known-deps.js'

const USAGE = `Usage: run-react-tsx <file.tsx> [options]

Serves a single React component file with a Vite dev server (HMR included)
and opens it in your browser. The file's default export is rendered; if there
is no default export, the module is loaded for its side effects.

Options:
  -a, --add <pkg>     Make an npm package importable by the file (repeatable).
                      Accepts a version spec: --add lodash@4 --add "zod@^3.23"
      --no-auto-deps  Do not scan the file for well-known front-end packages
                      (lucide-react, @mui/*, recharts, ...) to install
                      automatically, nor for Tailwind utility classes (which
                      auto-enable Tailwind CSS)
  -p, --port <port>   Port to listen on (default: first free port from 5173)
      --host <host>   Host to bind (e.g. 0.0.0.0 to expose on the network)
      --no-open       Do not open the browser
  -h, --help          Show this help
`

function fail(msg) {
  console.error(`run-react-tsx: ${msg}`)
  console.error(USAGE)
  process.exit(1)
}

let args
try {
  args = parseArgs({
    allowPositionals: true,
    options: {
      add: { type: 'string', short: 'a', multiple: true },
      'no-auto-deps': { type: 'boolean', default: false },
      port: { type: 'string', short: 'p' },
      host: { type: 'string' },
      open: { type: 'boolean', default: true },
      'no-open': { type: 'boolean', default: false },
      help: { type: 'boolean', short: 'h', default: false },
    },
  })
} catch (err) {
  fail(err.message)
}

if (args.values.help) {
  console.log(USAGE)
  process.exit(0)
}

const fileArg = args.positionals[0]
if (!fileArg) fail('missing <file.tsx> argument')
if (args.positionals.length > 1) fail(`unexpected extra arguments: ${args.positionals.slice(1).join(' ')}`)

const absFile = path.resolve(fileArg)
if (!fs.existsSync(absFile)) fail(`file not found: ${absFile}`)
if (!fs.statSync(absFile).isFile()) fail(`not a file: ${absFile}`)

const port = args.values.port ? Number(args.values.port) : undefined
if (args.values.port && (!Number.isInteger(port) || port < 1 || port > 65535)) {
  fail(`invalid port: ${args.values.port}`)
}
const open = args.values['no-open'] ? false : args.values.open

const root = path.dirname(absFile)
const basename = path.basename(absFile)

// Resolve react/react-dom from the target file's directory if the user's
// project has them (so their components share that copy), otherwise fall
// back to the copies bundled with this package.
function resolvePackageDir(name, fromDirs) {
  for (const dir of fromDirs) {
    try {
      const req = createRequire(path.join(dir, '_resolve_.js'))
      return path.dirname(req.resolve(`${name}/package.json`))
    } catch {
      // keep trying
    }
  }
  fail(`could not resolve ${name}`)
}

const selfRequire = createRequire(import.meta.url)
const pkgRoot = path.dirname(selfRequire.resolve('../package.json'))
const reactDir = resolvePackageDir('react', [root, pkgRoot])
const reactDomDir = resolvePackageDir('react-dom', [root, pkgRoot])

const ENTRY_URL = '/@run-react-tsx/entry'
const ENTRY_ID = '\0run-react-tsx:entry'

const entryPlugin = {
  name: 'run-react-tsx:entry',
  resolveId(id) {
    if (id === ENTRY_URL) return ENTRY_ID
  },
  load(id) {
    if (id === ENTRY_ID) return entryCode
  },
  configureServer(server) {
    // Runs after Vite's internal middlewares (appType is 'custom', so Vite
    // does not serve its own index.html).
    return () => {
      server.middlewares.use(async (req, res, next) => {
        const url = (req.url ?? '/').split('?')[0]
        if (url !== '/' && url !== '/index.html') return next()
        try {
          const html = await server.transformIndexHtml(req.originalUrl ?? '/', htmlTemplate)
          res.statusCode = 200
          res.setHeader('Content-Type', 'text/html')
          res.end(html)
        } catch (err) {
          next(err)
        }
      })
    }
  },
}

const { createServer, searchForWorkspaceRoot } = await import('vite')
const react = (await import('@vitejs/plugin-react')).default

// Keep Vite's dep-optimizer cache out of the target directory so we never
// drop a .vite/ or node_modules/ next to the user's file.
const cacheDir = path.join(
  os.tmpdir(),
  'run-react-tsx',
  crypto.createHash('sha256').update(root).digest('hex').slice(0, 16),
)

// --add <pkg>: install requested packages into the cache dir and alias them
// into Vite's resolver, so the target file can import them without having a
// node_modules of its own.
const extraDeps = {}
for (const spec of args.values.add ?? []) {
  // Split off a version spec; the '@' of a scope ('@scope/pkg') is at index 0.
  const at = spec.lastIndexOf('@')
  const name = at > 0 ? spec.slice(0, at) : spec
  const version = at > 0 ? spec.slice(at + 1) : 'latest'
  if (!name) fail(`invalid --add package spec: ${spec}`)
  extraDeps[name] = version
}

// Auto-deps: scan the target file's import specifiers for well-known
// front-end packages and treat them as implicit --add entries. Regex-based
// and intentionally not exhaustive — it covers common import constructions.
function scanModuleSpecifiers(source) {
  const specs = new Set()
  const patterns = [
    /\bimport\s+[^'";]*?\bfrom\s*['"]([^'"\n]+)['"]/g, // import X / { a, b } from 'pkg'
    /\bexport\s+[^'";]*?\bfrom\s*['"]([^'"\n]+)['"]/g, // export { a } from 'pkg'
    /\bimport\s*['"]([^'"\n]+)['"]/g, //                  import 'pkg' (side effects)
    /\bimport\s*\(\s*['"]([^'"\n]+)['"]\s*\)/g, //        import('pkg')
    /\brequire\s*\(\s*['"]([^'"\n]+)['"]\s*\)/g,
  ]
  for (const re of patterns) {
    for (const m of source.matchAll(re)) specs.add(m[1])
  }
  return specs
}

function packageNameOf(specifier) {
  if (/^[./]|^node:|^https?:/.test(specifier)) return null
  const parts = specifier.split('/')
  if (specifier.startsWith('@')) {
    return parts.length >= 2 ? `${parts[0]}/${parts[1]}` : null
  }
  return parts[0]
}

function resolvableFrom(dir, name) {
  for (let cur = dir; ; cur = path.dirname(cur)) {
    if (fs.existsSync(path.join(cur, 'node_modules', name, 'package.json'))) return true
    if (path.dirname(cur) === cur) return false
  }
}

// Best-effort Tailwind detection: look for distinctive utility-class tokens.
// Bare `flex`/`grid` are deliberately not matched (too common in inline
// styles); two or more unique hits counts as "uses Tailwind".
const TAILWIND_PATTERNS = [
  // spacing/sizing scale: px-4, mt-2, gap-3, w-64, h-full, size-5, ...
  /\b(?:px|py|pt|pb|pl|pr|mx|my|mt|mb|ml|mr|gap|space-x|space-y|inset|w|h|size|p|m)-(?:\d+(?:\.\d+)?|px|full|screen|auto|fit|min|max)\b/g,
  // color scale: bg-blue-500, text-gray-700, border-red-300, ...
  /\b(?:bg|text|border|ring|fill|stroke|from|via|to|divide|outline|decoration|accent|caret|shadow)-[a-z]+-(?:50|[1-9]50|[1-9]00)\b/g,
  // variant prefixes: hover:..., md:..., dark:...
  /\b(?:sm|md|lg|xl|2xl|hover|focus|focus-visible|active|disabled|dark|group-hover|peer-checked|first|last|odd|even):[a-z[]/g,
  // distinctive standalone utilities
  /\b(?:inline-flex|items-(?:center|start|end|baseline|stretch)|justify-(?:center|between|around|evenly|start|end)|flex-(?:col|row|wrap|1|auto|none)|grid-cols-\d+|font-(?:thin|extralight|light|medium|semibold|bold|extrabold|black|mono|sans|serif)|text-(?:xs|sm|base|lg|[2-9]?xl|center|left|right)|rounded(?:-(?:sm|md|lg|xl|2xl|3xl|full|none))?|shadow(?:-(?:sm|md|lg|xl|2xl|inner|none))?|tracking-(?:tight|tighter|wide|wider|widest)|leading-(?:none|tight|snug|normal|relaxed|loose|\d+)|min-h-screen|max-w-(?:xs|sm|md|lg|xl|[2-7]xl|full|prose)|animate-(?:spin|ping|pulse|bounce)|transition(?:-(?:all|colors|opacity|shadow|transform))?|backdrop-blur(?:-\w+)?|truncate|antialiased|sr-only)\b/g,
]

function detectsTailwindClasses(source) {
  const hits = new Set()
  for (const re of TAILWIND_PATTERNS) {
    for (const m of source.matchAll(re)) {
      hits.add(m[0])
      if (hits.size >= 2) return true
    }
  }
  return false
}

let useTailwind = false
if (!args.values['no-auto-deps']) {
  const source = fs.readFileSync(absFile, 'utf8')
  const autoDetected = []
  for (const spec of scanModuleSpecifiers(source)) {
    const name = packageNameOf(spec)
    if (!name || name === 'react' || name === 'react-dom') continue
    if (name in extraDeps) continue // explicit --add wins (may pin a version)
    if (!isKnownFrontendPackage(name)) continue
    if (resolvableFrom(root, name)) continue // already installed near the file
    extraDeps[name] = 'latest'
    autoDetected.push(name)
  }
  if (autoDetected.length > 0) {
    console.log(
      `run-react-tsx: auto-deps: ${autoDetected.sort().join(', ')} (disable with --no-auto-deps)`,
    )
  }
  useTailwind = detectsTailwindClasses(source)
  if (useTailwind) {
    console.log(
      'run-react-tsx: auto-deps: Tailwind classes detected, enabling Tailwind CSS (disable with --no-auto-deps)',
    )
  }
}

// Everything npm-installed into the cache: --add / auto-deps packages plus,
// when Tailwind is enabled, its tooling (which is not aliased into the
// browser module graph — the Vite plugin and CSS entry consume it instead).
const shimDeps = { ...extraDeps }
if (useTailwind) {
  shimDeps['tailwindcss'] = 'latest'
  shimDeps['@tailwindcss/vite'] = 'latest'
}

const extraDepNames = Object.keys(extraDeps)
const shimDepNames = Object.keys(shimDeps)
if (shimDepNames.length > 0) {
  fs.mkdirSync(cacheDir, { recursive: true })
  const shimPkgPath = path.join(cacheDir, 'package.json')
  let needInstall = true
  try {
    const existing = JSON.parse(fs.readFileSync(shimPkgPath, 'utf8'))
    needInstall =
      JSON.stringify(existing.dependencies ?? {}) !== JSON.stringify(shimDeps) ||
      !fs.existsSync(path.join(cacheDir, 'node_modules'))
  } catch {
    // no usable previous install
  }
  if (needInstall) {
    fs.writeFileSync(
      shimPkgPath,
      JSON.stringify({ name: 'run-react-tsx-deps', private: true, dependencies: shimDeps }, null, 2),
    )
    console.log(`run-react-tsx: installing ${shimDepNames.join(', ')} ...`)
    const result = spawnSync('npm', ['install', '--no-audit', '--no-fund'], {
      cwd: cacheDir,
      stdio: 'inherit',
      shell: process.platform === 'win32',
    })
    if (result.status !== 0) fail('npm install of dependencies failed')
  }
}

// Listed before the react/react-dom aliases so `--add react@<version>` can
// override the bundled copy.
const extraAliases = extraDepNames.map((name) => ({
  find: name,
  replacement: path.join(cacheDir, 'node_modules', name),
}))

// Import a package's entry point from the cache dir's node_modules, handling
// both ESM and CJS shapes without relying on a "require" exports condition.
async function importFromCache(name) {
  const dir = path.join(cacheDir, 'node_modules', ...name.split('/'))
  const pkg = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'))
  const pickEntry = (e) => {
    if (typeof e === 'string') return e
    if (e == null) return undefined
    return pickEntry(e.import) ?? pickEntry(e.default) ?? pickEntry(e.require)
  }
  const entry = pickEntry(pkg.exports?.['.']) ?? pkg.module ?? pkg.main ?? 'index.js'
  const mod = await import(pathToFileURL(path.join(dir, entry)).href)
  return typeof mod.default === 'function' ? mod.default : (mod.default?.default ?? mod.default)
}

// Tailwind: a real CSS entry file is written into the cache dir so that
// `@import "tailwindcss"` resolves against the cache's node_modules, and the
// Vite plugin is loaded from there too. @source points the class scanner at
// the target file's directory.
let tailwindPlugin = null
let tailwindCssImport = ''
if (useTailwind) {
  const cssPath = path.join(cacheDir, 'run-react-tsx-tailwind.css')
  const sourceDir = path.relative(cacheDir, root).split(path.sep).join('/')
  fs.writeFileSync(cssPath, `@import "tailwindcss";\n@source ${JSON.stringify(sourceDir)};\n`)
  const cssUrl = '/@fs/' + cssPath.split(path.sep).join('/').replace(/^\//, '')
  tailwindCssImport = `import ${JSON.stringify(cssUrl)}\n`
  const tailwindcss = await importFromCache('@tailwindcss/vite')
  tailwindPlugin = tailwindcss()
}

const entryCode = `${tailwindCssImport}
import { createRoot } from 'react-dom/client'
import { createElement, StrictMode } from 'react'
import * as mod from ${JSON.stringify('/' + basename)}

const App = mod.default
const rootEl = document.getElementById('root')
if (typeof App === 'function' || (App !== null && typeof App === 'object')) {
  createRoot(rootEl).render(createElement(StrictMode, null, createElement(App)))
} else if (App !== undefined) {
  rootEl.innerHTML = '<pre style="color:#b00;padding:1em">run-react-tsx: the default export of ' +
    ${JSON.stringify(basename)} + ' is not a React component (got ' + typeof App + ')</pre>'
}
// No default export: the module was imported above and may render itself.
`

const htmlTemplate = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>${basename}</title>
  </head>
  <body>
    <div id="root"></div>
    <script type="module" src="${ENTRY_URL}"></script>
  </body>
</html>
`

const server = await createServer({
  configFile: false,
  root,
  cacheDir,
  appType: 'custom',
  plugins: [tailwindPlugin, react(), entryPlugin].filter(Boolean),
  resolve: {
    // Order matters: 'react-dom' must precede 'react' so the prefix match
    // picks the right package.
    alias: [
      ...extraAliases,
      { find: 'react-dom', replacement: reactDomDir },
      { find: 'react', replacement: reactDir },
    ],
    dedupe: ['react', 'react-dom'],
  },
  optimizeDeps: {
    include: [
      'react',
      'react-dom/client',
      'react/jsx-runtime',
      'react/jsx-dev-runtime',
      ...extraDepNames,
    ],
  },
  server: {
    port,
    strictPort: Boolean(port),
    host: args.values.host,
    open: open ? '/' : false,
    fs: {
      allow: [searchForWorkspaceRoot(root), root, pkgRoot, cacheDir],
    },
  },
})

await server.listen()
console.log(`\n  run-react-tsx serving ${absFile}\n`)
server.printUrls()
server.bindCLIShortcuts({ print: true })
