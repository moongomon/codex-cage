import { expect, test } from 'bun:test';
import { JSDOM } from 'jsdom';

test('thinking indicator spans turn startup and clears on completion or failure', async () => {
  const root = import.meta.dir + '/..';
  const build = await Bun.build({ entrypoints: [root + '/public/app.js'], target: 'browser', format: 'iife' });
  const { window } = new JSDOM(await Bun.file(root + '/public/index.html').text(), {
    url: 'http://localhost/', runScripts: 'outside-only', pretendToBeVisual: true,
  });
  try {
    window.localStorage.setItem('codex-webui-locale', 'zh-CN');
    window.matchMedia = () => ({ matches: false, addEventListener() {} });
    window.HTMLCanvasElement.prototype.getContext = () => ({ fillRect() {}, measureText: () => ({ width: 10 }) });
    window.ResizeObserver = class { observe() {} };
    window.CSS = { escape: s => s };
    window.Notification = { permission: 'default' };
    // Keep boot and background sync offline. Control only the turn/start response.
    let respond;
    window.fetch = (_, options) => new Promise(resolve => {
      if (options?.body && JSON.parse(options.body).method === 'turn/start') respond = resolve;
    });
    window.eval(await build.outputs[0].text());
    const api = window.__codexWebuiDebug;
    Object.assign(api.state, {
      connected: true, transport: 'sse', config: { defaultCwd: '/tmp', home: '/tmp' },
      active: { id: 'test', cwd: '/tmp', canAcceptDirectInput: true, turns: [] },
    });
    const prompt = window.document.querySelector('#prompt');
    const submit = () => {
      prompt.value = 'hello';
      window.document.querySelector('#composer').requestSubmit();
    };
    const check = async expected => {
      await Bun.sleep(0);
      const indicators = window.document.querySelectorAll('#conversation .turn-working');
      expect(Array.from(indicators, node => node.textContent)).toEqual(expected);
    };
    const thinking = ['正在思考...'];
    const turn = { id: 'a', status: 'inProgress' };
    submit();
    await check(thinking);
    respond(Response.json({ type: 'rpc/result', result: { turn } }));
    await check(thinking);
    api.notify('turn/started', { threadId: 'test', turn });
    await check(thinking);
    api.notify('turn/completed', { threadId: 'test', turn: { ...turn, status: 'completed' } });
    await check([]);

    submit();
    await check(thinking);
    respond(Response.json({ type: 'rpc/error', error: 'failed' }));
    await check([]);
    expect(prompt.value).toBe('hello');
  } finally {
    window.close();
  }
}, 15000);
