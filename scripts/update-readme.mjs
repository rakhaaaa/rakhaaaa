import { readFile, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const README_PATH = resolve(__dirname, '..', 'README.md');

const MEANINGFUL_EVENTS = new Set([
  'PushEvent',
  'PullRequestEvent',
  'IssuesEvent',
  'CreateEvent',
  'ReleaseEvent',
  'WatchEvent',
]);

function parseArgs(argv) {
  const args = {
    user: process.env.GITHUB_USER || '',
    dryRun: false,
    mock: false,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === '--dry-run') {
      args.dryRun = true;
    } else if (token === '--mock') {
      args.mock = true;
    } else if (token === '--user' && argv[i + 1]) {
      args.user = argv[i + 1];
      i += 1;
    } else if (token.startsWith('--user=')) {
      args.user = token.slice('--user='.length);
    }
  }

  return args;
}

async function fetchJson(url, token) {
  const headers = {
    Accept: 'application/vnd.github+json',
    'User-Agent': 'github-profile-readme-updater',
    'X-GitHub-Api-Version': '2022-11-28',
  };

  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }

  const response = await fetch(url, { headers });
  if (!response.ok) {
    const body = await response.text().catch(() => '');
    throw new Error(`GitHub API ${response.status} for ${url}: ${body.slice(0, 200)}`);
  }
  return response.json();
}

function getMockData(user) {
  const handle = user || 'octocat';
  return {
    profile: {
      login: handle,
      public_repos: 24,
      followers: 142,
      created_at: '2021-06-16T13:24:55Z',
    },
    repos: [
      { name: 'api-gateway', fork: false, stargazers_count: 48, language: 'TypeScript' },
      { name: 'cli-toolkit', fork: false, stargazers_count: 31, language: 'Go' },
      { name: 'web-dashboard', fork: false, stargazers_count: 19, language: 'TypeScript' },
      { name: 'worker-queue', fork: false, stargazers_count: 14, language: 'Go' },
      { name: 'pg-migrator', fork: false, stargazers_count: 9, language: 'JavaScript' },
      { name: 'dotfiles', fork: false, stargazers_count: 6, language: 'Shell' },
      { name: 'ui-primitives', fork: false, stargazers_count: 12, language: 'TypeScript' },
    ],
    events: [
      {
        type: 'PushEvent',
        repo: { name: `${handle}/api-gateway` },
        payload: { size: 3, commits: [{}, {}, {}] },
        created_at: '2026-12-09T14:20:00Z',
      },
      {
        type: 'PullRequestEvent',
        repo: { name: `${handle}/cli-toolkit` },
        payload: { action: 'opened', pull_request: { number: 18, title: 'Add JSON output flag' } },
        created_at: '2026-12-08T09:15:00Z',
      },
      {
        type: 'ReleaseEvent',
        repo: { name: `${handle}/cli-toolkit` },
        payload: { release: { tag_name: 'v1.4.0' } },
        created_at: '2026-12-07T18:40:00Z',
      },
      {
        type: 'IssuesEvent',
        repo: { name: `${handle}/web-dashboard` },
        payload: { action: 'closed', issue: { number: 42 } },
        created_at: '2026-12-06T11:05:00Z',
      },
      {
        type: 'CreateEvent',
        repo: { name: `${handle}/worker-queue` },
        payload: { ref_type: 'repository' },
        created_at: '2026-12-05T07:50:00Z',
      },
    ],
  };
}

function buildProgressBar(pct, width = 10) {
  const filled = Math.max(0, Math.min(width, Math.round((pct / 100) * width)));
  return `${'█'.repeat(filled)}${'░'.repeat(width - filled)}`;
}

function computeStatsMarkdown(profile, repos) {
  const owned = repos.filter((r) => !r.fork);
  const pool = owned.length > 0 ? owned : repos;

  const totalStars = pool.reduce((sum, repo) => sum + (repo.stargazers_count || 0), 0);

  const langCounts = new Map();
  let langTotal = 0;
  for (const repo of pool) {
    if (!repo.language) continue;
    langCounts.set(repo.language, (langCounts.get(repo.language) || 0) + 1);
    langTotal += 1;
  }

  const topLangs = [...langCounts.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 4)
    .map(([lang, count]) => {
      const pct = langTotal > 0 ? Math.round((count / langTotal) * 100) : 0;
      return `\`${lang}\` ${buildProgressBar(pct)} ${pct}%`;
    });

  const langSummary = topLangs.length > 0 ? topLangs.join(' · ') : 'No language data yet';
  const followers = profile.followers ?? 0;
  const memberSince = profile.created_at ? profile.created_at.slice(0, 4) : '-';

  const columns = [
    { header: 'Public Repos', align: ':---:', value: `**${profile.public_repos ?? 0}**` },
  ];

  if (totalStars > 0) {
    columns.push({ header: 'Total Stars', align: ':---:', value: `**${totalStars}**` });
  }

  if (followers > 0) {
    columns.push({ header: 'Followers', align: ':---:', value: `**${followers}**` });
  }

  columns.push({ header: 'Member Since', align: ':---:', value: `**${memberSince}**` });
  columns.push({ header: 'Top Languages', align: ':---', value: langSummary });

  const headerRow = `| ${columns.map((c) => c.header).join(' | ')} |`;
  const alignRow = `|${columns.map((c) => c.align).join('|')}|`;
  const valueRow = `| ${columns.map((c) => c.value).join(' | ')} |`;

  return [headerRow, alignRow, valueRow].join('\n');
}

