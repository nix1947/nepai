import { execFile as execFileCb } from 'child_process';
import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import zlib from 'zlib';
import { promisify } from 'util';
import { getAppDb, getAppDbForProjectRoot } from './db/bootstrap.ts';
import { FloorSheetRepository } from './db/repositories/floorSheetRepository.ts';
import { isValidDateStr, MarketStore } from './marketStore.ts';

const execFileAsync = promisify(execFileCb);

const REPO_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const REPO_NAME_RE = /^[A-Za-z0-9_.-]{1,100}$/;
const BRANCH_RE = /^[A-Za-z0-9._/-]{1,100}$/;

export interface GitHubSyncConfig {
  repo: string;
  branch: string;
  dataPath: string;
}

export interface GitHubSyncResult {
  fetchedFiles: number;
  skippedFiles: number;
  totalRows: number;
  latestDate: string | null;
  errors: string[];
}

export interface GitHubRepoSummary {
  full_name: string;
  name: string;
  private: boolean;
  default_branch: string;
  html_url: string;
}

export interface GitHubAccountInfo {
  authenticated: boolean;
  login: string | null;
  repos: GitHubRepoSummary[];
  error?: string;
}

export interface GitHubPushProjectResult {
  repoFullName: string;
  branch: string;
  htmlUrl: string;
  commitSha: string;
  filesUploaded: number;
  createdRepo: boolean;
}

export interface GitHubPushDataResult {
  committed: boolean;
  commitSha: string | null;
  filesChanged: number;
  totalDataFiles: number;
  message: string;
}

export function validateGitHubConfig(cfg: GitHubSyncConfig): {
  owner: string;
  repoName: string;
  branch: string;
  cleanPath: string;
} {
  const repo = cfg.repo.trim();
  if (!REPO_RE.test(repo)) {
    throw new Error('GitHub repository must be in "owner/repo" format.');
  }
  const [owner, repoName] = repo.split('/');
  const branch = (cfg.branch || 'main').trim();
  if (!BRANCH_RE.test(branch) || branch.includes('..')) {
    throw new Error('Invalid GitHub branch name.');
  }
  const cleanPath = (cfg.dataPath || 'data')
    .trim()
    .replace(/^\/+|\/+$/g, '');
  if (!cleanPath || cleanPath.includes('..') || !/^[A-Za-z0-9._/-]+$/.test(cleanPath)) {
    throw new Error('Invalid GitHub folder path (e.g., "data").');
  }
  return { owner, repoName, branch, cleanPath };
}

function authHeaders(requireToken = false): Record<string, string> {
  const headers: Record<string, string> = {
    Accept: 'application/vnd.github+json',
    'User-Agent': 'nepse-turnover-workbench',
    'X-GitHub-Api-Version': '2022-11-28',
  };
  const token = process.env.GITHUB_TOKEN?.trim();
  if (requireToken && !token) {
    throw new Error('GITHUB_TOKEN is not configured in server Secrets.');
  }
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }
  return headers;
}

export async function getGitHubAccount(): Promise<GitHubAccountInfo> {
  const token = process.env.GITHUB_TOKEN?.trim();
  if (!token) {
    return { authenticated: false, login: null, repos: [] };
  }
  const userRes = await fetch('https://api.github.com/user', { headers: authHeaders(true) });
  if (!userRes.ok) {
    const txt = await userRes.text();
    return {
      authenticated: false,
      login: null,
      repos: [],
      error: `GitHub auth failed (${userRes.status}): ${txt.slice(0, 140)}`,
    };
  }
  const user = (await userRes.json()) as { login?: string };
  const login = user.login || null;

  const reposRes = await fetch(
    'https://api.github.com/user/repos?per_page=50&sort=updated&affiliation=owner',
    { headers: authHeaders(true) }
  );
  const rawRepos = reposRes.ok ? ((await reposRes.json()) as GitHubRepoSummary[]) : [];
  const repos = Array.isArray(rawRepos)
    ? rawRepos.map((r) => ({
        full_name: r.full_name,
        name: r.name,
        private: Boolean(r.private),
        default_branch: r.default_branch || 'main',
        html_url: r.html_url,
      }))
    : [];

  return { authenticated: true, login, repos };
}

function collectProjectFiles(
  projectRoot: string
): Array<{ repoPath: string; contentBase64: string; gitSha: string }> {
  const root = path.resolve(projectRoot);
  const files: Array<{ repoPath: string; contentBase64: string; gitSha: string }> = [];

  const ignoredTopDirs = new Set(['node_modules', 'dist', 'build', 'coverage', '.git', '.aistudio']);
  const ignoredFiles = new Set(['.DS_Store', 'scheduler.json']);

  const walk = (dir: string) => {
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    for (const entry of entries) {
      const full = path.resolve(dir, entry.name);
      if (!full.startsWith(root + path.sep)) continue;
      const rel = path.relative(root, full).replace(/\\/g, '/');

      if (entry.isDirectory()) {
        if (ignoredTopDirs.has(entry.name)) continue;
        if (rel === 'public/assets/aistudio' || rel.startsWith('public/assets/aistudio/')) continue;
        if (rel === 'data/floorsheet/raw' || rel.startsWith('data/floorsheet/raw/')) continue;
        walk(full);
      } else if (entry.isFile()) {
        if (ignoredFiles.has(entry.name)) continue;
        if (entry.name.startsWith('.env') && entry.name !== '.env.example') continue;
        if (entry.name.endsWith('.log') || /\.sqlite(-wal|-shm|-journal)?$/i.test(entry.name)) continue;
        const stat = fs.statSync(full);
        if (stat.size > 25 * 1024 * 1024) continue; // skip oversized artifacts
        const buf = fs.readFileSync(full);
        const gitSha = crypto
          .createHash('sha1')
          .update(`blob ${buf.length}\0`)
          .update(buf)
          .digest('hex');
        files.push({
          repoPath: rel,
          contentBase64: buf.toString('base64'),
          gitSha,
        });
      }
    }
  };

  walk(root);
  return files.sort((a, b) => a.repoPath.localeCompare(b.repoPath));
}

