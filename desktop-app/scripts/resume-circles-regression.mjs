import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { build } from 'esbuild';

const { outputFiles } = await build({
  entryPoints: ['src/lib/bossclaw/resumeCircles.ts'],
  bundle: true,
  platform: 'node',
  format: 'esm',
  write: false,
  tsconfig: 'tsconfig.json',
  logLevel: 'silent',
  plugins: [{
    name: 'fake-local-model',
    setup(build) {
      build.onResolve({ filter: /^\.\/llm$/ }, () => ({ path: 'model', namespace: 'fixture' }));
      build.onLoad({ filter: /^model$/, namespace: 'fixture' }, () => ({
        contents: 'export async function callModel(...args) { return globalThis.mockResumeModel(...args); }',
      }));
    },
  }],
});
const { decomposeResumeVersions, resumeFactStatus, validateResumeCirclesDraft } = await import(
  'data:text/javascript;base64,' + Buffer.from(outputFiles[0].text).toString('base64')
);

const skill = await readFile('skills/resume-circles/SKILL.md', 'utf8');
const stored = new Map();
globalThis.localStorage = { getItem: (key) => stored.get(key) || null, setItem: (key, value) => stored.set(key, value) };
globalThis.window = {
  electron: {
    skillsList: async () => [{ id: 'resume-circles', name: '多版简历整理', scope: 'resume-circles' }],
    skillsRead: async () => ({ body: skill.split(/^---\r?$/m)[2].trim() }),
  },
};

async function versions(...names) {
  return Promise.all(names.map(async (name, index) => ({
    id: `CV0${index + 1}`,
    name,
    text: await readFile(`skills/resume-circles/references/fixtures/${name}`, 'utf8'),
  })));
}

const quote = (versionId, value) => ({ versionId, quote: value });
const value = (text, ...sources) => ({ value: text, sources });
const analysis = await versions('case-01-analysis.txt', 'case-01-content.txt');
const syntheticEmail = ['resume-fixture', 'example.test'].join('@');
const syntheticPhone = ['+86', '138', '0000', '0000'].join(' ');
analysis[0].text += '\nEmail: ' + syntheticEmail + '\n手机：' + syntheticPhone;
const jdData = '核对三家门店的周度销售数据，统一品类口径并编制周报。';
const caseOne = {
  facts: [{ id: 'W01', label: '星洲生活', fields: [
    { name: '机构', values: [value('星洲生活', quote('CV01', '星洲生活'), quote('CV02', '星洲生活'))] },
  ] }],
  materials: [
    { id: 'BA-01', factId: 'W01', label: '销售周报', sources: [quote('CV01', jdData), quote('CV02', jdData)] },
    { id: 'MK-01', factId: 'W01', label: '活动内容排期', sources: [quote('CV02', '为门店会员活动制定内容排期，协同门店完善物料和发布安排。')] },
  ],
  circles: [
    { id: 'R01', name: '经营分析', materialIds: ['BA-01'] },
    { id: 'R02', name: '内容运营', materialIds: ['MK-01', 'BA-01'] },
  ],
};
let modelCalls = 0;
globalThis.mockResumeModel = (messages, _model, options) => {
  modelCalls++;
  assert.equal(options.purpose, '多版简历整理');
  assert.match(messages[0].content, /逐字段核对版本/);
  const input = JSON.parse(messages[1].content);
  assert.deepEqual(input.map((item) => item.id), ['CV01', 'CV02']);
  assert.ok(input.every((item) => !item.text.includes('姓名') && !('name' in item)));
  assert.ok(!input[0].text.includes(syntheticEmail) && !input[0].text.includes(syntheticPhone));
  return caseOne;
};
const model = { hasStoredApiKey: true, contextWindow: 32_000 };
const draft = await decomposeResumeVersions(analysis, model);
assert.equal(draft.facts.length, 1);
assert.equal(resumeFactStatus(draft.facts[0].fields[0]), '多版一致 · 待确认');
assert.deepEqual(draft.circles.map((circle) => circle.materialIds), [['BA-01'], ['MK-01', 'BA-01']]);
assert.ok(draft.materials.every((material) => material.factId === 'W01'));
await assert.rejects(decomposeResumeVersions([analysis[0], { ...analysis[0], id: 'CV02' }], model), /不同履历内容/);
stored.set('bossclaw-skills-v1', JSON.stringify({ 'resume-circles': false }));
await assert.rejects(decomposeResumeVersions(analysis, model), /启用/);
assert.equal(modelCalls, 1);

const wrongSource = structuredClone(caseOne);
wrongSource.materials[1].sources[0].versionId = 'CV01';
assert.throws(() => validateResumeCirclesDraft(wrongSource, analysis), /找不到模型引用的原文/);
const wrongFact = structuredClone(caseOne);
wrongFact.materials[0].factId = 'W99';
assert.throws(() => validateResumeCirclesDraft(wrongFact, analysis), /履历条目 W99 不存在/);

const implementation = await versions('case-02-implementation.txt', 'case-02-project.txt');
const caseTwo = {
  facts: [{ id: 'P01', label: '青禾协作工具', fields: [{
    name: '结束时间',
    values: [value('2024.07', quote('CV01', '2024.03—2024.07')), value('2024.09', quote('CV02', '2024.03—2024.09'))],
  }] }],
  materials: [{
    id: 'FD-01',
    factId: 'P01',
    label: '流程梳理与操作说明',
    sources: [quote('CV01', '参与梳理两类用户的业务流程，整理测试反馈并撰写操作说明。')],
  }],
  circles: [{ id: 'R01', name: '应用交付', materialIds: ['FD-01'] }],
};
const project = validateResumeCirclesDraft(caseTwo, implementation);
assert.equal(resumeFactStatus(project.facts[0].fields[0]), '版本冲突');
assert.deepEqual(project.facts[0].fields[0].values.map((item) => item.value), ['2024.07', '2024.09']);
assert.ok(project.materials.every((item) => !item.sources.some((source) => source.quote.includes('30%'))));

console.log('Resume circles regression passed for both synthetic cases, wrong-version evidence, duplicate inputs and skill routing.');
