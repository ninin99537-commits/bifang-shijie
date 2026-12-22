// 零依赖 Chrome DevTools Protocol 客户端：仅供预览台截图与测量使用，不进入扩展产物。
// 需要 Node 22+（内置 WebSocket）与本机 Chrome / Edge。
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function findChrome() {
  const env = process.env.CHROME_PATH || process.env.PUPPETEER_EXECUTABLE_PATH;
  if (env && existsSync(env)) return env;
  const pf = process.env.PROGRAMFILES || 'C:\\Program Files';
  const pf86 = process.env['PROGRAMFILES(X86)'] || 'C:\\Program Files (x86)';
  const local = process.env.LOCALAPPDATA || '';
  const candidates = [
    join(pf, 'Google/Chrome/Application/chrome.exe'),
    join(pf86, 'Google/Chrome/Application/chrome.exe'),
    join(local, 'Google/Chrome/Application/chrome.exe'),
    join(pf86, 'Microsoft/Edge/Application/msedge.exe'),
    join(pf, 'Microsoft/Edge/Application/msedge.exe'),
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
  ];
  return candidates.find((c) => c && existsSync(c)) ?? null;
}

export async function launch({ width = 1440, height = 900 } = {}) {
  const exe = findChrome();
  if (!exe) throw new Error('未找到 Chrome / Edge，可用 CHROME_PATH 指定可执行文件路径');
  const dir = mkdtempSync(join(tmpdir(), 'ew-chrome-'));
  const proc = spawn(
    exe,
    [
      '--headless=new',
      '--remote-debugging-port=0',
      `--user-data-dir=${dir}`,
      '--no-first-run',
      '--no-default-browser-check',
      '--mute-audio',
      '--hide-scrollbars',
      '--disable-background-timer-throttling',
      '--disable-renderer-backgrounding',
      '--disable-backgrounding-occluded-windows',
      '--disable-features=Translate,MediaRouter',
      '--force-color-profile=srgb',
      `--window-size=${width},${height}`,
      'about:blank',
    ],
    { stdio: ['ignore', 'ignore', 'pipe'] },
  );

  const wsUrl = await new Promise((resolve, reject) => {
    let buf = '';
    const timer = setTimeout(() => reject(new Error('Chrome 启动超时')), 20_000);
    proc.stderr.on('data', (d) => {
      buf += d.toString();
      const m = buf.match(/DevTools listening on (ws:\/\/\S+)/);
      if (m) {
        clearTimeout(timer);
        resolve(m[1]);
      }
    });
    proc.on('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`Chrome 提前退出（${code}）\n${buf.slice(-400)}`));
    });
  });

  const ws = new WebSocket(wsUrl);
  await new Promise((res, rej) => {
    ws.onopen = res;
    ws.onerror = () => rej(new Error('CDP 连接失败'));
  });

  let nextId = 1;
  const pending = new Map();
  const handlers = new Map();

  ws.onmessage = (ev) => {
    const msg = JSON.parse(typeof ev.data === 'string' ? ev.data : Buffer.from(ev.data).toString());
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject, timer } = pending.get(msg.id);
      pending.delete(msg.id);
      clearTimeout(timer);
      if (msg.error) reject(new Error(msg.error.message));
      else resolve(msg.result);
      return;
    }
    if (!msg.method) return;
    const fns = handlers.get(`${msg.sessionId ?? ''}|${msg.method}`);
    if (fns) for (const fn of [...fns]) fn(msg.params);
  };

  const send = (method, params = {}, sessionId, timeoutMs = 30_000) =>
    new Promise((resolve, reject) => {
      const id = nextId++;
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`CDP 超时：${method}`));
      }, timeoutMs);
      pending.set(id, { resolve, reject, timer });
      ws.send(JSON.stringify(sessionId ? { id, method, params, sessionId } : { id, method, params }));
    });

  const on = (sessionId, method, fn) => {
    const key = `${sessionId ?? ''}|${method}`;
    if (!handlers.has(key)) handlers.set(key, new Set());
    handlers.get(key).add(fn);
    return () => handlers.get(key)?.delete(fn);
  };

  return {
    async newPage({ width: w = 1440, height: h = 900, dsf = 1, mobile = false } = {}) {
      const { targetId } = await send('Target.createTarget', { url: 'about:blank', newWindow: true });
      const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
      const page = { consoleErrors: [], viewport: { width: w, height: h } };
      const psend = (method, params, timeoutMs) => send(method, params, sessionId, timeoutMs);

      on(sessionId, 'Runtime.exceptionThrown', (p) =>
        page.consoleErrors.push(
          (p.exceptionDetails?.exception?.description ?? p.exceptionDetails?.text ?? '').slice(0, 300),
        ),
      );
      on(sessionId, 'Runtime.consoleAPICalled', (p) => {
        if (p.type !== 'error') return;
        page.consoleErrors.push(p.args.map((a) => a.value ?? a.description ?? '').join(' ').slice(0, 300));
      });

      await psend('Page.enable');
      await psend('Runtime.enable');
      await psend('Emulation.setDeviceMetricsOverride', {
        width: w,
        height: h,
        deviceScaleFactor: dsf,
        mobile,
      });
      await psend('Emulation.setTouchEmulationEnabled', { enabled: mobile });

      page.send = psend;
      page.emulate = (features) => psend('Emulation.setEmulatedMedia', { features });
      page.setViewport = (v) =>
        psend('Emulation.setDeviceMetricsOverride', {
          width: v.width,
          height: v.height,
          deviceScaleFactor: v.dsf ?? 1,
          mobile: v.mobile ?? false,
        });

      page.goto = async (url, { timeoutMs = 25_000, settleMs = 800 } = {}) => {
        let markLoaded;
        const loaded = new Promise((r) => {
          markLoaded = r;
        });
        const off = on(sessionId, 'Page.loadEventFired', markLoaded);
        const nav = await psend('Page.navigate', { url }, timeoutMs).catch((e) => ({ errorText: e.message }));
        if (nav.errorText && !/ERR_ABORTED/.test(nav.errorText)) {
          off();
          throw new Error(`navigate: ${nav.errorText}`);
        }
        const how = await Promise.race([loaded.then(() => 'load'), sleep(timeoutMs).then(() => 'timeout')]);
        off();
        await sleep(settleMs);
        return how;
      };

      page.eval = async (fnOrExpr, arg) => {
        const expression =
          typeof fnOrExpr === 'function'
            ? `(${fnOrExpr.toString()})(${arg === undefined ? '' : JSON.stringify(arg)})`
            : fnOrExpr;
        const r = await psend('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
        if (r.exceptionDetails) {
          throw new Error(
            `page eval: ${r.exceptionDetails.exception?.description ?? r.exceptionDetails.text}`,
          );
        }
        return r.result?.value;
      };

      page.screenshot = async ({ path, format = 'jpeg', quality = 82, fullPage = false, clip } = {}) => {
        const params = { format, captureBeyondViewport: fullPage };
        if (format !== 'png') params.quality = quality;
        if (fullPage) {
          const m = await psend('Page.getLayoutMetrics');
          const s = m.cssContentSize ?? m.contentSize;
          params.clip = {
            x: 0,
            y: 0,
            width: Math.ceil(s.width),
            height: Math.min(Math.ceil(s.height), 16_000),
            scale: 1,
          };
        } else if (clip) {
          params.clip = { scale: 1, ...clip };
        }
        const { data } = await psend('Page.captureScreenshot', params, 45_000);
        if (path) writeFileSync(path, Buffer.from(data, 'base64'));
        return data;
      };

      page.close = () => send('Target.closeTarget', { targetId }).catch(() => {});
      return page;
    },

    async close() {
      try {
        await send('Browser.close', {}, undefined, 3000);
      } catch {
        // 浏览器可能已自行退出
      }
      try {
        ws.close();
      } catch {
        // ignore
      }
      try {
        proc.kill();
      } catch {
        // ignore
      }
      await sleep(300);
      try {
        rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
      } catch {
        // ignore
      }
    },
  };
}