async function forcePushProjectWithGitCli(opts: {
  projectRoot: string;
  owner: string;
  repoName: string;
  branch: string;
  login: string;
  token: string;
  commitMessage: string;
}): Promise<{ commitSha: string; filesUploaded: number }> {
  const root = path.resolve(opts.projectRoot);
  const tmpGitDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nepai-git-push-'));
  const tmpIndexFile = path.join(tmpGitDir, 'index');
  const authBasic = Buffer.from(`x-access-token:${opts.token}`, 'utf8').toString('base64');

  const sanitizeErr = (err: unknown): string => {
    const stderrVal =
      err && typeof err === 'object' && 'stderr' in err && typeof err.stderr === 'string'
        ? ` ${err.stderr}`
        : '';
    const raw = err instanceof Error ? `${err.message}${stderrVal}` : String(err);
    return raw.replaceAll(opts.token, '***').replaceAll(authBasic, '***').trim().slice(0, 400);
  };

  try {
    await execFileAsync('git', ['init', '--quiet', tmpGitDir], {
      maxBuffer: 10 * 1024 * 1024,
      timeout: 30_000,
    });

    const actualGitDir = path.join(tmpGitDir, '.git');
    const infoDir = path.join(actualGitDir, 'info');
    fs.mkdirSync(infoDir, { recursive: true });
    const excludeLines = [
      'node_modules/',
      'build/',
      'dist/',
      'coverage/',
      '.git/',
      '.aistudio/',
      '.DS_Store',
      '*.log',
      '.env',
      '.env.*',
      '!.env.example',
      'public/assets/aistudio/',
      'data/floorsheet/raw/',
      'data/scheduler.json',
      '*.sqlite',
      '*.sqlite-wal',
      '*.sqlite-shm',
      '*.sqlite-journal',
    ];
    fs.writeFileSync(path.join(infoDir, 'exclude'), excludeLines.join('\n') + '\n', 'utf8');

    const gitEnv: NodeJS.ProcessEnv = {
      ...process.env,
      GIT_DIR: actualGitDir,
      GIT_WORK_TREE: root,
      GIT_INDEX_FILE: tmpIndexFile,
      GIT_TERMINAL_PROMPT: '0',
      GIT_CONFIG_COUNT: '1',
      GIT_CONFIG_KEY_0: 'http.https://github.com/.extraheader',
      GIT_CONFIG_VALUE_0: `AUTHORIZATION: basic ${authBasic}`,
    };

    const runGit = (args: string[], timeoutMs = 180_000) =>
      execFileAsync('git', args, {
        cwd: root,
        env: gitEnv,
        maxBuffer: 25 * 1024 * 1024,
        timeout: timeoutMs,
      });

    const remoteUrl = `https://github.com/${encodeURIComponent(opts.owner)}/${encodeURIComponent(opts.repoName)}.git`;

    // Shallow-fetch current remote branch objects so git push --force only uploads changed files instead of re-sending the entire archive
    try {
      await runGit(
        ['fetch', '--depth=1', '--no-tags', '--quiet', remoteUrl, `refs/heads/${opts.branch}:refs/remotes/origin/${opts.branch}`],
        120_000
      );
    } catch {
      // Branch may be empty or unborn; continue with full initial push
    }

    await runGit(['add', '--all']);
    const lsOut = await runGit(['ls-files']);
    const filesUploaded = lsOut.stdout
      .split(/\r?\n/)
      .filter((line) => line.trim().length > 0).length;

    await runGit([
      '-c',
      `user.name=${opts.login}`,
      '-c',
      `user.email=${opts.login}@users.noreply.github.com`,
      'commit',
      '--allow-empty',
      '--quiet',
      '-m',
      opts.commitMessage,
    ]);

    const revOut = await runGit(['rev-parse', 'HEAD']);
    const commitSha = revOut.stdout.trim();

    await runGit(
      [
        '-c',
        'pack.threads=2',
        '-c',
        'pack.windowMemory=64m',
        '-c',
        'pack.deltaCacheSize=64m',
        '-c',
        'http.postBuffer=524288000',
        '-c',
        'http.version=HTTP/1.1',
        'push',
        '--force',
        remoteUrl,
        `HEAD:refs/heads/${opts.branch}`,
      ],
      360_000
    );

    return { commitSha, filesUploaded };
  } catch (err) {
    throw new Error(`Force git push failed: ${sanitizeErr(err)}`);
  } finally {
    fs.rmSync(tmpGitDir, { recursive: true, force: true });
  }
}

