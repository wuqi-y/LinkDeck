import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { publishClientRelease } from '../scripts/github-release.mjs';

const sha = 'a'.repeat(40);

async function fixture(t, { version = '0.1.0', releases = [], tag, readError, failUpload = false } = {}) {
  const projectDir = await mkdtemp(join(tmpdir(), 'linkdeck-github-release-'));
  t.after(() => rm(projectDir, { recursive: true, force: true }));
  await writeFile(join(projectDir, 'package.json'), JSON.stringify({ version }));
  const artifactsDir = join(projectDir, 'release-artifacts');
  await mkdir(join(artifactsDir, 'mac-x64'), { recursive: true });
  const names = [
    `LinkDeck-${version}-macos-x64.dmg`,
    `LinkDeck-${version}-macos-arm64.dmg`,
    `LinkDeck-${version}-windows-x64-setup.exe`,
  ];
  const files = names.map((name, i) => join(artifactsDir, i === 0 ? 'mac-x64' : '', name));
  for (const [i, file] of files.entries()) await writeFile(file, `installer ${i}`);
  await writeFile(join(artifactsDir, 'LinkDeck.exe'), 'unpacked application, never publish');
  const mutations = [];
  const record = name => async args => {
    mutations.push({ name, args });
    if (name === 'uploadReleaseAsset' && failUpload) throw new Error('upload failed');
    return { data: { id: 7, html_url: 'https://github.com/example/repo/releases/tag/v0.1.0', ...args } };
  };
  const github = {
    paginate: async () => releases,
    rest: {
      repos: {
        listReleases: async () => ({ data: releases }),
        createRelease: record('createRelease'),
        uploadReleaseAsset: record('uploadReleaseAsset'),
        updateRelease: record('updateRelease'),
      },
      git: {
        getRef: async () => {
          if (readError) throw readError;
          if (!tag) throw Object.assign(new Error('not found'), { status: 404 });
          return { data: { object: tag } };
        },
        getTag: async () => ({ data: { object: { type: 'commit', sha } } }),
        createRef: record('createRef'),
      },
    },
  };
  const options = { github, context: { sha, repo: { owner: 'example', repo: 'repo' } }, projectDir };
  return { options, mutations, files, names, artifactsDir };
}

test('publishes only the complete installer set and checksums after creating a tag at the built SHA', async t => {
  const { options, mutations, names } = await fixture(t);
  const release = await publishClientRelease(options);
  assert.equal(release.draft, false);
  assert.deepEqual(mutations.map(call => call.name), [
    'createRef', 'createRelease', ...Array(4).fill('uploadReleaseAsset'), 'updateRelease',
  ]);
  assert.equal(mutations[0].args.ref, 'refs/tags/v0.1.0');
  assert.equal(mutations[0].args.sha, sha);
  assert.equal(mutations[1].args.target_commitish, sha);
  assert.equal(mutations[1].args.draft, true);
  assert.equal(mutations[1].args.prerelease, false);
  const uploads = mutations.filter(call => call.name === 'uploadReleaseAsset').map(call => call.args);
  assert.deepEqual(uploads.map(asset => asset.name), [...names, 'SHA256SUMS']);
  assert.equal(uploads[3].data.toString(), names.map((name, i) =>
    `${createHash('sha256').update(`installer ${i}`).digest('hex')}  ${name}\n`).join(''));
});

test('missing, empty, or duplicate installers fail before remote mutations', async t => {
  for (const defect of ['missing', 'empty', 'duplicate']) {
    await t.test(defect, async t => {
      const { options, mutations, files, names, artifactsDir } = await fixture(t);
      if (defect === 'missing') await rm(files[2]);
      if (defect === 'empty') await writeFile(files[2], '');
      if (defect === 'duplicate') await writeFile(join(artifactsDir, names[0]), 'duplicate');
      await assert.rejects(publishClientRelease(options), /安装包/);
      assert.deepEqual(mutations, []);
    });
  }
});

test('refuses existing published releases and drafts without overwriting them', async t => {
  for (const draft of [false, true]) {
    const { options, mutations } = await fixture(t, { releases: [{ tag_name: 'v0.1.0', draft }] });
    await assert.rejects(publishClientRelease(options), draft ? /草稿/ : /已发布/);
    assert.deepEqual(mutations, []);
  }
});

test('refuses a tag at another commit and propagates non-404 lookup errors', async t => {
  const conflict = await fixture(t, { tag: { type: 'commit', sha: 'b'.repeat(40) } });
  await assert.rejects(publishClientRelease(conflict.options), /其他提交/);
  assert.deepEqual(conflict.mutations, []);
  const readError = Object.assign(new Error('forbidden'), { status: 403 });
  const forbidden = await fixture(t, { readError });
  await assert.rejects(publishClientRelease(forbidden.options), error => error === readError);
  assert.deepEqual(forbidden.mutations, []);
});

test('reuses a matching lightweight or annotated tag without moving it', async t => {
  for (const type of ['commit', 'tag']) {
    const { options, mutations } = await fixture(t, { tag: { type, sha: type === 'commit' ? sha : 'c'.repeat(40) } });
    await publishClientRelease(options);
    assert.equal(mutations.some(call => call.name === 'createRef'), false);
    assert.equal(mutations.at(-1).name, 'updateRelease');
  }
});

test('failed uploads leave the release as a draft and stop publication', async t => {
  const { options, mutations } = await fixture(t, { failUpload: true });
  await assert.rejects(publishClientRelease(options), /upload failed/);
  assert.deepEqual(mutations.map(call => call.name), ['createRef', 'createRelease', 'uploadReleaseAsset']);
  assert.equal(mutations[1].args.draft, true);
});

test('marks prerelease versions and rejects invalid version or commit metadata', async t => {
  const prerelease = await fixture(t, { version: '0.2.0-beta.1' });
  await publishClientRelease(prerelease.options);
  assert.equal(prerelease.mutations[1].args.prerelease, true);
  assert.equal(prerelease.mutations[0].args.ref, 'refs/tags/v0.2.0-beta.1');
  const invalidVersion = await fixture(t, { version: 'latest' });
  await assert.rejects(publishClientRelease(invalidVersion.options), /版本号/);
  assert.deepEqual(invalidVersion.mutations, []);
  const invalidSha = await fixture(t);
  invalidSha.options.context.sha = 'main';
  await assert.rejects(publishClientRelease(invalidSha.options), /commit SHA/);
  assert.deepEqual(invalidSha.mutations, []);
});
