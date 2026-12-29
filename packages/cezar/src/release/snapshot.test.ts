import { describe, expect, it } from 'vitest';
import {
  buildInstallLines,
  computeSnapshot,
  stampManifests,
  type ReleaseManifests,
  type SnapshotContext,
} from './snapshot.ts';

const nightly: SnapshotContext = {
  eventName: 'schedule',
  refName: 'main',
  requestedChannel: 'nightly',
  nightlyDate: '20260813',
  baseVersion: '0.1.5',
  runNumber: 123,
  runAttempt: 1,
};

describe('computeSnapshot', () => {
  it('cuts main under the nightly dist-tag, dated and run-numbered', () => {
    expect(computeSnapshot(nightly)).toEqual({
      channel: 'nightly',
      // Date first so the versions sort chronologically and a user can read the
      // age of their build; run number second so a same-day re-cut never collides.
      version: '0.1.5-nightly.20260813.123',
      distTag: 'nightly',
    });
  });

  it('cuts one on demand too — a manual dispatch of the nightly workflow', () => {
    expect(computeSnapshot({ ...nightly, eventName: 'workflow_dispatch' })?.distTag).toBe('nightly');
  });

  it.each(['pull_request', 'pull_request_target', 'push'])('never publishes from %s, on any branch or channel', (eventName) => {
    for (const refName of ['main', 'develop', '482/merge']) {
      for (const requestedChannel of ['nightly', undefined]) {
        expect(computeSnapshot({ ...nightly, eventName, refName, requestedChannel })).toBeNull();
      }
    }
  });

  it('is reachable only by asking for it by name, never from the event alone', () => {
    expect(computeSnapshot({ ...nightly, requestedChannel: undefined })).toBeNull();
    // An unrecognised request is a no-op, not a fallback to another channel.
    for (const requestedChannel of ['nghtly', 'latest', 'develop', 'pr-482']) {
      expect(computeSnapshot({ ...nightly, requestedChannel })).toBeNull();
    }
  });

  it('cuts only from main', () => {
    expect(computeSnapshot({ ...nightly, refName: 'develop' })).toBeNull();
    expect(computeSnapshot({ ...nightly, refName: 'release/0.1.x' })).toBeNull();
  });

  it('refuses to publish without a well-formed date', () => {
    expect(computeSnapshot({ ...nightly, nightlyDate: undefined })).toBeNull();
    expect(computeSnapshot({ ...nightly, nightlyDate: '2026-08-13' })).toBeNull();
    expect(computeSnapshot({ ...nightly, nightlyDate: '260813' })).toBeNull();
  });

  it('appends the run attempt only on re-runs, so no publish ever collides', () => {
    expect(computeSnapshot({ ...nightly, runAttempt: undefined })?.version).toBe('0.1.5-nightly.20260813.123');
    expect(computeSnapshot({ ...nightly, runAttempt: 2 })?.version).toBe('0.1.5-nightly.20260813.123.2');
  });

  it('rejects a missing base version or run number', () => {
    expect(computeSnapshot({ ...nightly, baseVersion: '' })).toBeNull();
    expect(computeSnapshot({ ...nightly, runNumber: 0 })).toBeNull();
  });
});