export async function pushProjectToGitHub(
  projectRoot: string,
  opts: { repo: string; branch?: string; isPrivate?: boolean; commitMessage?: string; force?: boolean }
): Promise<GitHubPushProjectResult> {
  const headers = authHeaders(true);
  const account = await getGitHubAccount();
  if (!account.authenticated || !account.login) {
    throw new Error(account.error || 'Could not authenticate with GITHUB_TOKEN.');
  }

  const rawRepo = (opts.repo || '').trim();
  let owner = account.login;
  let repoName = rawRepo;
  if (rawRepo.includes('/')) {
    const parts = rawRepo.split('/');
    if (parts.length !== 2 || !REPO_RE.test(rawRepo)) {
      throw new Error('Repository must be "name" or "owner/name".');
    }
    owner = parts[0];
    repoName = parts[1];
  } else if (!REPO_NAME_RE.test(repoName)) {
    throw new Error('Invalid repository name.');
  }

  const fullName = `${owner}/${repoName}`;
  const branch = (opts.branch || 'main').trim();
  if (!BRANCH_RE.test(branch) || branch.includes('..')) {
    throw new Error('Invalid branch name.');
  }

  let createdRepo = false;
  let htmlUrl = `https://github.com/${fullName}`;

  const repoCheck = await fetch(
    `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repoName)}`,
    { headers }
  );

  if (repoCheck.status === 404) {
    if (owner.toLowerCase() !== account.login.toLowerCase()) {
      throw new Error(`Repository ${fullName} does not exist or token lacks access.`);
    }
    const createRes = await fetch('https://api.github.com/user/repos', {
      method: 'POST',
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: repoName,
        private: Boolean(opts.isPrivate),
        description: 'NEPSE Turnover & Scanner Workbench with daily ShareSansar data sync',
        auto_init: false,
      }),
    });
    if (!createRes.ok) {
      const errText = await createRes.text();
      throw new Error(`Failed to create GitHub repo (${createRes.status}): ${errText.slice(0, 180)}`);
    }
    const created = (await createRes.json()) as { html_url?: string };
    if (created.html_url) htmlUrl = created.html_url;
    createdRepo = true;
  } else if (!repoCheck.ok) {
    const errText = await repoCheck.text();
    throw new Error(`GitHub repo check failed (${repoCheck.status}): ${errText.slice(0, 180)}`);
  } else {
    const existing = (await repoCheck.json()) as { html_url?: string };
    if (existing.html_url) htmlUrl = existing.html_url;
  }

  if (opts.force) {
    try {
      getAppDbForProjectRoot(projectRoot).checkpointWal();
    } catch {
      // ignore if DB not initialized yet
    }
    const token = process.env.GITHUB_TOKEN?.trim();
    if (!token) {
      throw new Error('GITHUB_TOKEN is not configured in server Secrets.');
    }
    const pushed = await forcePushProjectWithGitCli({
      projectRoot,
      owner,
      repoName,
      branch,
      login: account.login,
      token,
      commitMessage: opts.commitMessage || 'feat: force push NEPSE Turnover & Scanner Workbench snapshot',
    });
    return {
      repoFullName: fullName,
      branch,
      htmlUrl,
      commitSha: pushed.commitSha,
      filesUploaded: pushed.filesUploaded,
      createdRepo,
    };
  }

  try {
    getAppDbForProjectRoot(projectRoot).checkpointWal();
  } catch {
    // ignore if DB not initialized yet
  }
  const files = collectProjectFiles(projectRoot);
  if (files.length === 0) {
    throw new Error('No project files found to push.');
  }

  // Ensure branch ref exists (Git Data API cannot create trees on an empty unborn repo)
  let parentCommitSha: string | null = null;
  let refExists = false;

  const refRes = await fetch(
    `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(
      repoName
    )}/git/ref/heads/${encodeURIComponent(branch)}`,
    { headers }
  );
  if (refRes.ok) {
    const refData = (await refRes.json()) as { object?: { sha?: string } };
    parentCommitSha = refData.object?.sha ?? null;
    refExists = Boolean(parentCommitSha);
  } else {
    // Check if another default branch exists (e.g. repo was initialized on another branch)
    const repoMetaRes = await fetch(
      `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repoName)}`,
      { headers }
    );
    const repoMeta = repoMetaRes.ok
      ? ((await repoMetaRes.json()) as { default_branch?: string })
      : {};
    const fallbackBranch = repoMeta.default_branch;
    if (fallbackBranch && fallbackBranch !== branch) {
      const fbRes = await fetch(
        `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(
          repoName
        )}/git/ref/heads/${encodeURIComponent(fallbackBranch)}`,
        { headers }
      );
      if (fbRes.ok) {
        const fbData = (await fbRes.json()) as { object?: { sha?: string } };
        parentCommitSha = fbData.object?.sha ?? null;
      }
    }
  }

  if (!parentCommitSha) {
    // Bootstrap empty repository with .gitignore via Contents API
    const gitignoreFile = files.find((f) => f.repoPath === '.gitignore') ?? files[0];
    const bootRes = await fetch(
      `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(
        repoName
      )}/contents/${encodeURIComponent(gitignoreFile.repoPath)}`,
      {
        method: 'PUT',
        headers: { ...headers, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          message: 'chore: initialize repository',
          content: gitignoreFile.contentBase64,
          branch,
        }),
      }
    );
    if (!bootRes.ok) {
      const errText = await bootRes.text();
      throw new Error(`Failed to bootstrap empty repo (${bootRes.status}): ${errText.slice(0, 180)}`);
    }
    const bootData = (await bootRes.json()) as { commit?: { sha?: string } };
    parentCommitSha = bootData.commit?.sha ?? null;
    refExists = Boolean(parentCommitSha);

    // Wait briefly for GitHub's Git Data API to recognize the initial commit
    for (let attempt = 0; attempt < 6; attempt++) {
      await new Promise((r) => setTimeout(r, 900));
      const verifyRef = await fetch(
        `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(
          repoName
        )}/git/ref/heads/${encodeURIComponent(branch)}`,
        { headers }
      );
      if (verifyRef.ok) break;
    }
  }

  // Fetch existing remote tree so unchanged files reuse existing blob SHAs
  const existingBlobShas = new Map<string, string>();
  let parentTreeSha: string | null = null;
  if (parentCommitSha) {
    try {
      const prevTreeRes = await fetch(
        `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(
          repoName
        )}/git/trees/${encodeURIComponent(parentCommitSha)}?recursive=1`,
        { headers }
      );
      if (prevTreeRes.ok) {
        const prevTreeData = (await prevTreeRes.json()) as {
          sha?: string;
          truncated?: boolean;
          tree?: Array<{ path?: string; type?: string; sha?: string }>;
        };
        parentTreeSha = prevTreeData.sha ?? null;
        if (!prevTreeData.truncated && Array.isArray(prevTreeData.tree)) {
          for (const entry of prevTreeData.tree) {
            if (entry.type === 'blob' && entry.path && entry.sha) {
              existingBlobShas.set(entry.path, entry.sha);
            }
          }
        }
      }
    } catch {
      // Fallback to uploading blobs if tree lookup fails
    }
  }

  const unchangedEntries: Array<{ path: string; mode: '100644'; type: 'blob'; sha: string }> = [];
  const filesToUpload: typeof files = [];
  const localPathSet = new Set<string>();
  for (const file of files) {
    localPathSet.add(file.repoPath);
    const existingSha = existingBlobShas.get(file.repoPath);
    if (existingSha && existingSha === file.gitSha) {
      unchangedEntries.push({
        path: file.repoPath,
        mode: '100644',
        type: 'blob',
        sha: existingSha,
      });
    } else {
      filesToUpload.push(file);
    }
  }

  // Preserve GitHub Actions harvested files under data/ that do not exist locally
  const preservedRemoteDataEntries: Array<{ path: string; mode: '100644'; type: 'blob'; sha: string }> = [];
  for (const [remotePath, remoteSha] of existingBlobShas.entries()) {
    if (remotePath.startsWith('data/') && !localPathSet.has(remotePath)) {
      preservedRemoteDataEntries.push({
        path: remotePath,
        mode: '100644',
        type: 'blob',
        sha: remoteSha,
      });
    }
  }

  // Create blobs only for new or changed files in small paced batches
  const uploadedEntries: Array<{ path: string; mode: '100644'; type: 'blob'; sha: string }> = [];
  const batchSize = 2;
  for (let i = 0; i < filesToUpload.length; i += batchSize) {
    const batch = filesToUpload.slice(i, i + batchSize);
    const createdBlobs = await Promise.all(
      batch.map(async (file) => {
        let blobRes: Response | null = null;
        let lastErr: unknown = null;
        for (let attempt = 0; attempt < 5; attempt++) {
          lastErr = null;
          try {
            blobRes = await fetch(
              `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(
                repoName
              )}/git/blobs`,
              {
                method: 'POST',
                signal: AbortSignal.timeout(30_000),
                headers: { ...headers, 'Content-Type': 'application/json' },
                body: JSON.stringify({
                  content: file.contentBase64,
                  encoding: 'base64',
                }),
              }
            );
            if (![403, 409, 429, 500, 502, 503, 504].includes(blobRes.status)) break;
          } catch (err) {
            lastErr = err;
            blobRes = null;
          }
          const retryAfter = blobRes ? Number(blobRes.headers.get('retry-after') || '0') : 0;
          const waitMs =
            Number.isFinite(retryAfter) && retryAfter > 0
              ? Math.min(30_000, retryAfter * 1000)
              : 1000 * Math.pow(2, attempt);
          await new Promise((r) => setTimeout(r, waitMs));
        }
        if (lastErr && !blobRes) {
          throw new Error(
            `Blob upload network error for ${file.repoPath}: ${lastErr instanceof Error ? lastErr.message : String(lastErr)}`
          );
        }
        if (!blobRes || !blobRes.ok) {
          const errText = blobRes ? await blobRes.text() : 'no response';
          throw new Error(
            `Blob upload failed for ${file.repoPath} (${blobRes?.status ?? 0}): ${errText.slice(0, 140)}`
          );
        }
        const blob = (await blobRes.json()) as { sha: string };
        return {
          path: file.repoPath,
          mode: '100644' as const,
          type: 'blob' as const,
          sha: blob.sha,
        };
      })
    );
    uploadedEntries.push(...createdBlobs);
    if (i + batchSize < filesToUpload.length) {
      await new Promise((r) => setTimeout(r, 120));
    }
  }

  const deletedNonDataCount = Array.from(existingBlobShas.keys()).filter(
    (remotePath) => !remotePath.startsWith('data/') && !localPathSet.has(remotePath)
  ).length;

  const canUseBaseTree = Boolean(parentTreeSha) && deletedNonDataCount === 0;
  if (canUseBaseTree && uploadedEntries.length === 0 && parentCommitSha) {
    return {
      repoFullName: fullName,
      branch,
      htmlUrl,
      commitSha: parentCommitSha,
      filesUploaded: files.length,
      createdRepo,
    };
  }

  const treeEntries = [...unchangedEntries, ...uploadedEntries, ...preservedRemoteDataEntries].sort((a, b) =>
    a.path.localeCompare(b.path)
  );

  // Create tree (incremental base_tree when no non-data files deleted; otherwise full snapshot) with retry
  let treeRes: Response | null = null;
  let treeErr: unknown = null;
  const treePayload = canUseBaseTree
    ? { base_tree: parentTreeSha, tree: uploadedEntries }
    : { tree: treeEntries };
  for (let attempt = 0; attempt < 5; attempt++) {
    treeErr = null;
    try {
      treeRes = await fetch(
        `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(
          repoName
        )}/git/trees`,
        {
          method: 'POST',
          signal: AbortSignal.timeout(30_000),
          headers: { ...headers, 'Content-Type': 'application/json' },
          body: JSON.stringify(treePayload),
        }
      );
      if (treeRes.ok || ![403, 409, 429, 500, 502, 503, 504].includes(treeRes.status)) break;
    } catch (err) {
      treeErr = err;
      treeRes = null;
    }
    await new Promise((r) => setTimeout(r, 1500 * Math.pow(2, attempt)));
  }
  if (treeErr && !treeRes) {
    throw new Error(`Tree creation network error: ${treeErr instanceof Error ? treeErr.message : String(treeErr)}`);
  }
  if (!treeRes || !treeRes.ok) {
    const errText = treeRes ? await treeRes.text() : 'no response';
    throw new Error(`Tree creation failed (${treeRes?.status ?? 0}): ${errText.slice(0, 180)}`);
  }
  const treeData = (await treeRes.json()) as { sha: string };

  // Create commit
  const commitRes = await fetch(
    `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(
      repoName
    )}/git/commits`,
    {
      method: 'POST',
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        message: opts.commitMessage || 'feat: push NEPSE Turnover & Scanner Workbench',
        tree: treeData.sha,
        ...(parentCommitSha ? { parents: [parentCommitSha] } : {}),
      }),
    }
  );
  if (!commitRes.ok) {
    const errText = await commitRes.text();
    throw new Error(`Commit creation failed (${commitRes.status}): ${errText.slice(0, 180)}`);
  }
  const commitData = (await commitRes.json()) as { sha: string };

  // Update or create branch ref
  if (refExists) {
    const patchRes = await fetch(
      `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(
        repoName
      )}/git/refs/heads/${encodeURIComponent(branch)}`,
      {
        method: 'PATCH',
        headers: { ...headers, 'Content-Type': 'application/json' },
        body: JSON.stringify({ sha: commitData.sha, force: Boolean(opts.force) }),
      }
    );
    if (!patchRes.ok) {
      const errText = await patchRes.text();
      throw new Error(`Branch update failed (${patchRes.status}): ${errText.slice(0, 180)}`);
    }
  } else {
    const createRefRes = await fetch(
      `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(
        repoName
      )}/git/refs`,
      {
        method: 'POST',
        headers: { ...headers, 'Content-Type': 'application/json' },
        body: JSON.stringify({ ref: `refs/heads/${branch}`, sha: commitData.sha }),
      }
    );
    if (!createRefRes.ok) {
      const errText = await createRefRes.text();
      throw new Error(`Branch creation failed (${createRefRes.status}): ${errText.slice(0, 180)}`);
    }
  }

  return {
    repoFullName: fullName,
    branch,
    htmlUrl,
    commitSha: commitData.sha,
    filesUploaded: files.length,
    createdRepo,
  };
}

