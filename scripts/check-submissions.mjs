import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { archiveFiles } from './plugin-archive.mjs';
import { parseBunLock } from './submission-lockfile.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const targets = process.argv.slice(2);
if (!targets.length) targets.push('chromium', 'firefox', 'thunderbird');
function bun(args, cwd) {
  execFileSync('bun', args, {
    cwd,
    stdio: 'inherit',
  });
}
for (const target of targets) {
  const output = join(root, 'dist/submissions', target);
  const names = readdirSync(output);
  const sourceName = names.find((name) => name.endsWith('-source.zip'));
  const binaryName = names.find(
    (name) => /\.(zip|xpi)$/.test(name) && name !== sourceName,
  );
  assert(sourceName && binaryName, `Missing ${target} submission pair`);
  const temporary = mkdtempSync(join(tmpdir(), 'inbox-rs-rebuild-'));
  try {
    for (const [name, destination] of [
      [sourceName, 'source'],
      [binaryName, 'original'],
    ]) {
      const entries = execFileSync('unzip', ['-Z1', join(output, name)], {
        encoding: 'utf8',
      })
        .trim()
        .split('\n');
      assert(
        entries.every(
          (entry) =>
            !entry.startsWith('/') &&
            entry
              .split('/')
              .every((part) => !part.startsWith('.') && part !== '__MACOSX'),
        ),
        `Unsafe/hidden path in ${name}`,
      );
      execFileSync('unzip', [
        '-q',
        join(output, name),
        '-d',
        join(temporary, destination),
      ]);
    }
    const source = join(temporary, 'source');
    const packagePath =
      target === 'thunderbird' ? 'packages/thunderbird' : 'packages/extension';
    assert.deepEqual(
      Object.keys(
        parseBunLock(readFileSync(join(source, 'bun.lock'), 'utf8')).workspaces,
      ).sort(),
      ['', packagePath, 'packages/rs-module'].sort(),
      `${target}: unexpected workspaces in the source lockfile`,
    );
    bun(['install', '--frozen-lockfile'], source);
    bun(['audit', '--audit-level=high'], source);
    bun(['run', 'package:submission'], source);
    execFileSync('unzip', [
      '-q',
      join(source, 'dist/submissions', target, binaryName),
      '-d',
      join(temporary, 'rebuilt'),
    ]);
    const original = join(temporary, 'original');
    const rebuilt = join(temporary, 'rebuilt');
    const files = archiveFiles(original);
    assert.deepEqual(
      archiveFiles(rebuilt),
      files,
      `${target}: different file list`,
    );
    for (const file of files)
      assert(
        readFileSync(join(original, file)).equals(
          readFileSync(join(rebuilt, file)),
        ),
        `${target}: different bytes in ${file}`,
      );
    assert(
      readFileSync(join(source, 'dist/submissions', target, binaryName)).equals(
        readFileSync(join(output, binaryName)),
      ),
      `${target}: rebuilt archive differs byte for byte`,
    );
    const downloads = join(root, 'packages/web/public/downloads', binaryName);
    if (existsSync(downloads)) {
      const releaseFiles = execFileSync('unzip', ['-Z1', downloads], {
        encoding: 'utf8',
      })
        .trim()
        .split('\n')
        .sort();
      assert.deepEqual(
        releaseFiles,
        [...files].sort(),
        `${target}: release download has different files`,
      );
      for (const file of files)
        assert(
          execFileSync('unzip', ['-p', downloads, file]).equals(
            readFileSync(join(original, file)),
          ),
          `${target}: release download differs in ${file}`,
        );
    }
    console.log(`${target}: ${files.length} files reproduced byte for byte`);
    if (target === 'firefox') {
      const report = JSON.parse(
        execFileSync(
          'bun',
          [
            'run',
            '--cwd',
            'scripts',
            'web-ext',
            'lint',
            '--source-dir',
            original,
            '--output',
            'json',
          ],
          { cwd: root, encoding: 'utf8' },
        ),
      );
      assert.equal(report.errors.length, 0, 'Firefox lint errors');
      for (const warning of report.warnings) {
        // Svelte creates compiled static templates through this helper. User
        // content is bound as text; no {@html} is used in these components.
        let staticTemplate = false;
        if (
          warning.code === 'UNSAFE_VAR_ASSIGNMENT' &&
          /^chunks\/disclose-version-[\w-]+\.js$/.test(warning.file)
        ) {
          const line = readFileSync(join(original, warning.file), 'utf8').split(
            '\n',
          )[warning.line - 1];
          const fragment = line.slice(warning.column - 1, warning.column + 100);
          staticTemplate =
            /^\w+\.innerHTML=\w+\(\w+\.replaceAll\("<!>","<!---->"\)\)/.test(
              fragment,
            );
        }
        // Mozilla's Readability assigns innerHTML in two places, both inside
        // the document it works on, with that document's own HTML: it resets
        // the body to its earlier state before retrying with looser rules,
        // and it copies a <noscript>'s contents into a detached <div>. That
        // document is a DOMParser copy of the page being saved. It has no
        // browsing context, so nothing in it runs or loads, and it is never
        // attached to the popup.
        let readability = false;
        if (
          warning.code === 'UNSAFE_VAR_ASSIGNMENT' &&
          /^chunks\/article-[\w-]+\.js$/.test(warning.file)
        ) {
          const line = readFileSync(join(original, warning.file), 'utf8').split(
            '\n',
          )[warning.line - 1];
          const fragment = line.slice(warning.column - 1, warning.column + 100);
          readability =
            /^\w+\.innerHTML=\w+,this\._attempts\.push\(\{articleContent:/.test(
              fragment,
            ) ||
            /^\w+\.innerHTML=\w+\.innerHTML;var \w+=\w+\.previousElementSibling;/.test(
              fragment,
            );
        }
        assert(
          staticTemplate || readability,
          `Unreviewed Firefox warning: ${JSON.stringify(warning)}`,
        );
        console.log(
          `Reviewed Firefox warning: ${warning.code} (${warning.file})`,
        );
      }
    }
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
}
