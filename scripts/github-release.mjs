import { createHash } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { basename, join } from 'node:path';

async function filesUnder(directory) {
  const files = [];
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) files.push(...await filesUnder(path));
    else if (entry.isFile()) files.push(path);
  }
  return files;
}

// Called only by the manual GitHub workflow; local packaging never imports this.
export async function publishClientRelease({ github, context, projectDir = process.cwd(), artifactsDir = join(projectDir, 'release-artifacts') }) {
  const { version } = JSON.parse(await readFile(join(projectDir, 'package.json'), 'utf8'));
  if (typeof version !== 'string' || !/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/.test(version)) {
    throw new Error('package.json 必须包含有效的版本号');
  }
  const tag = `v${version}`;
  const { sha, repo } = context;
  if (!/^[a-f0-9]{40}$/i.test(sha ?? '')) throw new Error('发布必须绑定实际构建的 commit SHA');
  const names = [
    `LinkDeck-${version}-macos-x64.dmg`,
    `LinkDeck-${version}-macos-arm64.dmg`,
    `LinkDeck-${version}-windows-x64-setup.exe`,
  ];
  const files = await filesUnder(artifactsDir);
  const assets = [];
  // Validate all three installers before creating any remote state. Their paths
  // may differ after artifact extraction, so require a unique exact filename.
  for (const name of names) {
    const matches = files.filter(file => basename(file) === name);
    if (matches.length !== 1) throw new Error(`安装包缺失或重复：${name}`);
    const data = await readFile(matches[0]);
    if (!data.length) throw new Error(`安装包为空：${name}`);
    assets.push({ name, data });
  }
  const checksums = assets.map(({ name, data }) => `${createHash('sha256').update(data).digest('hex')}  ${name}`).join('\n');
  assets.push({ name: 'SHA256SUMS', data: Buffer.from(`${checksums}\n`) });

  const releases = await github.paginate(github.rest.repos.listReleases, { ...repo, per_page: 100 });
  const existing = releases.find(release => release.tag_name === tag);
  if (existing) {
    throw new Error(existing.draft
      ? `${tag} 已有 Release 草稿；请检查并删除失败草稿后重跑发布任务，或更新版本号`
      : `${tag} 已发布；请更新 package.json 版本号，不会覆盖已有 Release`);
  }

  let ref;
  try {
    ({ data: ref } = await github.rest.git.getRef({ ...repo, ref: `tags/${tag}` }));
  } catch (error) {
    // Permission and network failures must not be mistaken for an absent tag.
    if (error.status !== 404) throw error;
  }
  if (ref) {
    let object = ref.object;
    while (object.type === 'tag') {
      const { data } = await github.rest.git.getTag({ ...repo, tag_sha: object.sha });
      object = data.object;
    }
    if (object.type !== 'commit' || object.sha !== sha) throw new Error(`${tag} 指向其他提交，不会移动已有 Tag`);
  } else {
    await github.rest.git.createRef({ ...repo, ref: `refs/tags/${tag}`, sha });
  }

  // Keep partial uploads private. On failure, leave the draft for inspection;
  // never delete releases, replace assets, or publish an incomplete release.
  const { data: draft } = await github.rest.repos.createRelease({
    ...repo, tag_name: tag, target_commitish: sha, name: `LinkDeck ${tag}`,
    draft: true, prerelease: version.split('+')[0].includes('-'), generate_release_notes: true,
  });
  for (const { name, data } of assets) {
    await github.rest.repos.uploadReleaseAsset({
      ...repo, release_id: draft.id, name, data,
      headers: { 'content-type': 'application/octet-stream', 'content-length': data.length },
    });
  }
  const { data: release } = await github.rest.repos.updateRelease({ ...repo, release_id: draft.id, draft: false });
  return release;
}
