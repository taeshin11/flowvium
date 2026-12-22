/**
 * data-draw.mjs — 숫자 쇼츠의 그래프 영상. 음성이 나온 뒤 문장 시각에 맞춰 프레임을 찍는다(make-evergreen-short --draw 가 부른다).
 */
import { mkdirSync, rmSync, readFileSync } from 'fs';
import { join, dirname } from 'path';
import { spawnSync } from 'child_process';
import ffmpegPath from 'ffmpeg-static';
import { chromium } from 'playwright';
import { buildStory } from './data-short.mjs';
import { sentenceStarts } from './data-chart.mjs';

export async function drawCharts(scenes, { fps = 30 } = {}) {
  const file = process.env.DATA_SHORT_INPUT; const { kind, input } = JSON.parse(readFileSync(file, 'utf8')); const story = buildStory(kind, input);
  const dir = join(dirname(file), 'charts', story.id); rmSync(dir, { recursive: true, force: true });
  const b = await chromium.launch();
  try {
    const page = await b.newPage({ viewport: { width: 1080, height: 830 } });
    for (const [i, s] of scenes.entries()) {
      if (story.scenes[i].say !== s.say) throw new Error(`${i + 1}번 장면 대사가 그래프와 다르다`);
      const T = sentenceStarts(s.alignment), D = s.dur; const fr = join(dir, `f${i}`); mkdirSync(fr, { recursive: true });
      await page.setContent(story.scenes[i].chart(T, D));
      const n = Math.ceil(D * fps) + 2;
      for (let k = 0; k < n; k++) { await page.evaluate((t) => window.setT(t), k / fps); await page.screenshot({ path: join(fr, `${String(k).padStart(5, '0')}.jpg`), type: 'jpeg', quality: 93 }); }
      s.stillFile = join(dir, `s${i}.jpg`); await page.evaluate((t) => window.setT(t), i === 0 ? 1.8 : D); await page.screenshot({ path: s.stillFile, type: 'jpeg', quality: 93 });
      s.media = join(dir, `s${i}.mp4`);
      const r = spawnSync(ffmpegPath, ['-v', 'error', '-y', '-framerate', String(fps), '-i', join(fr, '%05d.jpg'), '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '14', '-pix_fmt', 'yuv420p', s.media], { stdio: ['ignore', 'ignore', 'pipe'] });
      if (r.status !== 0) throw new Error(`그래프 ${i + 1} 영상 실패: ${String(r.stderr).slice(0, 160)}`);
      rmSync(fr, { recursive: true, force: true });
    }
  } finally { await b.close(); }
}
