import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { parse as parseToml } from 'smol-toml';
import { parse as parseYaml } from 'yaml';

/**
 * The ecosystem map behind the terminal's Commands list and Preview's "Run the app" (#2645).
 *
 * Every entry names the files it reads and derives commands ONLY from what those files say — a
 * script table, a task list, a wrapper script, a framework entry point. Nothing here invents a
 * command a project did not define: no file, no suggestion. The runner comes from the project too
 * (`packageManager`, the lockfile, `mvnw`/`gradlew`), never from a guess about what is installed.
 */

export interface DiscoveredCommand {
  /** What would be typed into a shell, verbatim. */
  command: string;
  /** The file it came from, relative to the worktree — shown beside it. */
  source: string;
  /** The script's own text, when the source records one. */
  detail?: string;
  /** Starts the app (a dev server, `serve`, a framework's run command) — Preview suggests these. */
  start?: true;
}

/** A read-only view of a worktree's root. Never throws. */
export interface ProjectFiles {
  readonly names: ReadonlySet<string>;
  read(path: string): Promise<string | null>;
  list(path: string): Promise<string[]>;
}

export interface Ecosystem {
  id: string;
  /** The files this entry reads — documentation, and what the map table in the docs lists. */
  files: readonly string[];
  discover(project: ProjectFiles): Promise<DiscoveredCommand[]>;
  /** Installs dependencies the worktree keeps in-tree, when they are missing. */
  install?(project: ProjectFiles): Promise<string | null>;
}

/** A generated manifest can carry a hundred scripts, and a picker that long is not a picker. */
export const PER_SOURCE_LIMIT = 40;

/** Script/task names that start an app, best first — shared with the cockpit's suggestion. */
export const START_NAMES = ['dev', 'start', 'serve', 'preview', 'run'] as const;

/** A name with shell metacharacters is not one any of these tools would accept, and quoting it
 *  would only hide that. Skip rather than offer something that would not run. */
const SAFE_NAME = /^[\w.:@-]+$/;

const isStartName = (name: string): boolean => (START_NAMES as readonly string[]).includes(name);

function entry(command: string, source: string, detail?: string, start?: boolean): DiscoveredCommand {
  return {
    command,
    source,
    ...(detail !== undefined && detail.trim() !== '' ? { detail: detail.trim() } : {}),
    ...(start ? { start: true as const } : {}),
  };
}

/** `name → body` from a script table, as commands with the given prefix. */
function fromTable(
  table: unknown,
  prefix: string,
  source: string,
  opts: { skip?: (name: string) => boolean; detail?: (body: unknown) => string | undefined } = {},
): DiscoveredCommand[] {
  if (!isRecord(table)) return [];
  const out: DiscoveredCommand[] = [];
  for (const [name, body] of Object.entries(table)) {
    if (out.length >= PER_SOURCE_LIMIT) break;
    if (!SAFE_NAME.test(name) || opts.skip?.(name)) continue;
    out.push(entry(`${prefix} ${name}`, source, (opts.detail ?? scriptText)(body), isStartName(name)));
  }
  return out;
}