export async function syncFromGitHub(
  store: MarketStore,
  cfg: GitHubSyncConfig,
  force = false
): Promise<GitHubSyncResult> {
  const { owner, repoName, branch, cleanPath } = validateGitHubConfig(cfg);
  const apiUrl = `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(
    repoName
  )}/contents/${cleanPath
    .split('/')
    .map(encodeURIComponent)
    .join('/')}?ref=${encodeURIComponent(branch)}`;

  const listRes = await fetch(apiUrl, { headers: authHeaders() });
  if (listRes.status === 404) {
    return {
      fetchedFiles: 0,
      skippedFiles: 0,
      totalRows: 0,
      latestDate: null,
      errors: [`Directory "${cleanPath}" not found in ${owner}/${repoName}@${branch}.`],
    };
  }
  if (!listRes.ok) {
    const msg = await listRes.text();
    throw new Error(`GitHub API ${listRes.status}: ${msg.slice(0, 180)}`);
  }

  const items = (await listRes.json()) as Array<{
    name?: string;
    type?: string;
    download_url?: string | null;
  }>;
  if (!Array.isArray(items)) {
    throw new Error('GitHub path did not resolve to a directory.');
  }

  const csvEntries = items
    .filter((item) => item.type === 'file' && typeof item.name === 'string' && item.name.endsWith('.csv'))
    .map((item) => ({
      name: item.name!,
      dateStr: item.name!.slice(0, -4),
      downloadUrl: item.download_url || null,
    }))
    .filter((e) => isValidDateStr(e.dateStr))
    .sort((a, b) => a.dateStr.localeCompare(b.dateStr));

  let fetchedFiles = 0;
  let skippedFiles = 0;
  let totalRows = 0;
  let latestDate: string | null = null;
  const errors: string[] = [];

  for (const entry of csvEntries) {
    if (!force && store.hasDate(entry.dateStr)) {
      skippedFiles++;
      continue;
    }

    const rawUrl =
      entry.downloadUrl &&
      (entry.downloadUrl.startsWith('https://raw.githubusercontent.com/') ||
        entry.downloadUrl.startsWith('https://api.github.com/'))
        ? entry.downloadUrl
        : `https://raw.githubusercontent.com/${encodeURIComponent(owner)}/${encodeURIComponent(
            repoName
          )}/${encodeURIComponent(branch)}/${cleanPath}/${encodeURIComponent(entry.name)}`;

    try {
      const fileRes = await fetch(rawUrl, { headers: authHeaders() });
      if (!fileRes.ok) {
        errors.push(`${entry.name}: HTTP ${fileRes.status}`);
        continue;
      }
      const csvText = await fileRes.text();
      const rows = store.parseCsvContent(csvText, entry.dateStr);
      if (rows.length === 0) {
        errors.push(`${entry.name}: 0 valid rows`);
        continue;
      }
      totalRows += store.saveDayRows(entry.dateStr, rows);
      fetchedFiles++;
      latestDate = entry.dateStr;
    } catch (err) {
      errors.push(`${entry.name}: ${err instanceof Error ? err.message : 'download error'}`);
    }
  }

  // Also pull missing compressed/JSON floor sheet archives under data/floorsheet/
  try {
    const fsApiUrl = `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(
      repoName
    )}/contents/${cleanPath
      .split('/')
      .map(encodeURIComponent)
      .join('/')}/floorsheet?ref=${encodeURIComponent(branch)}`;
    const fsListRes = await fetch(fsApiUrl, { headers: authHeaders() });
    if (fsListRes.ok) {
      const fsItems = (await fsListRes.json()) as Array<{
        name?: string;
        type?: string;
        download_url?: string | null;
      }>;
      if (Array.isArray(fsItems)) {
        const localFsDir = path.resolve(store.dataDir, 'floorsheet');
        if (!fs.existsSync(localFsDir)) fs.mkdirSync(localFsDir, { recursive: true });
        for (const item of fsItems) {
          if (item.type !== 'file' || !item.name) continue;
          const m = item.name.match(/^(\d{4}-\d{2}-\d{2})\.json(\.gz)?$/);
          if (!m) continue;
          const dateStr = m[1];
          const localJson = path.join(localFsDir, `${dateStr}.json`);
          const localGz = path.join(localFsDir, `${dateStr}.json.gz`);
          if (!force && (fs.existsSync(localJson) || fs.existsSync(localGz))) continue;
          const rawUrl =
            item.download_url &&
            (item.download_url.startsWith('https://raw.githubusercontent.com/') ||
              item.download_url.startsWith('https://api.github.com/'))
              ? item.download_url
              : `https://raw.githubusercontent.com/${encodeURIComponent(owner)}/${encodeURIComponent(
                  repoName
                )}/${encodeURIComponent(branch)}/${cleanPath}/floorsheet/${encodeURIComponent(item.name)}`;
          const dlRes = await fetch(rawUrl, { headers: authHeaders() });
          if (dlRes.ok) {
            const buf = Buffer.from(await dlRes.arrayBuffer());
            if (buf.length > 0) {
              const target = path.join(localFsDir, item.name);
              const tmp = `${target}.${process.pid}.${Date.now()}.tmp`;
              fs.writeFileSync(tmp, buf);
              fs.renameSync(tmp, target);
              fetchedFiles++;
              try {
                const rawJson = item.name.endsWith('.gz')
                  ? zlib.gunzipSync(buf).toString('utf8')
                  : buf.toString('utf8');
                const parsed = JSON.parse(rawJson);
                if (parsed?.validation && Array.isArray(parsed.contracts) && parsed.contracts.length > 0) {
                  new FloorSheetRepository(getAppDb(store.dataDir)).upsertSession(parsed);
                }
              } catch {
                // ignore malformed floorsheet ingestion
              }
            }
          }
        }
      }
    }
  } catch {
    // Non-fatal floor sheet sync fallback
  }

  // Also pull missing compressed today-price archives under data/today-price/
  try {
    const tpApiUrl = `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(
      repoName
    )}/contents/${cleanPath
      .split('/')
      .map(encodeURIComponent)
      .join('/')}/today-price?ref=${encodeURIComponent(branch)}`;
    const tpListRes = await fetch(tpApiUrl, { headers: authHeaders() });
    if (tpListRes.ok) {
      const tpItems = (await tpListRes.json()) as Array<{
        name?: string;
        type?: string;
        download_url?: string | null;
      }>;
      if (Array.isArray(tpItems)) {
        const localTpDir = path.resolve(store.dataDir, 'today-price');
        if (!fs.existsSync(localTpDir)) fs.mkdirSync(localTpDir, { recursive: true });
        for (const item of tpItems) {
          if (item.type !== 'file' || !item.name) continue;
          const m = item.name.match(/^(\d{4}-\d{2}-\d{2})\.json\.gz$/);
          if (!m) continue;
          const target = path.join(localTpDir, item.name);
          if (!force && fs.existsSync(target)) continue;
          const rawUrl =
            item.download_url &&
            (item.download_url.startsWith('https://raw.githubusercontent.com/') ||
              item.download_url.startsWith('https://api.github.com/'))
              ? item.download_url
              : `https://raw.githubusercontent.com/${encodeURIComponent(owner)}/${encodeURIComponent(
                  repoName
                )}/${encodeURIComponent(branch)}/${cleanPath}/today-price/${encodeURIComponent(item.name)}`;
          const dlRes = await fetch(rawUrl, { headers: authHeaders() });
          if (dlRes.ok) {
            const buf = Buffer.from(await dlRes.arrayBuffer());
            if (buf.length > 0) {
              const tmp = `${target}.${process.pid}.${Date.now()}.tmp`;
              fs.writeFileSync(tmp, buf);
              fs.renameSync(tmp, target);
              fetchedFiles++;
              try {
                const rawJson = zlib.gunzipSync(buf).toString('utf8');
                const parsed = JSON.parse(rawJson);
                if (parsed && Array.isArray(parsed.rows) && parsed.businessDate) {
                  store.repo.saveTodayPriceSnapshot(parsed);
                }
              } catch {
                // ignore malformed today-price archive ingestion
              }
            }
          }
        }
      }
    }
  } catch {
    // Non-fatal today-price archive sync fallback
  }

  return { fetchedFiles, skippedFiles, totalRows, latestDate, errors };
}

