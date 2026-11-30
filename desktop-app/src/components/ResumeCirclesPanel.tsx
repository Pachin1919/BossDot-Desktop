import { useRef, useState } from 'react';
import { Alert, Button, Card, List, Space, Tabs, Tag, Typography, message } from 'antd';
import { BranchesOutlined, CopyOutlined, UploadOutlined } from '@ant-design/icons';
import { useSettingsStore } from '@/store/useSettingsStore';
import { getErrorMessage } from '@/lib/bossclaw/helpers';
import { parseResumeFile, type BridgeFallback } from '@/lib/bossclaw/resumeParser';
import {
  decomposeResumeVersions,
  normalizeResumeVersionText,
  resumeFactStatus,
  type ResumeCirclesDraft,
  type ResumeVersion,
} from '@/lib/bossclaw/resumeCircles';

const { Text } = Typography;

export function ResumeCirclesPanel({ bridgeFallback }: { bridgeFallback: BridgeFallback }) {
  const model = useSettingsStore((state) => state.config.model);
  const fileInput = useRef<HTMLInputElement>(null);
  const versionSequence = useRef(0);
  const [versions, setVersions] = useState<ResumeVersion[]>([]);
  const [activity, setActivity] = useState<'import' | 'decompose' | null>(null);
  const [importNotes, setImportNotes] = useState<string[]>([]);
  const [decomposeError, setDecomposeError] = useState('');
  const [draft, setDraft] = useState<ResumeCirclesDraft | null>(null);

  async function importFiles(files: File[]) {
    if (!files.length || activity) return;
    setActivity('import');
    const imported: ResumeVersion[] = [];
    const notes: string[] = [];
    const known = new Set(versions.map(({ text }) => normalizeResumeVersionText(text)));
    try {
      for (const file of files) {
        try {
          const parsed = await parseResumeFile(file, bridgeFallback);
          if (!parsed.text.trim()) {
            notes.push(`${file.name} 没有可提取的文字，请尝试 DOCX 或 TXT。`);
            continue;
          }
          const normalized = normalizeResumeVersionText(parsed.text);
          if (known.has(normalized)) {
            notes.push(`${file.name} 的正文与已添加版本重复。`);
            continue;
          }
          known.add(normalized);
          const id = `CV${String(++versionSequence.current).padStart(2, '0')}`;
          imported.push({ id, name: file.name, text: parsed.text });
          notes.push(...parsed.warnings.map((warning) => `${file.name} · ${warning}`));
        } catch (error) {
          notes.push(`${file.name} · ${getErrorMessage(error)}`);
        }
      }
      if (imported.length) {
        setVersions((previous) => [...previous, ...imported]);
        setDraft(null);
        setDecomposeError('');
      }
      setImportNotes(notes);
    } finally {
      setActivity(null);
    }
  }

  async function decompose() {
    if (activity || versions.length < 2) return;
    setActivity('decompose');
    setDecomposeError('');
    try {
      setDraft(await decomposeResumeVersions(versions, model));
    } catch (error) {
      setDecomposeError(getErrorMessage(error));
    } finally {
      setActivity(null);
    }
  }

  function removeVersion(id: string) {
    setVersions((previous) => previous.filter((version) => version.id !== id));
    setDraft(null);
    setDecomposeError('');
  }

  const versionNames = new Map(versions.map(({ id, name }) => [id, name]));
  type Sources = ResumeCirclesDraft['materials'][number]['sources'];
  const sourceLines = (sources: Sources) => sources.map(
    ({ versionId, quote }) => `${versionId} · ${versionNames.get(versionId)} · 「${quote.replace(/\s+/g, ' ')}」`,
  );
  const renderSources = (sources: Sources) => (
    <details>
      <summary>查看 {sources.length} 条原文</summary>
      <ul style={{ margin: '4px 0', paddingInlineStart: 22 }}>
        {sourceLines(sources).map((line) => <li key={line}>{line}</li>)}
      </ul>
    </details>
  );

  async function copyDraft(kind: 'facts' | 'circles') {
    if (!draft) return;
    const lines = kind === 'facts'
      ? ['# 履历事实 · 待确认草稿', ...draft.facts.flatMap((fact) => [
        '', `## ${fact.id} ${fact.label}`, ...fact.fields.flatMap((field) => [
          `- ${field.name} · ${resumeFactStatus(field)}`,
          ...field.values.flatMap(({ value, sources }) => [
            `  - ${value}`, ...sourceLines(sources).map((line) => `    - ${line}`),
          ]),
        ]),
      ])]
      : ['# 岗位素材 · 待确认草稿', ...draft.circles.flatMap((circle) => [
        '', `## ${circle.id} ${circle.name}`, ...circle.materialIds.flatMap((id) => {
          const material = draft.materials.find((item) => item.id === id)!;
          return [
            `- ${material.id} · ${material.label} → ${material.factId}`,
            ...sourceLines(material.sources).map((line) => `  - ${line}`),
          ];
        }),
      ])];
    try {
      await navigator.clipboard.writeText(lines.join('\n'));
      message.success('草稿已复制为 Markdown');
    } catch (error) {
      message.error(getErrorMessage(error, '无法写入剪贴板'));
    }
  }

  return (
    <Card
      size="small"
      className="resume-circles-card"
      style={{ marginBottom: 16 }}
      title={<Space><BranchesOutlined style={{ color: 'var(--brand)' }} />多版简历整理</Space>}
    >
      <Space direction="vertical" size={12} style={{ display: 'flex' }}>
        <Text type="secondary">添加同一人的两份或多份简历。整理后可核对履历事实和版本差异，并按岗位方向查看经历素材及原文。</Text>
        <Space wrap>
          <input
            ref={fileInput}
            type="file"
            accept=".pdf,.docx,.doc,.txt,.md,.text,.markdown"
            multiple
            hidden
            onChange={(event) => {
              const files = Array.from(event.target.files || []);
              event.target.value = '';
              void importFiles(files);
            }}
          />
          <Button icon={<UploadOutlined />} loading={activity === 'import'} disabled={activity === 'decompose'} onClick={() => fileInput.current?.click()}>
            添加简历版本
          </Button>
          <Button type="primary" loading={activity === 'decompose'} disabled={versions.length < 2 || activity === 'import'} onClick={() => void decompose()}>
            整理简历
          </Button>
        </Space>
        <Text type="secondary">文件先在本机解析。整理时，系统会将过滤常见联系方式后的文字交给已配置的模型或在线 Agent。</Text>
        {versions.length > 0 && (
          <List
            size="small"
            dataSource={versions}
            renderItem={({ id, name }) => (
              <List.Item key={id} actions={[
                <Button key="remove" size="small" type="text" aria-label={`移除 ${id}`} disabled={!!activity} onClick={() => removeVersion(id)}>
                  移除
                </Button>,
              ]}>
                <Space wrap><Tag>{id}</Tag>{name}</Space>
              </List.Item>
            )}
          />
        )}
        {importNotes.length > 0 && (
          <Alert type="warning" showIcon message="部分文件需要检查" description={
            <ul style={{ margin: 0, paddingInlineStart: 20 }}>{importNotes.map((note, index) => <li key={`${index}-${note}`}>{note}</li>)}</ul>
          } />
        )}
        {decomposeError && <Alert type="error" showIcon message="整理未完成" description={decomposeError} />}
        {draft && (
          <Tabs items={[
            {
              key: 'facts',
              label: `履历事实 · ${draft.facts.length} 条经历`,
              children: <>
                <Button icon={<CopyOutlined />} onClick={() => void copyDraft('facts')}>复制履历事实</Button>
                <List dataSource={draft.facts} renderItem={(fact) => (
                  <List.Item key={fact.id}>
                    <Space direction="vertical" size={6} style={{ display: 'flex' }}>
                      <Text strong>{fact.id} · {fact.label}</Text>
                      {fact.fields.map((field) => (
                        <div key={field.name}>
                          <Space wrap><Text strong>{field.name}</Text><Tag color={field.values.length > 1 ? 'gold' : undefined}>{resumeFactStatus(field)}</Tag></Space>
                          {field.values.map(({ value, sources }) => (
                            <div key={value}>
                              <Text>{value}</Text>
                              {renderSources(sources)}
                            </div>
                          ))}
                        </div>
                      ))}
                    </Space>
                  </List.Item>
                )} />
              </>,
            },
            {
              key: 'circles',
              label: `岗位素材 · ${draft.circles.length} 个方向`,
              children: draft.circles.length ? <>
                <Button icon={<CopyOutlined />} onClick={() => void copyDraft('circles')}>复制岗位素材</Button>
                <List dataSource={draft.circles} renderItem={(circle) => (
                  <List.Item key={circle.id}>
                    <Space direction="vertical" size={6} style={{ display: 'flex' }}>
                      <Text strong>{circle.id} · {circle.name}</Text>
                      {circle.materialIds.map((id) => {
                        const material = draft.materials.find((item) => item.id === id)!;
                        return (
                          <div key={id}>
                            <Text>{id} · {material.label} → {material.factId}</Text>
                            {renderSources(material.sources)}
                          </div>
                        );
                      })}
                    </Space>
                  </List.Item>
                )} />
              </> : <Text type="secondary">可添加写有具体职责或本人行动的版本，再整理岗位素材。</Text>,
            },
          ]} />
        )}
      </Space>
    </Card>
  );
}
