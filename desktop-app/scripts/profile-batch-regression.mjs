import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { createRequire } from 'node:module';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const dir = mkdtempSync(join(tmpdir(), 'bossdot-profile-batch-'));
try {
  const outfile = join(dir, 'bundle.cjs');
  await build({
    stdin: {
      contents: "export * from './src/lib/bossclaw/helpers.ts'; export { buildLocalProfile, mergeProfileWithFallback } from './src/lib/bossclaw/profile.ts'; export * from './src/lib/bossclaw/batchScreen.ts'; export * from './src/lib/bossclaw/bossReadPacer.ts';",
      resolveDir: root, sourcefile: 'profile-batch-entry.ts', loader: 'ts',
    },
    bundle: true, format: 'cjs', platform: 'node', target: 'node18', outfile, logLevel: 'silent',
  });
  const { buildLocalProfile, mergeProfileWithFallback, isStudentResume, inferDirections, needsBatchScreening, selectBatchCandidates, batchScreenJobs, createBossReadPacer } = createRequire(import.meta.url)(outfile);
  const sample = `## 求职方向\n海外市场与内容运营、战略与商业分析、AI 产品与应用解决方案。上海、广州。\n## 工作经历\n### 示例公司｜海外市场｜2024.02—2024.08\n- 负责海外市场内容策划及竞品资料整理\n### 示例机构｜实习｜2022.01—2022.06\n- 协助资料整理与研究\n## 项目经历\n### 示例项目\n- 完成市场研究资料整理\n## 教育经历\n- Example University｜MA Cultural Studies｜2020.09—2021.12\n- 示例学院｜文化管理本科｜2016.09—2020.06`;
  const profile = buildLocalProfile(sample);
  assert.equal(profile.hardConstraints.degree, '硕士');
  assert.notEqual(profile.hardConstraints.experience, '在校/应届');
  assert.ok(profile.facts.education.some((x) => x.includes('MA Cultural')));
  assert.ok(profile.facts.experiences.some((x) => x.includes('示例公司')));
  assert.ok(!profile.facts.education.some((x) => x.includes('示例公司')));
  assert.ok(!profile.facts.experiences.includes('## 工作经历'));
  assert.deepEqual(profile.primaryDirections.map((x) => x.name), ['海外市场与内容运营', '战略与商业分析', 'AI 产品与应用解决方案']);
  assert.ok(profile.facts.skills.includes('海外市场'));
  const merged = mergeProfileWithFallback({ hardConstraints: { experience: '在校/应届', employmentTypes: ['实习', '校招'] }, summary: '本科在读或应届' }, profile);
  assert.equal(merged.hardConstraints.experience, '');
  assert.deepEqual(merged.hardConstraints.employmentTypes, []);
  assert.ok(!merged.summary.includes('在读或应届'));
  assert.equal(isStudentResume(sample), false);
  assert.equal(isStudentResume('求职意向：产品运营实习生\n教育背景：示例大学 本科'), false);
  assert.equal(isStudentResume('目前在读\n教育背景：示例大学 本科'), true);
  assert.deepEqual(inferDirections('目前在读\n求职方向：前端开发工程师', ['React']), ['前端开发工程师']);
  assert.equal(isStudentResume(`## 教育经历\n示例大学 本科 2024.09—${new Date().getFullYear() + 2}.06`), true);
  assert.equal(isStudentResume(`## 项目经历\n未来活动计划 ${new Date().getFullYear() + 2} 年上线`), false);

  const analysis = (decision = 'recommend') => ({ decision, score: 80, hardBlocks: [], matchedEvidence: [], gaps: [], risks: [], reason: '', greeting: '', scoreSource: 'ai' });
  const item = (id, status, extra = {}) => ({ id, status, job: { title: id, description: '合成岗位职责和任职要求' }, deliveryGreeting: '', createdAt: 1, ...extra });
  const platformItems = [item('z', 'approved', { job: { platform: 'zhaopin' } }), item('b', 'approved', { job: { platform: 'boss' } })];
  const platformConfig = { platforms: { boss: { enabled: true, priority: 1 }, zhaopin: { enabled: false, priority: 2 } } };
  assert.deepEqual(selectBatchCandidates(platformItems, platformConfig).map((x) => x.id), ['b']);
  assert.deepEqual(selectBatchCandidates(platformItems, platformConfig, new Set(['z'])).map((x) => x.id), ['z']);
  const items = new Map([
    ['a', item('a', 'pending')],
    ['b', item('b', 'approved', { analysis: analysis() })],
    ['c', item('c', 'approved', { deliveryGreeting: '原有草稿' })],
    ['sent', item('sent', 'sent')],
    ['reject', item('reject', 'approved', { analysis: analysis('reject') })],
    ['race', item('race', 'approved', { analysis: analysis() })],
    ['missing', item('missing', 'approved', { job: { title: '详情缺失' } })],
  ]);
  let active = 0;
  let maxActive = 0;
  const result = await batchScreenJobs({
    ids: [...items.keys()], concurrency: 2,
    getItem: (id) => items.get(id),
    update: (id, patch) => items.set(id, { ...items.get(id), ...patch }),
    screen: async () => { active++; maxActive = Math.max(maxActive, active); await new Promise((r) => setTimeout(r, 5)); active--; return analysis(); },
    draft: async (entry) => {
      if (entry.id === 'race') items.set(entry.id, { ...items.get(entry.id), deliveryGreeting: '用户刚编辑的草稿' });
      await new Promise((r) => setTimeout(r, 2));
      return { text: `草稿 ${entry.id}`, template: false };
    },
  });
  assert.ok(maxActive <= 2);
  assert.equal(items.get('a').status, 'pending');
  assert.equal(items.get('a').deliveryGreeting, '草稿 a');
  assert.equal(items.get('b').status, 'approved');
  assert.equal(items.get('b').deliveryGreeting, '草稿 b');
  assert.equal(items.get('c').deliveryGreeting, '原有草稿');
  assert.ok(items.get('c').analysis);
  assert.equal(items.get('race').deliveryGreeting, '用户刚编辑的草稿');
  assert.equal(needsBatchScreening(items.get('sent')), false);
  assert.equal(needsBatchScreening(items.get('reject')), false);
  assert.equal(result.drafted, 2);
  assert.equal(result.failed, 0);
  assert.equal(result.detailsNeeded, 1);
  assert.equal(items.get('missing').analysis, undefined);
  let fakeTime = 1000;
  const pace = createBossReadPacer({ intervalMs: 20000, now: () => fakeTime, wait: async (ms) => { fakeTime += ms; } });
  const started = [];
  const first = pace.run(async () => { started.push(fakeTime); return { code: 0 }; }, (r) => r.code === 37);
  const second = pace.run(async () => { started.push(fakeTime); return { code: 37 }; }, (r) => r.code === 37);
  await assert.rejects(pace.run(async () => ({ code: 0 }), () => false), /队列已满/);
  await Promise.all([first, second]);
  assert.deepEqual(started, [1000, 21000]);
  let ranQueued = false;
  const risk = pace.run(async () => ({ code: 37 }), (r) => r.code === 37);
  const queued = pace.run(async () => { ranQueued = true; return { code: 0 }; }, () => false);
  await risk;
  await assert.rejects(queued, /取消排队请求/);
  assert.equal(ranQueued, false);
  console.log('画像与批量处理回归通过');
} finally {
  rmSync(dir, { recursive: true, force: true });
}