export async function pushDayCsvToGitHub(
  store: MarketStore,
  cfg: GitHubSyncConfig,
  dateStr: string
): Promise<{ committed: boolean; message: string }> {
  const headers = authHeaders(true);
  if (!isValidDateStr(dateStr)) {
    throw new Error(`Invalid date: ${dateStr}`);
  }

  const { owner, repoName, branch, cleanPath } = validateGitHubConfig(cfg);
  const localPath = path.resolve(store.dataDir, `${dateStr}.csv`);
  if (!localPath.startsWith(store.dataDir + path.sep) || !fs.existsSync(localPath)) {
    throw new Error(`Local CSV for ${dateStr} not found.`);
  }
  const contentBase64 = fs.readFileSync(localPath).toString('base64');

  const apiUrl = `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(
    repoName
  )}/contents/${cleanPath
    .split('/')
    .map(encodeURIComponent)
    .join('/')}/${encodeURIComponent(`${dateStr}.csv`)}`;

  let sha: string | undefined;
  const checkRes = await fetch(`${apiUrl}?ref=${encodeURIComponent(branch)}`, {
    headers,
  });
  if (checkRes.ok) {
    const existing = (await checkRes.json()) as { sha?: string };
    sha = existing.sha;
  }

  const putRes = await fetch(apiUrl, {
    method: 'PUT',
    headers: {
      ...headers,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      message: `chore(data): update NEPSE share prices for ${dateStr}`,
      content: contentBase64,
      branch,
      ...(sha ? { sha } : {}),
    }),
  });

  if (!putRes.ok) {
    const errText = await putRes.text();
    throw new Error(`GitHub push failed (${putRes.status}): ${errText.slice(0, 180)}`);
  }

  return {
    committed: true,
    message: `Committed ${cleanPath}/${dateStr}.csv to ${owner}/${repoName}@${branch}.`,
  };
}