describe('stampManifests', () => {
  const set = (): ReleaseManifests => ({
    contract: { name: '@open-mercato/cezar-contract', version: '0.1.5' },
    apiClient: { name: '@open-mercato/cezar-api-client', version: '0.1.5' },
    cezar: {
      name: '@open-mercato/cezar',
      version: '0.1.5',
      bin: { cezar: 'dist/index.js' },
      devDependencies: { '@open-mercato/cezar-api-client': '^0.1.5' },
    },
    alias: {
      name: 'cezar-cli',
      version: '0.1.5',
      dependencies: { '@open-mercato/cezar': '^0.1.5' },
    },
    runAlias: {
      name: 'cezar-run',
      version: '0.1.5',
      dependencies: { '@open-mercato/cezar': '^0.1.5' },
    },
  });

  it('stamps every manifest to the snapshot version and pins each sibling exact', () => {
    const stamped = stampManifests(set(), '0.1.5-nightly.20260813.123');
    expect(stamped.apiClient.version).toBe('0.1.5-nightly.20260813.123');
    expect(stamped.cezar.version).toBe('0.1.5-nightly.20260813.123');
    expect(stamped.alias.version).toBe('0.1.5-nightly.20260813.123');
    // Exact, no range: `npx cezar-cli@<v>` must run the code it was cut from, and the service must
    // resolve the api-client it was cut with.
    expect(stamped.alias.dependencies).toEqual({ '@open-mercato/cezar': '0.1.5-nightly.20260813.123' });
    expect(stamped.runAlias.version).toBe('0.1.5-nightly.20260813.123');
    expect(stamped.runAlias.dependencies).toEqual({ '@open-mercato/cezar': '0.1.5-nightly.20260813.123' });
    expect(stamped.cezar.devDependencies).toEqual({
      '@open-mercato/cezar-api-client': '0.1.5-nightly.20260813.123',
    });
  });

  it('pins against whatever the packages are currently named (rename-proof)', () => {
    const stamped = stampManifests(
      {
        contract: { name: '@old/contract', version: '0.1.5' },
        apiClient: { name: '@old/client', version: '0.1.5' },
        cezar: { name: '@pat-lewczuk/cezar', version: '0.1.5', dependencies: { '@old/client': '^0.1.5' } },
        alias: { name: 'cezar-cli', version: '0.1.5', dependencies: { '@pat-lewczuk/cezar': '^0.1.5' } },
        runAlias: { name: 'cezar-run', version: '0.1.5', dependencies: { '@pat-lewczuk/cezar': '^0.1.5' } },
      },
      '0.1.5-nightly.20260813.7',
    );
    expect(stamped.alias.dependencies).toEqual({ '@pat-lewczuk/cezar': '0.1.5-nightly.20260813.7' });
    expect(stamped.runAlias.dependencies).toEqual({ '@pat-lewczuk/cezar': '0.1.5-nightly.20260813.7' });
    expect(stamped.cezar.dependencies).toEqual({ '@old/client': '0.1.5-nightly.20260813.7' });
  });

  it('does not mutate the inputs and passes unrelated fields through', () => {
    const manifests = set();
    const stamped = stampManifests(manifests, '0.1.5-nightly.20260813.9');
    expect(manifests.cezar.version).toBe('0.1.5');
    expect(manifests.alias.dependencies).toEqual({ '@open-mercato/cezar': '^0.1.5' });
    expect(stamped.cezar.bin).toEqual({ cezar: 'dist/index.js' });
  });

  it('lets the alias inherit repository/homepage/bugs from the service so provenance validates', () => {
    const repository = { type: 'git', url: 'https://github.com/open-mercato/cezar' };
    const manifests = set();
    manifests.cezar = {
      ...manifests.cezar,
      repository,
      homepage: 'https://example.test',
      bugs: { url: 'https://example.test/issues' },
    };
    const stamped = stampManifests(manifests, '0.1.5-nightly.20260813.123');
    expect(stamped.alias.repository).toEqual(repository);
    expect(stamped.alias.homepage).toBe('https://example.test');
    expect(stamped.alias.bugs).toEqual({ url: 'https://example.test/issues' });
    expect(stamped.runAlias.repository).toEqual(repository);
  });

  it('leaves the alias untouched when the service declares no repository', () => {
    expect('repository' in stampManifests(set(), '0.1.5-nightly.20260813.123').alias).toBe(false);
  });
});

describe('buildInstallLines', () => {
  it('renders exact-version npx commands from the actual alias name', () => {
    const lines = buildInstallLines('cezar-cli', '0.1.5-nightly.20260813.123');
    expect(lines.length).toBeGreaterThanOrEqual(3);
    for (const line of lines) {
      expect(line).toContain('npx cezar-cli@0.1.5-nightly.20260813.123');
    }
  });

  it('follows a renamed alias without code changes', () => {
    const lines = buildInstallLines('some-future-name', '1.0.0-nightly.20260813.1');
    expect(lines[0]).toContain('npx some-future-name@1.0.0-nightly.20260813.1');
  });
});
