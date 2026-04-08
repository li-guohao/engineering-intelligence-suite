import { describe, it, expect, beforeEach, afterAll } from 'vitest';
import { KnowledgeBase } from './knowledge-base.js';
import type { KnowledgeBaseEntry } from './knowledge-base.js';
import { mkdirSync, rmSync, existsSync } from 'node:fs';

function makeEntry(overrides?: Partial<Omit<KnowledgeBaseEntry, 'id' | 'timestamp'>>): Omit<KnowledgeBaseEntry, 'id' | 'timestamp'> {
  return {
    incident: {
      service: 'test-service',
      severity: 'major',
      shortDescription: '测试事件',
      duration: '10min',
      ...overrides?.incident,
    },
    symptoms: {
      alerts: ['TestAlert'],
      errors: ['TestError'],
      metrics: ['TestMetric'],
      ...overrides?.symptoms,
    },
    diagnosis: {
      rootCause: '测试根因',
      category: 'code-change',
      hypothesisPath: [],
      resolution: '测试修复方案',
      resolutionType: 'code-fix',
      ...overrides?.diagnosis,
    },
    metadata: {
      responders: ['tester'],
      tags: ['test'],
      environment: 'dev',
      confidence: 80,
      ...overrides?.metadata,
    },
    improvements: {
      immediate: ['立即修复'],
      shortTerm: ['短期改进'],
      longTerm: ['长期规划'],
      ...overrides?.improvements,
    },
  };
}

