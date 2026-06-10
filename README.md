# run-react-tsx

Run a single React `.tsx` file in the browser — no project setup, no config.

```sh
npx run-react-tsx <filename.tsx>
```

Made for running AI-generated components — Claude artifacts, v0, ChatGPT
canvas — without scaffolding a project around them. Download the file, run it:
the usual suspects (`lucide-react`, `recharts`, shadcn companions, Tailwind
classes) are detected and wired up automatically, and nothing is written next
to your file.

This starts a Vite dev server and opens your browser at it. The file's
**default export** is rendered into the page as a React component, with hot
module replacement (React Fast Refresh): edit the file, save, and the page
updates in place.

## Example

```tsx
// hello.tsx
import { useState } from 'react'

export default function Hello() {
  const [count, setCount] = useState(0)
  return <button onClick={() => setCount((c) => c + 1)}>Clicked {count} times</button>
}
```

```sh
npx run-react-tsx hello.tsx
```

## Options

| Option | Description |
| --- | --- |
| `-a, --add <pkg>` | Make an npm package importable by the file (repeatable). Version specs work: `--add lodash@4 --add "zod@^3.23"` |
| `--no-auto-deps` | Don't auto-install well-known front-end packages found in the file's imports |
| `-p, --port <port>` | Port to listen on (default: first free port from 5173) |
| `--host <host>` | Host to bind, e.g. `0.0.0.0` to expose on your network |
| `--no-open` | Don't open the browser |
| `-h, --help` | Show help |

## Extra dependencies

### Auto-deps (default)

The target file's imports are scanned (regex, top-level constructions) for
well-known front-end packages — icon sets (`lucide-react`, `react-icons`,
`@heroicons/react`, ...), UI libraries (`@mui/*`, `@radix-ui/*`, `antd`,
`@mantine/*`, ...), and common ecosystem libs (`@tanstack/*`, `framer-motion`,
`react-hook-form`, `recharts`, `zustand`, `clsx`, ...). Matches are installed
automatically, so most single-file components just run:

```sh
npx run-react-tsx dashboard.tsx   # imports of lucide-react etc. just work
```

The allowlist lives in `bin/known-deps.js`. Packages already resolvable from
the file's own directory are never auto-installed (your project's copies win),
and only the target file is scanned — not its relative imports. Disable the
whole mechanism with `--no-auto-deps`.

### Tailwind CSS (auto-detected)

If the file contains Tailwind-looking utility classes (`px-4`, `bg-blue-500`,
`hover:...`, ...), Tailwind CSS v4 is enabled automatically: it's installed
into the same cache, the Vite plugin is wired in, and the compiled stylesheet
(including preflight) is injected. Detection is best-effort — two or more
distinctive utility tokens trigger it. `--no-auto-deps` turns this off along
with import scanning.

```sh
npx run-react-tsx examples/tailwind-card.tsx   # just works, fully styled
```

### `--add` (explicit)

```sh
npx run-react-tsx chart.tsx --add some-obscure-pkg --add "d3@^7"
```

Use `--add` for packages the scan doesn't know, or to pin versions — an
explicit `--add pkg@version` takes precedence over auto-detection.
`--add react@18 --add react-dom@18` overrides the bundled React version.

Either way, packages are installed once into a per-directory cache (under the
OS temp dir, never next to your file). Repeat runs with the same dependency
set reuse the cached install.

## Notes

- `.jsx`, `.ts`, and `.js` files work too.
- TypeScript is transpiled (not type-checked) by Vite/esbuild.
- React and ReactDOM ship with this package, so the target file needs no
  `node_modules`. If a `node_modules` with `react` is resolvable from the
  file's directory, that copy is used instead.
- Relative imports from the target file work as usual, so a small multi-file
  component can be run by pointing at its root file.
- If the file has no default export, it is simply loaded for its side effects
  (a `<div id="root">` is available if it wants to render itself).

## Development

```sh
npm install
node bin/cli.js examples/hello.tsx
```