export function collectDataFiles(
  dataDir: string,
  cleanPath = 'data',
  extraDirs: Array<{ dir: string; prefix: string }> = []
): Array<{ repoPath: string; contentBase64: string; gitSha: string }> {
  const normalizedPrefix = cleanPath.replace(/^\/+|\/+$/g, '') || 'data';
  const ignoredFiles = new Set(['.DS_Store', 'scheduler.json']);
  const ignoredDirs = new Set(['.git', 'node_modules']);
  const files: Array<{ repoPath: string; contentBase64: string; gitSha: string }> = [];

  const collectFromRoot = (dirRoot: string, repoPrefix: string) => {
    const root = path.resolve(dirRoot);
    if (!fs.existsSync(root)) return;

    const walk = (dir: string) => {
      const entries = fs.readdirSync(dir, { withFileTypes: true });
      for (const entry of entries) {
        const full = path.resolve(dir, entry.name);
        if (!full.startsWith(root + path.sep)) continue;
        if (entry.isDirectory()) {
          if (ignoredDirs.has(entry.name)) continue;
          const relDir = path.relative(root, full).replace(/\\/g, '/');
          if (relDir === 'floorsheet/raw' || relDir.startsWith('floorsheet/raw/')) continue;
          walk(full);
        } else if (entry.isFile()) {
          if (ignoredFiles.has(entry.name)) continue;
          if (
            entry.name.startsWith('.env') ||
            entry.name.endsWith('.log') ||
            entry.name.endsWith('.tmp') ||
            /\.sqlite(-wal|-shm|-journal)?$/i.test(entry.name)
          ) {
            continue;
          }
          const stat = fs.statSync(full);
          if (stat.size > 25 * 1024 * 1024) continue;
          const buf = fs.readFileSync(full);
          const rel = path.relative(root, full).replace(/\\/g, '/');
          if (!rel || rel.startsWith('..')) continue;
          const gitSha = crypto
            .createHash('sha1')
            .update(`blob ${buf.length}\0`)
            .update(buf)
            .digest('hex');
          files.push({
            repoPath: `${repoPrefix}/${rel}`,
            contentBase64: buf.toString('base64'),
            gitSha,
          });
        }
      }
    };

    walk(root);
  };

  collectFromRoot(dataDir, normalizedPrefix);
  for (const extra of extraDirs) {
    const cleanExtraPrefix = extra.prefix.replace(/^\/+|\/+$/g, '');
    if (cleanExtraPrefix) {
      collectFromRoot(extra.dir, cleanExtraPrefix);
    }
  }

  return files.sort((a, b) => a.repoPath.localeCompare(b.repoPath));
}