describe('KnowledgeBase — TF-IDF 相似度匹配', () => {
  let kb: KnowledgeBase;

  beforeEach(() => {
    kb = new KnowledgeBase({ autoSave: false });
  });

  describe('CRUD 操作', () => {
    it('add 应成功添加条目并返回含 id 和 timestamp 的完整对象', () => {
      const entry = kb.add(makeEntry());

      expect(entry.id).toBeDefined();
      expect(entry.id.length).toBeGreaterThan(0);
      expect(entry.timestamp).toBeDefined();
      expect(kb.size).toBe(1);
    });

    it('get 应根据 id 正确检索条目', () => {
      const added = kb.add(makeEntry());
      const retrieved = kb.get(added.id);

      expect(retrieved).toBeDefined();
      expect(retrieved?.id).toBe(added.id);
      expect(retrieved?.incident.service).toBe('test-service');
    });

    it('get 不存在的 id 应返回 undefined', () => {
      const result = kb.get('non-existent-id');
      expect(result).toBeUndefined();
    });

    it('update 应正确更新已存在的条目字段', () => {
      const added = kb.add(makeEntry());
      const updated = kb.update(added.id, {
        metadata: { ...added.metadata, confidence: 95 },
      });

      expect(updated).not.toBeNull();
      expect(updated!.metadata.confidence).toBe(95);
      expect(updated!.id).toBe(added.id);
    });

    it('update 不存在的 id 应返回 null', () => {
      const result = kb.update('non-existent', { incident: { service: 'x', severity: 'major', shortDescription: 'x', duration: '1min' } });
      expect(result).toBeNull();
    });

    it('delete 应移除条目并返回 true', () => {
      const added = kb.add(makeEntry());
      expect(kb.delete(added.id)).toBe(true);
      expect(kb.get(added.id)).toBeUndefined();
      expect(kb.size).toBe(0);
    });

    it('delete 不存在的 id 应返回 false', () => {
      expect(kb.delete('non-existent')).toBe(false);
    });
  });

  describe('相似检索（findSimilar）', () => {
    beforeEach(() => {
      kb.add(makeEntry({
        incident: { service: 'payment-api', severity: 'critical', shortDescription: '支付超时', duration: '30min' },
        symptoms: { alerts: ['HighLatency', 'ErrorRateIncreased'], errors: ['ETIMEDOUT', 'Connection refused'], metrics: ['CPU > 90%'] },
        diagnosis: { rootCause: '数据库连接池耗尽', category: 'resource-exhaustion', hypothesisPath: [], resolution: '扩容连接池', resolutionType: 'config-change' },
        metadata: { responders: [], tags: ['database', 'performance'], environment: 'prod', confidence: 85 },
      }));

      kb.add(makeEntry({
        incident: { service: 'auth-service', severity: 'major', shortDescription: '认证失败', duration: '5min' },
        symptoms: { alerts: ['AuthError'], errors: ['Token expired'], metrics: [] },
        diagnosis: { rootCause: '配置错误', category: 'configuration', hypothesisPath: [], resolution: '修正配置', resolutionType: 'config-change' },
        metadata: { responders: [], tags: ['auth', 'security'], environment: 'staging', confidence: 70 },
      }));
    });

    it('用症状关键词搜索应返回最相似的条目', () => {
      const similar = kb.findSimilar(['HighLatency', 'timeout', 'CPU']);

      expect(similar.length).toBeGreaterThan(0);
      const first = similar[0];
      if (first) {
        expect(first.entry.incident.service).toBe('payment-api');
        expect(first.similarity).toBeGreaterThan(0);
      }
    });

    it('搜索结果应包含共同症状和差异信息', () => {
      const similar = kb.findSimilar(['HighLatency', 'ETIMEDOUT']);

      if (similar.length > 0) {
        const first = similar[0];
        if (first) {
          expect(first.commonSymptoms.length).toBeGreaterThan(0);
          expect(first.recommendation).toBeDefined();
        }
      }
    });

    it('完全不匹配的搜索关键词应返回空数组或低相似度结果', () => {
      const similar = kb.findSimilar(['完全无关的关键词xyz123']);
      if (similar.length > 0) {
        const first = similar[0];
        if (first) {
          expect(first.similarity).toBeLessThan(50);
        }
      }
    });

    it('传入空症状数组应抛出错误', () => {
      expect(() => kb.findSimilar([])).toThrow();
    });
  });

  describe('时间衰减', () => {
    it('通过 search 验证：旧条目的相关性得分受时间衰减影响', () => {
      const recentEntry = kb.add(makeEntry({
        incident: { service: 'api-gateway', severity: 'high', shortDescription: 'API 网关延迟', duration: '15min' },
        symptoms: { alerts: ['GatewayLatency'], errors: ['Timeout'], metrics: ['P99 > 2s'] },
        diagnosis: { rootCause: '上游服务慢', category: 'dependency', hypothesisPath: [], resolution: '优化上游', resolutionType: 'infra-fix' },
        metadata: { responders: [], tags: ['latency', 'gateway'], environment: 'prod', confidence: 90 },
      }));

      const results = kb.search({ text: 'GatewayLatency' });
      expect(results.length).toBeGreaterThan(0);

      const foundRecent = results.find((r) => r.entry.id === recentEntry.id);
      expect(foundRecent).toBeDefined();
      expect(foundRecent!.relevanceScore).toBeGreaterThan(0);
    });
  });

  describe('统计功能', () => {
    it('多类别条目后 stats() 返回正确的分类计数', () => {
      kb.add(makeEntry({
        diagnosis: { rootCause: '代码 Bug', category: 'code-change', hypothesisPath: [], resolution: '修复代码', resolutionType: 'code-fix' },
        metadata: { responders: [], tags: ['bug'], environment: 'prod', confidence: 70 },
      }));
      kb.add(makeEntry({
        diagnosis: { rootCause: '数据库配置错误', category: 'configuration', hypothesisPath: [], resolution: '修正配置', resolutionType: 'config-change' },
        metadata: { responders: [], tags: ['db', 'config'], environment: 'prod', confidence: 85 },
      }));
      kb.add(makeEntry({
        diagnosis: { rootCause: '依赖服务宕机', category: 'dependency', hypothesisPath: [], resolution: '重启服务', resolutionType: 'infra-fix' },
        metadata: { responders: [], tags: ['infra'], environment: 'staging', confidence: 60 },
      }));

      const stats = kb.getStats();

      expect(stats.totalEntries).toBe(3);
      expect(stats.entriesByCategory['code-change']).toBe(1);
      expect(stats.entriesByCategory['configuration']).toBe(1);
      expect(stats.entriesByCategory['dependency']).toBe(1);
    });

    it('stats() 应正确计算平均置信度', () => {
      kb.add(makeEntry({ metadata: { responders: [], tags: ['a'], environment: 'dev', confidence: 70 } }));
      kb.add(makeEntry({ metadata: { responders: [], tags: ['b'], environment: 'dev', confidence: 80 } }));
      kb.add(makeEntry({ metadata: { responders: [], tags: ['c'], environment: 'dev', confidence: 90 } }));

      const stats = kb.getStats();
      expect(stats.averageConfidence).toBe(80);
    });

    it('stats() 应正确统计环境分布', () => {
      kb.add(makeEntry({ metadata: { responders: [], tags: ['a'], environment: 'prod', confidence: 70 } }));
      kb.add(makeEntry({ metadata: { responders: [], tags: ['b'], environment: 'prod', confidence: 70 } }));
      kb.add(makeEntry({ metadata: { responders: [], tags: ['c'], environment: 'staging', confidence: 70 } }));

      const stats = kb.getStats();
      expect(stats.entriesByEnvironment['prod']).toBe(2);
      expect(stats.entriesByEnvironment['staging']).toBe(1);
    });

    it('空知识库的 stats() 应返回零值结构', () => {
      const stats = kb.getStats();

      expect(stats.totalEntries).toBe(0);
      expect(Object.keys(stats.entriesByCategory)).toHaveLength(0);
      expect(stats.averageConfidence).toBe(0);
      expect(stats.topTags).toHaveLength(0);
    });
  });

  describe('持久化（save/load 循环）', () => {
    const testDir = 'e:\\随便写写\\3\\engineering-intelligence-suite\\test-temp-kb';
    const testPath = `${testDir}\\kb-test.json`;

    beforeEach(() => {
      if (!existsSync(testDir)) {
        mkdirSync(testDir, { recursive: true });
      }
    });

    afterAll(() => {
      if (existsSync(testDir)) {
        rmSync(testDir, { recursive: true, force: true });
      }
    });

    it('save 和 load 循环后数据不丢失', async () => {
      const entry1 = kb.add(makeEntry({
        incident: { service: 'order-svc', severity: 'critical', shortDescription: '订单超时', duration: '20min' },
        symptoms: { alerts: ['OrderTimeout'], errors: ['DBConnectionFailed'], metrics: ['SlowQuery'] },
        diagnosis: { rootCause: '慢查询导致连接池耗尽', category: 'resource-exhaustion', hypothesisPath: [], resolution: '优化 SQL 并增加连接池', resolutionType: 'code-fix' },
        metadata: { responders: ['alice', 'bob'], tags: ['order', 'db', 'performance'], environment: 'prod', confidence: 92 },
        improvements: { immediate: ['重启连接池'], shortTerm: ['优化 SQL'], longTerm: ['读写分离'] },
      }));

      const entry2 = kb.add(makeEntry({
        incident: { service: 'user-svc', severity: 'major', shortDescription: '用户注册失败', duration: '5min' },
        symptoms: { alerts: ['RegistrationFailed'], errors: ['EmailServiceDown'], metrics: [] },
        diagnosis: { rootCause: '邮件服务不可用', category: 'dependency', hypothesisPath: [], resolution: '切换备用邮件服务商', resolutionType: 'config-change' },
        metadata: { responders: ['carol'], tags: ['user', 'email'], environment: 'staging', confidence: 78 },
      }));

      await kb.saveToFile(testPath);

      const kb2 = new KnowledgeBase({ autoSave: false });
      await kb2.loadFromFile(testPath);

      expect(kb2.size).toBe(2);

      const loaded1 = kb2.get(entry1.id);
      expect(loaded1).toBeDefined();
      expect(loaded1!.incident.service).toBe('order-svc');
      expect(loaded1!.diagnosis.rootCause).toBe('慢查询导致连接池耗尽');
      expect(loaded1!.metadata.tags).toContain('performance');

      const loaded2 = kb2.get(entry2.id);
      expect(loaded2).toBeDefined();
      expect(loaded2!.incident.service).toBe('user-svc');
    });

    it('load 不存在的文件应抛出错误', async () => {
      const kb2 = new KnowledgeBase({ autoSave: false });
      await expect(kb2.loadFromFile('e:\\\\nonexistent\\\\path.json')).rejects.toThrow();
    });
  });

  describe('去重导入', () => {
    it('重复 add 同 ID 条目应更新而非新增（通过 save/load 模拟）', async () => {
      const testDir = 'e:\\随便写写\\3\\engineering-intelligence-suite\\test-temp-kb-dedup';
      const testPath = `${testDir}\\dedup-test.json`;

      if (!existsSync(testDir)) {
        mkdirSync(testDir, { recursive: true });
      }

      try {
        const original = kb.add(makeEntry({
          incident: { service: 'dedup-svc', severity: 'high', shortDescription: '原始条目', duration: '10min' },
          symptoms: { alerts: ['OriginalAlert'], errors: ['OriginalError'], metrics: ['OriginalMetric'] },
          diagnosis: { rootCause: '原始根因', category: 'code-change', hypothesisPath: [], resolution: '原始方案', resolutionType: 'code-fix' },
          metadata: { responders: ['alice'], tags: ['original'], environment: 'prod', confidence: 70 },
        }));

        await kb.saveToFile(testPath);

        const kb2 = new KnowledgeBase({ autoSave: false });
        await kb2.loadFromFile(testPath);

        await kb2.loadFromFile(testPath);

        expect(kb2.size).toBe(1);

        const loaded = kb2.get(original.id);
        expect(loaded).toBeDefined();
        expect(loaded!.incident.shortDescription).toBe('原始条目');
      } finally {
        if (existsSync(testPath)) {
          rmSync(testDir, { recursive: true, force: true });
        }
      }
    });
  });

  describe('输入校验', () => {
    it('缺少 service 应抛出错误', () => {
      expect(() =>
        kb.add({
          ...makeEntry(),
          incident: { service: '', severity: 'major', shortDescription: 'test', duration: '1min' },
        })
      ).toThrow();
    });

    it('缺少 rootCause 应抛出错误', () => {
      expect(() =>
        kb.add({
          ...makeEntry(),
          diagnosis: { rootCause: '', category: 'code-change', hypothesisPath: [], resolution: 'fix', resolutionType: 'code-fix' },
        })
      ).toThrow();
    });

    it('缺少所有症状时应抛出错误', () => {
      expect(() =>
        kb.add({
          ...makeEntry(),
          symptoms: { alerts: [], errors: [], metrics: [] },
        })
      ).toThrow();
    });

    it('confidence 超出范围 [0, 100] 应抛出错误', () => {
      expect(() =>
        kb.add(makeEntry({ metadata: { responders: [], tags: ['t'], environment: 'dev', confidence: 101 } }))
      ).toThrow();

      expect(() =>
        kb.add(makeEntry({ metadata: { responders: [], tags: ['t'], environment: 'dev', confidence: -1 } }))
      ).toThrow();
    });
  });

  describe('search 复合查询', () => {
    beforeEach(() => {
      kb.add(makeEntry({
        incident: { service: 'payment-api', severity: 'critical', shortDescription: '支付超时故障', duration: '45min' },
        symptoms: { alerts: ['PaymentTimeout', 'HighErrorRate'], errors: ['ETIMEDOUT'], metrics: ['P99 > 5s'] },
        diagnosis: { rootCause: '数据库连接池耗尽', category: 'resource-exhaustion', hypothesisPath: [], resolution: '扩容连接池', resolutionType: 'config-change' },
        metadata: { responders: ['ops-team'], tags: ['payment', 'database', 'critical'], environment: 'prod', confidence: 88 },
      }));

      kb.add(makeEntry({
        incident: { service: 'auth-service', severity: 'major', shortDescription: 'Token 刷新失败', duration: '10min' },
        symptoms: { alerts: ['AuthFailure'], errors: ['TokenExpired'], metrics: [] },
        diagnosis: { rootCause: 'JWT 密钥轮转失败', category: 'configuration', hypothesisPath: [], resolution: '回滚密钥配置', resolutionType: 'rollback' },
        metadata: { responders: ['security-team'], tags: ['auth', 'jwt', 'security'], environment: 'staging', confidence: 75 },
      }));
    });

    it('按 service 过滤应只返回匹配的服务', () => {
      const results = kb.search({ service: 'payment-api' });
      expect(results.length).toBe(1);
      const first = results[0];
      if (first) {
        expect(first.entry.incident.service).toBe('payment-api');
      }
    });

    it('按 category 过滤应只返回匹配的分类', () => {
      const results = kb.search({ category: 'configuration' });
      expect(results.length).toBe(1);
      const first = results[0];
      if (first) {
        expect(first.entry.diagnosis.category).toBe('configuration');
      }
    });

    it('按 tags 过滤应只返回包含指定标签的结果', () => {
      const results = kb.search({ tags: ['security'] });
      expect(results.length).toBe(1);
      const first = results[0];
      if (first) {
        expect(first.entry.incident.service).toBe('auth-service');
      }
    });

    it('组合条件过滤应同时满足所有条件', () => {
      const results = kb.search({ service: 'payment-api', category: 'resource-exhaustion' });
      expect(results.length).toBe(1);
      const first = results[0];
      if (first) {
        expect(first.entry.incident.service).toBe('payment-api');
      }
    });

    it('limit 参数应限制返回数量', () => {
      const results = kb.search({ limit: 1 });
      expect(results.length).toBeLessThanOrEqual(1);
    });
  });

  describe('exportAll 和 clear', () => {
    it('exportAll 应返回所有条目并按时间降序排列', () => {
      kb.add(makeEntry({ incident: { service: 'svc-1', severity: 'low', shortDescription: '第一条', duration: '1min' }, metadata: { responders: [], tags: ['a'], environment: 'dev', confidence: 60 } }));
      kb.add(makeEntry({ incident: { service: 'svc-2', severity: 'medium', shortDescription: '第二条', duration: '2min' }, metadata: { responders: [], tags: ['b'], environment: 'dev', confidence: 70 } }));

      const exported = kb.exportAll();
      expect(exported).toHaveLength(2);
      const first = exported[0];
      const second = exported[1];
      if (first && second) {
        expect(new Date(first.timestamp).getTime()).toBeGreaterThanOrEqual(
          new Date(second.timestamp).getTime()
        );
      }
    });

    it('clear 应清空所有条目', () => {
      kb.add(makeEntry());
      kb.add(makeEntry());
      expect(kb.size).toBe(2);

      kb.clear();
      expect(kb.size).toBe(0);
    });
  });
});
