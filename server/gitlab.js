const MR_RE = /^(https?:\/\/[^/]+?)\/(.+?)\/-\/merge_requests\/(\d+)(?:[/?#].*)?$/i;

export function parseMrUrl(raw) {
  const url = String(raw || '').trim();
  const m = MR_RE.exec(url);
  if (!m) return null;
  const [, host, rawPath, iid] = m;
  let projectPath;
  try {
    projectPath = decodeURIComponent(rawPath);
  } catch {
    projectPath = rawPath;
  }
  return {
    host: host.replace(/\/+$/, ''),
    projectPath,
    projectIdEncoded: encodeURIComponent(projectPath),
    iid,
    webUrl: `${host}/${projectPath}/-/merge_requests/${iid}`,
  };
}

function gitlabHeaders(token) {
  return { 'PRIVATE-TOKEN': token, 'Content-Type': 'application/json' };
}

async function gitlabGet(url, token) {
  let res;
  try {
    res = await fetch(url, { headers: gitlabHeaders(token), signal: AbortSignal.timeout(30000) });
  } catch (e) {
    if (e.name === 'TimeoutError') throw new Error('连接 GitLab 超时，请检查网络或内网 VPN');
    throw new Error('无法连接 GitLab，请检查地址与网络');
  }
  if (res.status === 401) throw new Error('GITLAB_TOKEN 无效或已过期（401）');
  if (res.status === 404) throw new Error('未找到该 MR：请确认链接正确且 Token 对该项目有 read_api 权限（404）');
  if (!res.ok) throw new Error(`GitLab 接口返回 ${res.status}`);
  return res.json();
}

export async function fetchMrInfo(parsed, token) {
  const { host, projectIdEncoded, iid } = parsed;
  const mr = await gitlabGet(
    `${host}/api/v4/projects/${projectIdEncoded}/merge_requests/${iid}`,
    token
  );
  return {
    iid: mr.iid,
    title: mr.title,
    state: mr.state,
    description: mr.description || '',
    author: mr.author?.name || mr.author?.username || 'unknown',
    authorUsername: mr.author?.username || '',
    sourceBranch: mr.source_branch,
    targetBranch: mr.target_branch,
    webUrl: mr.web_url,
    createdAt: mr.created_at,
  };
}

export async function fetchMrChanges(parsed, token) {
  const { host, projectIdEncoded, iid } = parsed;
  const base = `${host}/api/v4/projects/${projectIdEncoded}/merge_requests/${iid}/changes`;
  try {
    const data = await gitlabGet(`${base}?access_raw_diffs=true`, token);
    return data.changes || [];
  } catch (e) {
    if (/返回 400|返回 414/.test(e.message)) {
      const data = await gitlabGet(base, token);
      return data.changes || [];
    }
    throw e;
  }
}

const PER_FILE_LIMIT = 30000;
const TOTAL_LIMIT = 160000;

export function collectDiffs(changes) {
  const files = [];
  const parts = [];
  let total = 0;
  let truncated = false;
  let skippedFiles = 0;

  for (const ch of changes || []) {
    let diff = typeof ch.diff === 'string' ? ch.diff : '';
    if (diff.length > PER_FILE_LIMIT) {
      diff = diff.slice(0, PER_FILE_LIMIT);
      diff += `\n[WARN] 该文件 diff 过大，已截断`;
      truncated = true;
    }
    if (total + diff.length > TOTAL_LIMIT) {
      skippedFiles++;
      truncated = true;
      continue;
    }
    total += diff.length;

    let additions = 0;
    let deletions = 0;
    for (const line of ch.diff.split('\n')) {
      if (line.startsWith('+++') || line.startsWith('---')) continue;
      if (line.startsWith('+')) additions++;
      else if (line.startsWith('-')) deletions++;
    }

    const path = ch.new_path || ch.old_path;
    files.push({
      path,
      newFile: !!ch.new_file,
      deletedFile: !!ch.deleted_file,
      renamedFile: !!ch.renamed_file,
      additions,
      deletions,
    });
    parts.push(`--- a/${ch.old_path}\n+++ b/${ch.new_path}\n${diff}`);
  }

  const header =
    `# MR Diff\n` +
    `变更文件共 ${changes?.length || 0} 个，以下为各文件 unified diff：\n\n` +
    parts.join('\n\n');

  return {
    diffText: header,
    stats: {
      filesChanged: changes?.length || 0,
      additions: files.reduce((s, f) => s + f.additions, 0),
      deletions: files.reduce((s, f) => s + f.deletions, 0),
      truncated,
      skippedFiles,
    },
    files,
  };
}
