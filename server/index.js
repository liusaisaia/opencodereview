import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { parseMrUrl, fetchMrInfo, fetchMrChanges, collectDiffs } from './gitlab.js';
import { runOpencodeReview } from './opencode.js';
import { buildMockResult } from './mock.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const envFile = path.join(__dirname, '..', '.env');
if (fs.existsSync(envFile)) {
  for (const line of fs.readFileSync(envFile, 'utf8').split('\n')) {
    const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/.exec(line);
    if (m && !(m[1] in process.env)) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
}

const PORT = Number(process.env.PORT) || 3456;
const TIMEOUT_MS = Number(process.env.REVIEW_TIMEOUT_MS) || 300000;
const MODEL = process.env.OPENCODE_MODEL || '';
const HAS_TOKEN = !!process.env.GITLAB_TOKEN;

const app = express();
app.use(express.json({ limit: '1mb' }));
app.use(express.static(path.join(__dirname, '..', 'public')));

app.get('/api/health', (_req, res) => {
  res.json({ ok: true, mock: !HAS_TOKEN, model: MODEL || 'auto', timeoutMs: TIMEOUT_MS });
});

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function sseHandshake(res) {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache',
    Connection: 'keep-alive',
  });
  const send = (event, data) => {
    try {
      res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    } catch {}
  };
  return send;
}

app.get('/api/review/stream', async (req, res) => {
  const send = sseHandshake(res);
  const ac = new AbortController();
  let closed = false;
  req.on('close', () => {
    closed = true;
    ac.abort();
  });
  const heartbeat = setInterval(() => {
    if (!closed) {
      try { res.write(': ping\n\n'); } catch {}
    }
  }, 15000);

  const t0 = Date.now();
  const stageTimes = {};

  const stage = async (id, fn) => {
    if (closed) throw new Error('__closed__');
    send('stage', { id, status: 'active' });
    const s = Date.now();
    try {
      const detail = await fn();
      stageTimes[id] = Date.now() - s;
      send('stage', { id, status: 'done', ms: stageTimes[id], detail: detail || '' });
      return detail;
    } catch (e) {
      stageTimes[id] = Date.now() - s;
      send('stage', { id, status: 'error', ms: stageTimes[id] });
      throw e;
    }
  };

  try {
    let parsed;
    await stage('parse', async () => {
      parsed = parseMrUrl(req.query.url);
      if (!parsed) {
        throw new Error('无法识别 MR 链接，格式应为 https://gitlab.example.com/group/project/-/merge_requests/123');
      }
      return `${parsed.projectPath} !${parsed.iid}`;
    });

    if (!HAS_TOKEN) {
      const mock = buildMockResult(parsed);
      pushMockStages: {
        send('log', { text: '未检测到 GITLAB_TOKEN，进入演示模式' });
        send('stage', { id: 'fetch_mr', status: 'active' });
        await sleep(500);
        if (closed) break pushMockStages;
        send('mr', mock.mr);
        send('stage', { id: 'fetch_mr', status: 'done', ms: 500, detail: '演示数据' });
        send('stage', { id: 'diff', status: 'active' });
        for (const f of mock.files.slice(0, 4)) {
          await sleep(160);
          if (closed) break pushMockStages;
          send('log', { text: `[模拟] Δ ${f.path} +${f.additions} -${f.deletions}` });
        }
        if (mock.files.length > 4) {
          await sleep(150);
          if (closed) break pushMockStages;
          send('log', { text: `[模拟] ... 其余 ${mock.files.length - 4} 个文件省略` });
        }
        await sleep(250);
        if (closed) break pushMockStages;
        send('files', { stats: mock.stats, files: mock.files });
        send('log', { text: '[模拟] Diff 汇总完成：8 个文件，+554 -122' });
        send('stage', { id: 'diff', status: 'done', ms: 1200, detail: '8 文件 · 17.6KB' });
        send('stage', { id: 'analyze', status: 'active' });
        await sleep(700);
        if (closed) break pushMockStages;
        send('log', { text: '[模拟] 调用本机 opencode（自动选择模型）...' });
        await sleep(800);
        if (closed) break pushMockStages;
        send('log', { text: '[模拟] 已读取 Diff（17.6KB），开始逐文件分析 ...' });
        await sleep(900);
        if (closed) break pushMockStages;
        send('log', { text: '[模拟] AI 正在生成评审报告 ...' });
        await sleep(1100);
        if (closed) break pushMockStages;
        send('stage', { id: 'analyze', status: 'done', ms: 2800, detail: '模拟分析' });
        send('stage', { id: 'report', status: 'done', ms: 240, detail: '' });
        send('result', mock);
        send('done', {});
      }
    } else {
      const mr = await stage('fetch_mr', async () => {
        send('log', { text: `GET ${parsed.host}/api/v4/.../merge_requests/${parsed.iid}` });
        const info = await fetchMrInfo(parsed, process.env.GITLAB_TOKEN);
        send('mr', info);
        return `${info.title} · ${info.author}`;
      });
      send('log', { text: `MR：${mr}` });

      const { diffText, stats, files } = await stage('diff', async () => {
        send('log', { text: '拉取变更文件 diff ...' });
        const changes = await fetchMrChanges(parsed, process.env.GITLAB_TOKEN);
        if (!changes.length) throw new Error('该 MR 没有任何代码变更，无需评审');
        const collected = collectDiffs(changes);
        send('files', { stats: collected.stats, files: collected.files });
        for (const f of collected.files.slice(0, 12)) {
          send('log', { text: `  Δ ${f.path} +${f.additions} -${f.deletions}` });
        }
        if (collected.files.length > 12) send('log', { text: `  ... 其余 ${collected.files.length - 12} 个文件省略` });
        return `${collected.stats.filesChanged} 文件 / ${Math.round(collected.diffText.length / 1024)}KB`;
      });

      let analyzeStart = Date.now();
      send('stage', { id: 'analyze', status: 'active' });
      const tick = setInterval(() => {
        if (!closed) send('analyze_tick', { seconds: Math.round((Date.now() - analyzeStart) / 1000) });
      }, 2000);

      let review;
      try {
        review = await runOpencodeReview(diffText, {
          model: MODEL || undefined,
          timeoutMs: TIMEOUT_MS,
          signal: ac.signal,
          onLog: (line) => {
            if (!closed) send('log', { text: `[opencode] ${line.slice(0, 160)}` });
          },
        });
      } finally {
        clearInterval(tick);
      }
      if (closed) return;

      stageTimes.analyze = Date.now() - analyzeStart;
      send('stage', { id: 'analyze', status: 'done', ms: stageTimes.analyze, detail: MODEL || '默认模型' });

      await stage('report', async () => '');
      send('result', { mock: false, mr, stats, files, review });
      send('log', { text: `完成，总耗时 ${((Date.now() - t0) / 1000).toFixed(1)}s` });
      send('done', {});
    }
  } catch (e) {
    if (e.message !== '__closed__' && !closed) {
      send('error', { message: e.message || String(e) });
      send('done', {});
    }
  } finally {
    clearInterval(heartbeat);
    try { res.end(); } catch {}
  }
});

app.listen(PORT, () => {
  console.log(`OpenCode Review 已启动: http://localhost:${PORT}`);
  console.log(`模式: ${HAS_TOKEN ? '真实评审' : '演示模式（未配置 GITLAB_TOKEN）'} | 模型: ${MODEL || 'auto'}`);
});
