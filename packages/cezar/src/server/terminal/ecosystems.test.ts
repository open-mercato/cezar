import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { discoverCommands } from './commands.ts';
import { parseJustRecipes, parseProcfile, parseRakeTasks, stripJsonComments } from './ecosystems.ts';

let root: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'cez-ecosystems-'));
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

function files(tree: Record<string, string>): void {
  for (const [path, text] of Object.entries(tree)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
}

const commands = async () => (await discoverCommands(root)).map((entry) => entry.command);
const starts = async () => (await discoverCommands(root)).filter((entry) => entry.start).map((entry) => entry.command);

describe('the ecosystem map (#2645)', () => {
  it('runs package.json scripts with the manager the lockfile names', async () => {
    files({ 'package.json': JSON.stringify({ scripts: { dev: 'vite', lint: 'eslint .' } }), 'pnpm-lock.yaml': '' });
    expect(await commands()).toEqual(['pnpm run dev', 'pnpm run lint']);
    expect(await starts()).toEqual(['pnpm run dev']);
  });

  it('prefers packageManager over a stray lockfile', async () => {
    files({ 'package.json': JSON.stringify({ packageManager: 'bun@1.1.0', scripts: { start: 'bun src' } }), 'package-lock.json': '{}' });
    expect(await commands()).toEqual(['bun run start']);
  });

  it('reads deno tasks from a commented deno.jsonc', async () => {
    files({ 'deno.jsonc': '{\n  // tasks\n  "tasks": { "dev": "deno run -A main.ts", }, /* end */\n}' });
    expect(await discoverCommands(root)).toEqual([{ command: 'deno task dev', source: 'deno.jsonc', detail: 'deno run -A main.ts', start: true }]);
  });

  it('reads composer scripts but not Composer event hooks, and Laravel artisan', async () => {
    files({
      'composer.json': JSON.stringify({ scripts: { test: 'phpunit', 'post-install-cmd': ['@php artisan key:generate'], dev: ['@php artisan serve', 'npm run dev'] } }),
      artisan: '#!/usr/bin/env php',
    });
    const found = await discoverCommands(root);
    expect(found.map((entry) => entry.command)).toEqual(['composer run-script test', 'composer run-script dev', 'php artisan serve']);
    expect(found[1]).toMatchObject({ detail: '@php artisan serve && npm run dev', start: true });
    expect(found.some((entry) => entry.command.startsWith('npm'))).toBe(false);
  });

  it('reads Python task tables and runs entry points through the lockfile tool', async () => {
    files({
      'pyproject.toml': [
        '[project.scripts]',
        'app = "app.cli:main"',
        '[tool.poe.tasks]',
        'serve = "uvicorn app:app --reload"',
        '[tool.pdm.scripts]',
        'pre_lint = "echo"',
        'lint = "ruff check ."',
      ].join('\n'),
      'uv.lock': '',
      'manage.py': '',
    });
    expect(await commands()).toEqual([
      'uv run poe serve',
      'pdm run lint',
      'uv run app',
      'uv run python manage.py runserver',
      'uv run python manage.py migrate',
      'uv run python manage.py test',
    ]);
    expect(await starts()).toEqual(['uv run poe serve', 'uv run python manage.py runserver']);
  });

  it('offers no entry point when no tool owns the environment', async () => {
    files({ 'pyproject.toml': '[project.scripts]\napp = "app:main"\n' });
    expect(await commands()).toEqual([]);
  });

  it('reads Pipfile scripts', async () => {
    files({ Pipfile: '[scripts]\nserve = "flask run"\n' });
    expect(await commands()).toEqual(['pipenv run serve']);
  });

  it('reads Rails binstubs and Rakefile tasks', async () => {
    files({ 'bin/dev': '', 'bin/rails': '', Gemfile: '', Rakefile: 'task :seed do\nend\nnamespace :db do\n  task "reset" do\n  end\nend\n' });
    expect(await commands()).toEqual(['bin/dev', 'bin/rails server', 'bin/rails test', 'bundle exec rake seed', 'bundle exec rake reset']);
    expect(await starts()).toEqual(['bin/dev', 'bin/rails server']);
  });

  it('finds Go main packages under cmd/', async () => {
    files({ 'go.mod': 'module x', 'cmd/api/main.go': 'package main\n', 'cmd/lib/x.go': 'package lib\n' });
    expect(await commands()).toEqual(['go run ./cmd/api', 'go build ./...', 'go test ./...']);
  });

  it('reads Cargo binaries and aliases, and no cargo run for a library', async () => {
    files({ 'Cargo.toml': '[package]\nname = "lib"\n', 'src/lib.rs': '', '.cargo/config.toml': '[alias]\nxtask = "run -p xtask --"\n' });
    expect(await commands()).toEqual(['cargo build', 'cargo test', 'cargo xtask']);
    files({ 'src/main.rs': '' });
    expect(await starts()).toEqual(['cargo run']);
  });

  it('uses the Gradle/Maven wrapper the repo ships', async () => {
    files({ gradlew: '', 'build.gradle.kts': 'plugins { id("org.springframework.boot") }' });
    expect(await commands()).toEqual(['./gradlew bootRun', './gradlew build', './gradlew test']);
    rmSync(join(root, 'gradlew'));
    rmSync(join(root, 'build.gradle.kts'));
    files({ 'pom.xml': '<artifactId>quarkus-maven-plugin</artifactId>' });
    expect(await commands()).toEqual(['mvn quarkus:dev', 'mvn package', 'mvn test']);
  });

  it('reads .NET projects and Phoenix', async () => {
    files({ 'App.csproj': '<Project/>', 'mix.exs': 'defp deps, do: [{:phoenix, "~> 1.7"}]' });
    expect(await starts()).toEqual(['dotnet run', 'mix phx.server']);
  });

  it('reads just, Taskfile, Procfile and compose', async () => {
    files({
      justfile: 'set dotenv-load\nalias d := dev\ndev:\n  cargo watch\n_hidden:\n  echo\nbuild target="x":\n  echo\n',
      'Taskfile.yml': 'version: "3"\ntasks:\n  serve:\n    cmds: [go run .]\n    desc: Serve it\n',
      'Procfile.dev': 'web: bin/rails server -p 3000\ncss: bin/rails tailwindcss:watch\n',
      'compose.yaml': 'services:\n  db: {}\n  app: {}\n',
    });
    const found = await discoverCommands(root);
    expect(found.map((entry) => entry.command)).toEqual([
      'just dev',
      'just build',
      'task serve',
      'bin/rails server -p 3000',
      'bin/rails tailwindcss:watch',
      'docker compose up',
    ]);
    expect(found.find((entry) => entry.command === 'docker compose up')?.detail).toBe('db, app');
    expect(found.filter((entry) => entry.start).map((entry) => entry.command)).toEqual(['just dev', 'task serve', 'bin/rails server -p 3000']);
  });

  it('suggests nothing at all for a repo with no setup files — no defaults', async () => {
    files({ 'README.md': '# hi', 'index.html': '<html/>' });
    expect(await discoverCommands(root)).toEqual([]);
  });

  it('degrades a malformed TOML/YAML file to nothing from that source', async () => {
    files({ 'pyproject.toml': '[tool.poe.tasks\nbroken', 'Taskfile.yml': 'tasks: [: :', Makefile: 'ok:\n\techo\n' });
    expect(await commands()).toEqual(['make ok']);
  });
});

describe('the small parsers', () => {
  it('strips JSONC comments but not slashes inside strings', () => {
    expect(JSON.parse(stripJsonComments('{"a": "http://x", // c\n "b": [1,],}'))).toEqual({ a: 'http://x', b: [1] });
    expect(JSON.parse(stripJsonComments('{"a": "x,}", "b": 1, // c\n}'))).toEqual({ a: 'x,}', b: 1 });
  });

  it('reads rake task spellings', () => {
    expect(parseRakeTasks('task :a\ntask "b:c"\ntask d: [:a]\ntask(:e)\n')).toEqual(['a', 'b:c', 'd', 'e']);
  });

  it('skips just settings and variables', () => {
    expect(parseJustRecipes('export X := "1"\nversion := "2"\ntest:\n  echo').map((entry) => entry.command)).toEqual(['just test']);
  });

  it('marks only the web process of a Procfile as the server', () => {
    expect(parseProcfile('worker: sidekiq\nweb: puma\n', 'Procfile')).toEqual([
      { command: 'sidekiq', source: 'Procfile', detail: 'worker' },
      { command: 'puma', source: 'Procfile', detail: 'web', start: true },
    ]);
  });
});