function formatEventLine(event) {
  const date = (event.created_at || '').slice(0, 10) || 'unknown-date';
  const repoFull = event.repo?.name || 'unknown/repo';
  const repoLink = `[${repoFull}](https://github.com/${repoFull})`;
  const payload = event.payload || {};

  switch (event.type) {
    case 'PushEvent': {
      const count = payload.size || (Array.isArray(payload.commits) ? payload.commits.length : 1);
      const unit = count === 1 ? 'commit' : 'commits';
      return `- \`${date}\` Pushed ${count} ${unit} to ${repoLink}`;
    }
    case 'PullRequestEvent': {
      const action = payload.action || 'updated';
      const num = payload.pull_request?.number ? ` #${payload.pull_request.number}` : '';
      return `- \`${date}\` ${capitalize(action)} PR${num} in ${repoLink}`;
    }
    case 'IssuesEvent': {
      const action = payload.action || 'updated';
      const num = payload.issue?.number ? ` #${payload.issue.number}` : '';
      return `- \`${date}\` ${capitalize(action)} issue${num} in ${repoLink}`;
    }
    case 'CreateEvent': {
      const refType = payload.ref_type || 'branch';
      return `- \`${date}\` Created ${refType} in ${repoLink}`;
    }
    case 'ReleaseEvent': {
      const tag = payload.release?.tag_name ? ` ${payload.release.tag_name}` : '';
      return `- \`${date}\` Published release${tag} in ${repoLink}`;
    }
    case 'WatchEvent':
      return `- \`${date}\` Starred ${repoLink}`;
    default:
      return `- \`${date}\` Activity in ${repoLink}`;
  }
}

function capitalize(str) {
  if (!str) return '';
  return str.charAt(0).toUpperCase() + str.slice(1);
}

function computeActivityMarkdown(events) {
  const filtered = (events || []).filter((ev) => MEANINGFUL_EVENTS.has(ev.type)).slice(0, 5);
  if (filtered.length === 0) {
    return '- No recent public GitHub activity in the last 30 events.';
  }
  return filtered.map(formatEventLine).join('\n');
}

function formatTimestampUtc(date = new Date()) {
  const yyyy = date.getUTCFullYear();
  const mm = String(date.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(date.getUTCDate()).padStart(2, '0');
  const hh = String(date.getUTCHours()).padStart(2, '0');
  const min = String(date.getUTCMinutes()).padStart(2, '0');
  return `Last synced: ${yyyy}-${mm}-${dd} ${hh}:${min} UTC`;
}

function replaceSection(content, name, replacement) {
  const startMarker = `<!-- ${name}:START -->`;
  const endMarker = `<!-- ${name}:END -->`;

  const startIdx = content.indexOf(startMarker);
  const endIdx = content.indexOf(endMarker);

  if (startIdx === -1 || endIdx === -1 || endIdx < startIdx) {
    throw new Error(`Missing or malformed markers for ${name} in README.md`);
  }

  const before = content.slice(0, startIdx + startMarker.length);
  const after = content.slice(endIdx);
  return `${before}\n${replacement}\n${after}`;
}

async function main() {
  const { user, dryRun, mock } = parseArgs(process.argv.slice(2));
  const targetUser = user || (mock ? 'octocat' : '');

  if (!targetUser) {
    throw new Error('GITHUB_USER env var or --user <username> argument is required.');
  }

  let profile;
  let repos;
  let events;

  if (mock) {
    ({ profile, repos, events } = getMockData(targetUser));
  } else {
    const token = process.env.GITHUB_TOKEN || '';
    const encodedUser = encodeURIComponent(targetUser);
    [profile, repos, events] = await Promise.all([
      fetchJson(`https://api.github.com/users/${encodedUser}`, token),
      fetchJson(`https://api.github.com/users/${encodedUser}/repos?per_page=100&type=owner&sort=updated`, token),
      fetchJson(`https://api.github.com/users/${encodedUser}/events/public?per_page=30`, token),
    ]);
  }

  const statsMd = computeStatsMarkdown(profile, repos);
  const activityMd = computeActivityMarkdown(events);
  const updatedMd = formatTimestampUtc();

  const currentReadme = await readFile(README_PATH, 'utf8');

  let nextReadme = replaceSection(currentReadme, 'AUTO-STATS', statsMd);
  nextReadme = replaceSection(nextReadme, 'AUTO-ACTIVITY', activityMd);
  nextReadme = replaceSection(nextReadme, 'AUTO-UPDATED', updatedMd);

  if (dryRun) {
    console.log('=== DRY RUN: AUTO-STATS ===');
    console.log(statsMd);
    console.log('\n=== DRY RUN: AUTO-ACTIVITY ===');
    console.log(activityMd);
    console.log('\n=== DRY RUN: AUTO-UPDATED ===');
    console.log(updatedMd);
    return;
  }

  if (nextReadme === currentReadme) {
    console.log('README.md is already up to date. No changes written.');
    return;
  }

  await writeFile(README_PATH, nextReadme, 'utf8');
  console.log(`Updated README.md for @${targetUser}.`);
}

main().catch((err) => {
  console.error(`[update-readme] ${err.message}`);
  process.exitCode = 1;
});
