import assert from 'node:assert/strict';
import { openComments } from './yt-comments-panel.mjs';

function createFakePage({
  url,
  buttonAppearsOnTry = 1,
  panelAppearsOnPoll = 1,
  panelTarget = 'thread',
  countError = null,
  onClick = () => {},
}) {
  const state = {
    locatorCalls: [],
    buttonTries: 0,
    clicked: false,
    clickCount: 0,
    panelPolls: 0,
  };

  function makeLocator(sel) {
    const loc = {
      filter() {
        return makeLocator(sel);
      },
      first() {
        return loc;
      },
      async count() {
        if (countError) {
          throw countError;
        }
        if (sel.includes('reel-action-bar-view-model')) {
          state.buttonTries += 1;
          return state.buttonTries >= buttonAppearsOnTry ? 1 : 0;
        }
        if (sel.includes('ytd-comment-thread-renderer')) {
          if (!state.clicked) {
            return 0;
          }
          state.panelPolls += 1;
          return panelTarget === 'thread' && state.panelPolls >= panelAppearsOnPoll ? 1 : 0;
        }
        if (sel.includes('#simplebox-placeholder')) {
          if (!state.clicked) {
            return 0;
          }
          return panelTarget === 'simplebox' && state.panelPolls >= panelAppearsOnPoll ? 1 : 0;
        }
        return 0;
      },
      async click() {
        state.clickCount += 1;
        state.clicked = true;
        onClick();
      },
    };
    return loc;
  }

  return {
    state,
    url() {
      return url;
    },
    locator(sel) {
      state.locatorCalls.push(sel);
      return makeLocator(sel);
    },
  };
}

async function runCase(index, name, fn) {
  await fn();
  console.log(`[${index}] ok — ${name}`);
}

await runCase(1, 'shorts: button present immediately, panel appears after 2 polls', async () => {
  const waits = [];
  const page = createFakePage({
    url: 'https://www.youtube.com/shorts/abc123',
    buttonAppearsOnTry: 1,
    panelAppearsOnPoll: 2,
  });

  const result = await openComments(page, {
    wait: async (ms) => {
      waits.push(ms);
    },
  });

  assert.deepEqual(result, { mode: 'shorts', opened: true });
  assert.equal(page.state.clickCount, 1);
  assert.equal(page.state.panelPolls, 2);
  assert.deepEqual(waits, [1000, 1000]);
});

await runCase(2, 'shorts: button appears on 3rd try with 2 retry waits before click', async () => {
  const waits = [];
  let waitsBeforeClick = null;
  const page = createFakePage({
    url: 'https://www.youtube.com/shorts/abc123',
    buttonAppearsOnTry: 3,
    panelAppearsOnPoll: 1,
    onClick: () => {
      waitsBeforeClick = [...waits];
    },
  });

  const result = await openComments(page, {
    wait: async (ms) => {
      waits.push(ms);
    },
  });

  assert.deepEqual(result, { mode: 'shorts', opened: true });
  assert.equal(page.state.clickCount, 1);
  assert.deepEqual(waitsBeforeClick, [1500, 1500]);
  assert.deepEqual(waits, [1500, 1500, 1000]);
});

await runCase(3, 'shorts: button never appears returns opened false without clicking', async () => {
  const waits = [];
  const page = createFakePage({
    url: 'https://www.youtube.com/shorts/abc123',
    buttonAppearsOnTry: Infinity,
  });

  const result = await openComments(page, {
    wait: async (ms) => {
      waits.push(ms);
    },
  });

  assert.deepEqual(result, { mode: 'shorts', opened: false });
  assert.equal(page.state.clickCount, 0);
  assert.equal(page.state.buttonTries, 4);
  assert.deepEqual(waits, [1500, 1500, 1500]);
});

await runCase(4, 'shorts: button clicked but panel never appears returns opened false', async () => {
  const waits = [];
  const page = createFakePage({
    url: 'https://www.youtube.com/shorts/abc123',
    buttonAppearsOnTry: 1,
    panelAppearsOnPoll: Infinity,
  });

  const result = await openComments(page, {
    wait: async (ms) => {
      waits.push(ms);
    },
  });

  assert.deepEqual(result, { mode: 'shorts', opened: false });
  assert.equal(page.state.clickCount, 1);
  assert.equal(page.state.panelPolls, 8);
  assert.deepEqual(waits, [1000, 1000, 1000, 1000, 1000, 1000, 1000, 1000]);
});

await runCase(5, 'watch: watch url returns watch mode without calling locator', async () => {
  const waits = [];
  const page = createFakePage({
    url: 'https://www.youtube.com/watch?v=abc123',
  });

  const result = await openComments(page, {
    wait: async (ms) => {
      waits.push(ms);
    },
  });

  assert.deepEqual(result, { mode: 'watch', opened: true });
  assert.equal(page.state.locatorCalls.length, 0);
  assert.deepEqual(waits, []);
});

await runCase(6, 'error: locator().count() error rejects without being swallowed', async () => {
  const targetClosed = new Error('Target closed');
  const page = createFakePage({
    url: 'https://www.youtube.com/shorts/abc123',
    countError: targetClosed,
  });

  await assert.rejects(
    () => openComments(page, { wait: async () => {} }),
    (err) => err === targetClosed,
  );
});

console.log('yt-comments-panel: all pass');