/** A script body as text: a string, an array of steps, or `{ cmd | shell | call | cmds }`. */
function scriptText(body: unknown): string | undefined {
  if (typeof body === 'string') return body;
  if (Array.isArray(body) && body.every((step) => typeof step === 'string')) return body.join(' && ');
  if (isRecord(body)) {
    for (const key of ['cmd', 'shell', 'call', 'script', 'desc', 'help', 'description']) {
      const value = body[key];
      if (typeof value === 'string') return value;
      if (Array.isArray(value)) return scriptText(value);
    }
  }
  return undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function at(value: unknown, ...path: string[]): unknown {
  let current = value;
  for (const key of path) {
    if (!isRecord(current)) return undefined;
    current = current[key];
  }
  return current;
}

function json(text: string | null): unknown {
  if (text === null) return undefined;
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

function toml(text: string | null): unknown {
  if (text === null) return undefined;
  try {
    return parseToml(text);
  } catch {
    return undefined;
  }
}

function yaml(text: string | null): unknown {
  if (text === null) return undefined;
  try {
    return parseYaml(text);
  } catch {
    return undefined;
  }
}

/** JSONC → JSON: drops comments outside strings and trailing commas. Enough for `deno.jsonc`. */
export function stripJsonComments(text: string): string {
  let out = '';
  let inString = false;
  for (let i = 0; i < text.length; i += 1) {
    const char = text[i]!;
    if (inString) {
      out += char;
      if (char === '\\') out += text[++i] ?? '';
      else if (char === '"') inString = false;
    } else if (char === '"') {
      inString = true;
      out += char;
    } else if (char === '/' && text[i + 1] === '/') {
      while (i < text.length && text[i] !== '\n') i += 1;
      out += '\n';
    } else if (char === '/' && text[i + 1] === '*') {
      i = text.indexOf('*/', i + 2);
      if (i === -1) break;
      i += 1;
    } else if (char === ',' && /^\s*(?:\/\/[^\n]*\n\s*|\/\*[\s\S]*?\*\/\s*)*[}\]]/.test(text.slice(i + 1))) {
      // A trailing comma: dropped here, outside strings, so `",}"` inside a value survives.
    } else out += char;
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// JavaScript / TypeScript

export type JsPackageManager = 'npm' | 'pnpm' | 'yarn' | 'bun';

/** The package manager the project declares: `packageManager` in `package.json`, else its lockfile.
 *  Null when it declares none. */
export function jsPackageManager(manifest: unknown, names: ReadonlySet<string>): JsPackageManager | null {
  const declared = at(manifest, 'packageManager');
  if (typeof declared === 'string') {
    const tool = declared.split('@')[0];
    if (tool === 'npm' || tool === 'pnpm' || tool === 'yarn' || tool === 'bun') return tool;
  }
  if (names.has('pnpm-lock.yaml')) return 'pnpm';
  if (names.has('yarn.lock')) return 'yarn';
  if (names.has('bun.lock') || names.has('bun.lockb')) return 'bun';
  if (names.has('package-lock.json') || names.has('npm-shrinkwrap.json')) return 'npm';
  return null;
}

/** `package.json` → `<pm> run <name>`, in file order. Scripts are npm's format, so a project that
 *  declares no manager runs them with `npm run`; the install is a different matter (below). */
export function parsePackageScripts(text: string, manager: JsPackageManager | null = null): DiscoveredCommand[] {
  const manifest = json(text);
  return fromTable(at(manifest, 'scripts'), `${manager ?? 'npm'} run`, 'package.json');
}

const LOCKFILE: Record<JsPackageManager, string[]> = {
  npm: ['package-lock.json', 'npm-shrinkwrap.json'],
  pnpm: ['pnpm-lock.yaml'],
  yarn: ['yarn.lock'],
  bun: ['bun.lock', 'bun.lockb'],
};

/** The install for a declared manager: the frozen form when its lockfile is there. */
export function jsInstall(manager: JsPackageManager, names: ReadonlySet<string>): string {
  const locked = LOCKFILE[manager].some((name) => names.has(name));
  if (manager === 'npm') return locked ? 'npm ci' : 'npm install';
  return locked ? `${manager} install --frozen-lockfile` : `${manager} install`;
}

const javascript: Ecosystem = {
  id: 'javascript',
  files: ['package.json', 'pnpm-lock.yaml', 'yarn.lock', 'bun.lock', 'package-lock.json'],
  async discover(project) {
    const text = await project.read('package.json');
    if (text === null) return [];
    return parsePackageScripts(text, jsPackageManager(json(text), project.names));
  },
  async install(project) {
    const text = await project.read('package.json');
    if (text === null) return null;
    // No declared manager and no lockfile: nothing in the project says how to install it.
    const manager = jsPackageManager(json(text), project.names);
    if (!manager) return null;
    const installed = await project.list('node_modules');
    if (installed.some((name) => !name.startsWith('.'))) return null;
    return jsInstall(manager, project.names);
  },
};

const deno: Ecosystem = {
  id: 'deno',
  files: ['deno.json', 'deno.jsonc'],
  async discover(project) {
    for (const name of ['deno.json', 'deno.jsonc']) {
      const text = await project.read(name);
      if (text === null) continue;
      return fromTable(at(json(stripJsonComments(text)), 'tasks'), 'deno task', name, {
        detail: (body) => (typeof body === 'string' ? body : typeof at(body, 'command') === 'string' ? (at(body, 'command') as string) : undefined),
      });
    }
    return [];
  },
};

// ---------------------------------------------------------------------------------------------
// PHP

const php: Ecosystem = {
  id: 'php',
  files: ['composer.json', 'artisan'],
  async discover(project) {
    const out: DiscoveredCommand[] = [];
    const text = await project.read('composer.json');
    if (text !== null) {
      // `pre-*`/`post-*` are Composer's event hooks, run by Composer itself, not by a user.
      out.push(...fromTable(at(json(text), 'scripts'), 'composer run-script', 'composer.json', { skip: (name) => /^(pre|post)-/.test(name) }));
    }
    if (project.names.has('artisan')) out.push(entry('php artisan serve', 'artisan', 'Laravel development server', true));
    return out;
  },
  async install(project) {
    if (!project.names.has('composer.json') || project.names.has('vendor')) return null;
    return 'composer install';
  },
};

// ---------------------------------------------------------------------------------------------
// Python

/** The tool that owns the project's environment, from its lockfile: commands run through it. */
function pythonRunner(names: ReadonlySet<string>): string | null {
  if (names.has('uv.lock')) return 'uv run';
  if (names.has('poetry.lock')) return 'poetry run';
  if (names.has('pdm.lock')) return 'pdm run';
  return null;
}

const python: Ecosystem = {
  id: 'python',
  files: ['pyproject.toml', 'Pipfile', 'manage.py', 'uv.lock', 'poetry.lock', 'pdm.lock'],
  async discover(project) {
    const out: DiscoveredCommand[] = [];
    const runner = pythonRunner(project.names);
    const via = (command: string) => (runner ? `${runner} ${command}` : command);
    const pyproject = toml(await project.read('pyproject.toml'));
    if (pyproject !== undefined) {
      const source = 'pyproject.toml';
      out.push(...fromTable(at(pyproject, 'tool', 'poe', 'tasks'), via('poe'), source));
      out.push(...fromTable(at(pyproject, 'tool', 'taskipy', 'tasks'), via('task'), source));
      out.push(...fromTable(at(pyproject, 'tool', 'pdm', 'scripts'), 'pdm run', source, { skip: (name) => name === '_' || /^(pre|post)_/.test(name) }));
      out.push(...fromTable(at(pyproject, 'tool', 'hatch', 'envs', 'default', 'scripts'), 'hatch run', source));
      // Console entry points exist only inside the project's environment, so they need its runner.
      if (runner) {
        for (const table of [at(pyproject, 'project', 'scripts'), at(pyproject, 'tool', 'poetry', 'scripts')]) {
          out.push(...fromTable(table, runner, source));
        }
      }
    }
    const pipfile = toml(await project.read('Pipfile'));
    if (pipfile !== undefined) out.push(...fromTable(at(pipfile, 'scripts'), 'pipenv run', 'Pipfile'));
    if (project.names.has('manage.py')) {
      const prefix = runner ?? (project.names.has('Pipfile') ? 'pipenv run' : null);
      const manage = prefix ? `${prefix} python manage.py` : 'python manage.py';
      out.push(entry(`${manage} runserver`, 'manage.py', 'Django development server', true));
      out.push(entry(`${manage} migrate`, 'manage.py'));
      out.push(entry(`${manage} test`, 'manage.py'));
    }
    return out;
  },
  async install(project) {
    // Only uv keeps the environment in-tree by default (`.venv`), so only its absence is visible.
    if (!project.names.has('uv.lock') || project.names.has('.venv')) return null;
    return 'uv sync';
  },
};

// ---------------------------------------------------------------------------------------------
// Ruby

/** `task :name`, `task "name"`, `task name: [...]` — the tasks a Rakefile defines at any depth. */
export function parseRakeTasks(text: string): string[] {
  const out: string[] = [];
  for (const match of text.matchAll(/^\s*task\s*\(?\s*(?::(\w+)|["'](\w[\w:-]*)["']|(\w+):)/gm)) {
    const name = match[1] ?? match[2] ?? match[3];
    if (name && !out.includes(name)) out.push(name);
  }
  return out;
}

const ruby: Ecosystem = {
  id: 'ruby',
  files: ['Rakefile', 'Gemfile', 'bin/dev', 'bin/rails'],
  async discover(project) {
    const out: DiscoveredCommand[] = [];
    const bin = project.names.has('bin') ? await project.list('bin') : [];
    if (bin.includes('dev')) out.push(entry('bin/dev', 'bin/dev', undefined, true));
    if (bin.includes('rails')) {
      out.push(entry('bin/rails server', 'bin/rails', 'Rails server', true));
      out.push(entry('bin/rails test', 'bin/rails'));
    }
    const rakefile = await project.read('Rakefile');
    if (rakefile !== null) {
      const rake = project.names.has('Gemfile') ? 'bundle exec rake' : 'rake';
      for (const name of parseRakeTasks(rakefile).slice(0, PER_SOURCE_LIMIT)) out.push(entry(`${rake} ${name}`, 'Rakefile'));
    }
    return out;
  },
};

// ---------------------------------------------------------------------------------------------
// Go

const go: Ecosystem = {
  id: 'go',
  files: ['go.mod', 'main.go', 'cmd/*/main.go'],
  async discover(project) {
    if (!project.names.has('go.mod')) return [];
    const out: DiscoveredCommand[] = [];
    const main = await project.read('main.go');
    if (main !== null && /^package main\b/m.test(main)) out.push(entry('go run .', 'main.go', undefined, true));
    for (const name of (await project.list('cmd')).slice(0, PER_SOURCE_LIMIT)) {
      if (!SAFE_NAME.test(name)) continue;
      const cmd = await project.read(`cmd/${name}/main.go`);
      if (cmd !== null && /^package main\b/m.test(cmd)) out.push(entry(`go run ./cmd/${name}`, `cmd/${name}/main.go`, undefined, true));
    }
    out.push(entry('go build ./...', 'go.mod'), entry('go test ./...', 'go.mod'));
    return out;
  },
};

// ---------------------------------------------------------------------------------------------
// Rust

const rust: Ecosystem = {
  id: 'rust',
  files: ['Cargo.toml', '.cargo/config.toml'],
  async discover(project) {
    const manifest = toml(await project.read('Cargo.toml'));
    if (manifest === undefined) return [];
    const out: DiscoveredCommand[] = [];
    const bins = (Array.isArray(at(manifest, 'bin')) ? (at(manifest, 'bin') as unknown[]) : [])
      .map((bin) => at(bin, 'name'))
      .filter((name): name is string => typeof name === 'string' && SAFE_NAME.test(name));
    const hasMain = (await project.list('src')).includes('main.rs');
    if (bins.length > 1) for (const bin of bins) out.push(entry(`cargo run --bin ${bin}`, 'Cargo.toml', undefined, true));
    else if (bins.length === 1 || (hasMain && at(manifest, 'package') !== undefined)) out.push(entry('cargo run', 'Cargo.toml', undefined, true));
    out.push(entry('cargo build', 'Cargo.toml'), entry('cargo test', 'Cargo.toml'));
    for (const name of ['.cargo/config.toml', '.cargo/config']) {
      const config = toml(await project.read(name));
      if (config === undefined) continue;
      out.push(...fromTable(at(config, 'alias'), 'cargo', name));
      break;
    }
    return out;
  },
};

// ---------------------------------------------------------------------------------------------
// JVM

const jvm: Ecosystem = {
  id: 'jvm',
  files: ['gradlew', 'build.gradle', 'build.gradle.kts', 'mvnw', 'pom.xml'],
  async discover(project) {
    const out: DiscoveredCommand[] = [];
    const gradleFile = ['build.gradle.kts', 'build.gradle'].find((name) => project.names.has(name));
    if (gradleFile || project.names.has('gradlew')) {
      const gradle = project.names.has('gradlew') ? './gradlew' : 'gradle';
      const source = project.names.has('gradlew') ? 'gradlew' : gradleFile!;
      const build = gradleFile ? ((await project.read(gradleFile)) ?? '') : '';
      if (/org\.springframework\.boot/.test(build)) out.push(entry(`${gradle} bootRun`, gradleFile!, 'Spring Boot', true));
      else if (/\bapplication\b/.test(build)) out.push(entry(`${gradle} run`, gradleFile!, undefined, true));
      out.push(entry(`${gradle} build`, source), entry(`${gradle} test`, source));
    }
    if (project.names.has('pom.xml')) {
      const mvn = project.names.has('mvnw') ? './mvnw' : 'mvn';
      const pom = (await project.read('pom.xml')) ?? '';
      if (/spring-boot-maven-plugin/.test(pom)) out.push(entry(`${mvn} spring-boot:run`, 'pom.xml', 'Spring Boot', true));
      if (/quarkus-maven-plugin/.test(pom)) out.push(entry(`${mvn} quarkus:dev`, 'pom.xml', 'Quarkus', true));
      out.push(entry(`${mvn} package`, 'pom.xml'), entry(`${mvn} test`, 'pom.xml'));
    }
    return out;
  },
};

// ---------------------------------------------------------------------------------------------
// .NET

const dotnet: Ecosystem = {
  id: 'dotnet',
  files: ['*.csproj', '*.fsproj', '*.sln'],
  async discover(project) {
    const names = [...project.names];
    const projectFile = names.find((name) => /\.(cs|fs|vb)proj$/.test(name));
    const solution = names.find((name) => /\.slnx?$/.test(name));
    const source = projectFile ?? solution;
    if (!source) return [];
    return [
      ...(projectFile ? [entry('dotnet run', projectFile, undefined, true)] : []),
      entry('dotnet build', source),
      entry('dotnet test', source),
    ];
  },
};

// ---------------------------------------------------------------------------------------------
// Elixir

const elixir: Ecosystem = {
  id: 'elixir',
  files: ['mix.exs'],
  async discover(project) {
    const mix = await project.read('mix.exs');
    if (mix === null) return [];
    return [
      ...(/:phoenix\b/.test(mix) ? [entry('mix phx.server', 'mix.exs', 'Phoenix server', true)] : []),
      entry('mix test', 'mix.exs'),
    ];
  },
  async install(project) {
    if (!project.names.has('mix.exs') || project.names.has('deps')) return null;
    return 'mix deps.get';
  },
};

// ---------------------------------------------------------------------------------------------
// Task runners and process files

/** `Makefile` → `make <target>`: column-zero targets with ordinary names, not pattern/special rules
 *  or variables. Recognises the targets a human would have run, not Make's whole grammar. */
export function parseMakefileTargets(text: string, source = 'Makefile'): DiscoveredCommand[] {
  const out: DiscoveredCommand[] = [];
  const seen = new Set<string>();
  for (const line of text.split('\n')) {
    if (out.length >= PER_SOURCE_LIMIT) break;
    const match = /^([A-Za-z][\w.-]*)\s*:(?!=)/.exec(line);
    if (!match) continue;
    const target = match[1]!;
    if (seen.has(target)) continue;
    seen.add(target);
    out.push(entry(`make ${target}`, source, undefined, isStartName(target)));
  }
  return out;
}

/** `justfile` → `just <recipe>`. Skips settings, aliases, variables, imports and `_private` ones. */
export function parseJustRecipes(text: string, source = 'justfile'): DiscoveredCommand[] {
  const out: DiscoveredCommand[] = [];
  for (const line of text.split('\n')) {
    if (out.length >= PER_SOURCE_LIMIT) break;
    if (/^(set|alias|export|import|mod)\s/.test(line)) continue;
    const match = /^@?([A-Za-z][\w-]*)(?:\s+[^:]*?)?:(?!=)/.exec(line);
    if (!match || out.some((found) => found.command === `just ${match[1]}`)) continue;
    out.push(entry(`just ${match[1]}`, source, undefined, isStartName(match[1]!)));
  }
  return out;
}

/** `Procfile` → each process line verbatim; `web` is the one that serves. */
export function parseProcfile(text: string, source: string): DiscoveredCommand[] {
  const out: DiscoveredCommand[] = [];
  for (const line of text.split('\n')) {
    const match = /^([\w-]+):\s*(.+)$/.exec(line.trim());
    if (!match || out.length >= PER_SOURCE_LIMIT) continue;
    out.push(entry(match[2]!.trim(), source, match[1], match[1] === 'web'));
  }
  return out;
}

const runners: Ecosystem = {
  id: 'task-runners',
  files: ['Makefile', 'justfile', 'Taskfile.yml', 'Procfile', 'compose.yaml'],
  async discover(project) {
    const out: DiscoveredCommand[] = [];
    for (const name of ['Makefile', 'makefile', 'GNUmakefile']) {
      const text = await project.read(name);
      if (text === null) continue;
      out.push(...parseMakefileTargets(text, name));
      break;
    }
    for (const name of ['justfile', 'Justfile', '.justfile']) {
      const text = await project.read(name);
      if (text === null) continue;
      out.push(...parseJustRecipes(text, name));
      break;
    }
    for (const name of ['Taskfile.yml', 'Taskfile.yaml', 'taskfile.yml', 'taskfile.yaml', 'Taskfile.dist.yml', 'Taskfile.dist.yaml']) {
      const text = await project.read(name);
      if (text === null) continue;
      out.push(...fromTable(at(yaml(text), 'tasks'), 'task', name, { skip: (task) => task.startsWith('_') }));
      break;
    }
    for (const name of ['Procfile.dev', 'Procfile']) {
      const text = await project.read(name);
      if (text !== null) out.push(...parseProcfile(text, name));
    }
    for (const name of ['compose.yaml', 'compose.yml', 'docker-compose.yml', 'docker-compose.yaml']) {
      const text = await project.read(name);
      if (text === null) continue;
      const services = at(yaml(text), 'services');
      out.push(entry('docker compose up', name, isRecord(services) ? Object.keys(services).join(', ') : undefined));
      break;
    }
    return out;
  },
};

/** The map, in the order its commands are listed. */
export const ECOSYSTEMS: readonly Ecosystem[] = [javascript, deno, php, python, ruby, go, rust, jvm, dotnet, elixir, runners];

// ---------------------------------------------------------------------------------------------

/** A file's text, or null when absent, unreadable, or implausibly large for a manifest. */
async function readIfPresent(path: string): Promise<string | null> {
  try {
    const text = await readFile(path, 'utf8');
    return text.length > 512_000 ? null : text;
  } catch {
    return null;
  }
}

export async function projectFiles(root: string): Promise<ProjectFiles> {
  const names = new Set(await readdir(root).catch(() => [] as string[]));
  return {
    names,
    read: (path) => readIfPresent(join(root, path)),
    list: (path) => readdir(join(root, path)).catch(() => [] as string[]),
  };
}