let dataPushChain: Promise<unknown> = Promise.resolve();

function enqueueDataPush<T>(task: () => Promise<T>): Promise<T> {
  const next = dataPushChain.then(task, task);
  dataPushChain = next.catch(() => undefined);
  return next;
}

export async function pushDataDirectoryToGitHub(
  dataDir: string,
  cfg: GitHubSyncConfig,
  commitMessage?: string
): Promise<GitHubPushDataResult> {
  return enqueueDataPush(async () => {
    try {
      getAppDb(dataDir).checkpointWal();
    } catch {
      // ignore if DB not initialized
    }
    const headers = authHeaders(true);
    const { owner, repoName, branch, cleanPath } = validateGitHubConfig(cfg);
    const siblingRegArchive = path.resolve(dataDir, '..', 'regulatory-archive');
    const extraDirs =
      cleanPath === 'data' && fs.existsSync(siblingRegArchive)
        ? [{ dir: siblingRegArchive, prefix: 'regulatory-archive' }]
        : [];
    const localFiles = collectDataFiles(dataDir, cleanPath, extraDirs);

    if (localFiles.length === 0) {
      return {
        committed: false,
        commitSha: null,
        filesChanged: 0,
        totalDataFiles: 0,
        message: 'No data files found to push.',
      };
    }

    const refRes = await fetch(
      `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(
        repoName
      )}/git/ref/heads/${encodeURIComponent(branch)}`,
      { headers }
    );
    if (!refRes.ok) {
      const errText = await refRes.text();
      throw new Error(
        `Branch ${owner}/${repoName}@${branch} lookup failed (${refRes.status}): ${errText.slice(0, 160)}`
      );
    }
    const refData = (await refRes.json()) as { object?: { sha?: string } };
    const parentCommitSha = refData.object?.sha;
    if (!parentCommitSha) {
      throw new Error(`Could not resolve HEAD commit for ${owner}/${repoName}@${branch}.`);
    }

    const commitMetaRes = await fetch(
      `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(
        repoName
      )}/git/commits/${encodeURIComponent(parentCommitSha)}`,
      { headers }
    );
    if (!commitMetaRes.ok) {
      const errText = await commitMetaRes.text();
      throw new Error(`Commit lookup failed (${commitMetaRes.status}): ${errText.slice(0, 160)}`);
    }
    const commitMeta = (await commitMetaRes.json()) as { tree?: { sha?: string } };
    const parentTreeSha = commitMeta.tree?.sha;
    if (!parentTreeSha) {
      throw new Error(`Could not resolve base tree SHA for ${owner}/${repoName}@${branch}.`);
    }

    const existingBlobShas = new Map<string, string>();
    const prevTreeRes = await fetch(
      `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(
        repoName
      )}/git/trees/${encodeURIComponent(parentTreeSha)}?recursive=1`,
      { headers }
    );
    if (prevTreeRes.ok) {
      const prevTreeData = (await prevTreeRes.json()) as {
        truncated?: boolean;
        tree?: Array<{ path?: string; type?: string; sha?: string }>;
      };
      if (!prevTreeData.truncated && Array.isArray(prevTreeData.tree)) {
        for (const entry of prevTreeData.tree) {
          if (entry.type === 'blob' && entry.path && entry.sha) {
            existingBlobShas.set(entry.path, entry.sha);
          }
        }
      }
    }

    const changedFiles = localFiles.filter(
      (file) => existingBlobShas.get(file.repoPath) !== file.gitSha
    );

    if (changedFiles.length === 0) {
      return {
        committed: false,
        commitSha: parentCommitSha,
        filesChanged: 0,
        totalDataFiles: localFiles.length,
        message: `GitHub ${cleanPath}/ is already up to date (${localFiles.length} file(s) matched).`,
      };
    }

    const uploadedEntries: Array<{ path: string; mode: '100644'; type: 'blob'; sha: string }> = [];
    const batchSize = 4;
    for (let i = 0; i < changedFiles.length; i += batchSize) {
      const batch = changedFiles.slice(i, i + batchSize);
      const created = await Promise.all(
        batch.map(async (file) => {
          let blobRes: Response | null = null;
          for (let attempt = 0; attempt < 4; attempt++) {
            blobRes = await fetch(
              `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(
                repoName
              )}/git/blobs`,
              {
                method: 'POST',
                headers: { ...headers, 'Content-Type': 'application/json' },
                body: JSON.stringify({
                  content: file.contentBase64,
                  encoding: 'base64',
                }),
              }
            );
            if (blobRes.status !== 409 && blobRes.status !== 403 && blobRes.status !== 429) break;
            const retryAfter = Number(blobRes.headers.get('retry-after') || '0');
            const waitMs =
              Number.isFinite(retryAfter) && retryAfter > 0
                ? Math.min(30_000, retryAfter * 1000)
                : 1500 * Math.pow(2, attempt);
            await new Promise((r) => setTimeout(r, waitMs));
          }
          if (!blobRes || !blobRes.ok) {
            const errText = blobRes ? await blobRes.text() : 'no response';
            throw new Error(
              `Blob upload failed for ${file.repoPath} (${blobRes?.status ?? 0}): ${errText.slice(0, 140)}`
            );
          }
          const blob = (await blobRes.json()) as { sha: string };
          return {
            path: file.repoPath,
            mode: '100644' as const,
            type: 'blob' as const,
            sha: blob.sha,
          };
        })
      );
      uploadedEntries.push(...created);
    }

    const treeRes = await fetch(
      `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(
        repoName
      )}/git/trees`,
      {
        method: 'POST',
        headers: { ...headers, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          base_tree: parentTreeSha,
          tree: uploadedEntries,
        }),
      }
    );
    if (!treeRes.ok) {
      const errText = await treeRes.text();
      throw new Error(`Tree update failed (${treeRes.status}): ${errText.slice(0, 180)}`);
    }
    const treeData = (await treeRes.json()) as { sha: string };

    const msg =
      commitMessage?.trim() ||
      `chore(data): update ${changedFiles.length} NEPSE data & knowledge base file(s)`;

    const commitRes = await fetch(
      `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(
        repoName
      )}/git/commits`,
      {
        method: 'POST',
        headers: { ...headers, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          message: msg,
          tree: treeData.sha,
          parents: [parentCommitSha],
        }),
      }
    );
    if (!commitRes.ok) {
      const errText = await commitRes.text();
      throw new Error(`Commit creation failed (${commitRes.status}): ${errText.slice(0, 180)}`);
    }
    const commitData = (await commitRes.json()) as { sha: string };

    const patchRes = await fetch(
      `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(
        repoName
      )}/git/refs/heads/${encodeURIComponent(branch)}`,
      {
        method: 'PATCH',
        headers: { ...headers, 'Content-Type': 'application/json' },
        body: JSON.stringify({ sha: commitData.sha, force: false }),
      }
    );
    if (!patchRes.ok) {
      const errText = await patchRes.text();
      throw new Error(`Branch update failed (${patchRes.status}): ${errText.slice(0, 180)}`);
    }

    return {
      committed: true,
      commitSha: commitData.sha,
      filesChanged: changedFiles.length,
      totalDataFiles: localFiles.length,
      message: `Pushed ${changedFiles.length} updated file(s) under ${cleanPath}/ to ${owner}/${repoName}@${branch}.`,
    };
  });
}

