import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const REVIEW_PROMPT =
  '你是资深代码评审专家。附件是某个 GitLab MR 的 unified diff，请基于 diff 内容进行代码评审，' +
  '用中文输出一份 Markdown 报告，结构如下：\n' +
  '## 总体评价\n（两三句话概括这次改动做了什么、整体质量如何）\n' +
  '## 问题清单\n（按严重程度分级列出：🔴 严重问题 / 🟡 建议改进 / 🟢 轻微问题；每条注明文件路径与大致位置，说明原因和修改建议）\n' +
  '## 改进建议\n（架构、可维护性、性能、测试覆盖等层面的建议）\n' +
  '要求：只基于 diff 中能看到的内容评审，不要臆测未展示的代码；没有问题的维度不要强行输出；语言简洁、直接给出可执行的结论。';

function stripAnsi(text) {
  return String(text || '')
    .replace(/\x1b\[[0-9;]*[A-Za-z]/g, '')
    .replace(/\x1b\][^\x07]*\x07/g, '');
}

function cleanOutput(text) {
  const lines = stripAnsi(text).split('\n');
  while (
    lines.length &&
    (!lines[0].trim() ||
      lines[0].trim().startsWith('>') ||
      /^\[0?m?$/i.test(lines[0].trim()))
  ) {
    lines.shift();
  }
  return lines.join('\n').trim();
}

export function runOpencodeReview(diffText, { model, timeoutMs = 300000, onLog, signal } = {}) {
  return new Promise((resolve, reject) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'oc-review-'));
    const diffFile = path.join(dir, 'mr.diff');
    fs.writeFileSync(diffFile, diffText);

    const args = ['run', REVIEW_PROMPT];
    if (model) args.push('--model', model);
    args.push('--file', diffFile);

    const child = spawn('opencode', args, {
      cwd: dir,
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    let out = '';
    let errOut = '';
    let outBuf = '';
    let errBuf = '';
    let settled = false;

    const pump = (chunk, bufRef, isErr) => {
      bufRef.buffer += chunk;
      const lines = bufRef.buffer.split('\n');
      bufRef.buffer = lines.pop();
      for (const line of lines) {
        const clean = stripAnsi(line).trimEnd();
        if (!clean.trim()) continue;
        if (isErr) errOut += line + '\n';
        else out += line + '\n';
        if (onLog && clean.trim()) onLog(clean);
      }
    };
    const outRef = { buffer: '' };
    const errRef = { buffer: '' };

    child.stdout.on('data', (d) => pump(d.toString(), outRef, false));
    child.stderr.on('data', (d) => pump(d.toString(), errRef, true));

    const fail = (e) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      fs.rmSync(dir, { recursive: true, force: true });
      reject(e);
    };

    const timer = setTimeout(() => {
      try { child.kill('SIGKILL'); } catch {}
      fail(new Error(`AI review 超时（超过 ${Math.round(timeoutMs / 1000)} 秒），可在 .env 中调大 REVIEW_TIMEOUT_MS`));
    }, timeoutMs);

    if (signal) {
      if (signal.aborted) return fail(new Error('客户端已断开'));
      signal.addEventListener(
        'abort',
        () => {
          try { child.kill('SIGKILL'); } catch {}
        },
        { once: true }
      );
    }

    child.on('error', (e) => {
      if (e.code === 'ENOENT') return fail(new Error('未找到 opencode 命令，请先安装并确保在 PATH 中'));
      fail(new Error(`opencode 启动失败：${e.message}`));
    });

    child.on('close', (code) => {
      if (settled) return;
      const cleaned = cleanOutput(out);
      if (code !== 0 && !cleaned) {
        return fail(new Error(`opencode 运行失败(code ${code})：${stripAnsi(errOut).trim().slice(0, 500) || '无错误输出'}`));
      }
      if (!cleaned) return fail(new Error('opencode 未返回任何内容'));
      clearTimeout(timer);
      settled = true;
      fs.rmSync(dir, { recursive: true, force: true });
      resolve(cleaned);
    });
  });
}