const WORKFLOW_FILE_RE = /^[A-Za-z0-9_.-]+\.ya?ml$/;

export async function dispatchGitHubWorkflow(
  repo: string,
  workflowFile: string,
  branch = 'main'
): Promise<{ dispatched: boolean; message: string }> {
  const headers = authHeaders(true);
  const cleanRepo = (repo || '').trim();
  if (!REPO_RE.test(cleanRepo)) {
    throw new Error('GitHub repository must be in "owner/repo" format.');
  }
  const cleanFile = (workflowFile || '').trim();
  if (!WORKFLOW_FILE_RE.test(cleanFile)) {
    throw new Error('Invalid workflow file name.');
  }
  const cleanBranch = (branch || 'main').trim();
  if (!BRANCH_RE.test(cleanBranch) || cleanBranch.includes('..')) {
    throw new Error('Invalid branch name.');
  }

  const [owner, repoName] = cleanRepo.split('/');
  const res = await fetch(
    `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(
      repoName
    )}/actions/workflows/${encodeURIComponent(cleanFile)}/dispatches`,
    {
      method: 'POST',
      headers: {
        ...headers,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ ref: cleanBranch }),
    }
  );

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`Workflow dispatch failed (${res.status}): ${errText.slice(0, 180)}`);
  }

  return {
    dispatched: true,
    message: `Dispatched ${cleanFile} on ${cleanRepo}@${cleanBranch}.`,
  };
}
