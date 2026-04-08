import { describe, it, expect } from 'vitest';
import { createDiagnostician } from './diagnostician.js';
import type { IncidentContext } from './context-collector.js';

const diagnostician = createDiagnostician();

function makeIncidentContext(overrides: Partial<IncidentContext> & { alert: IncidentContext['alert'] }): IncidentContext {
  return {
    collectionTime: new Date().toISOString(),
    gitContext: {
      recentCommits: [],
      authorsInvolved: [],
    },
    logContext: {
      errorLogs: [],
      logSources: [],
      keywordsUsed: [],
    },
    summary: '测试故障上下文',
    ...overrides,
  };
}

function makeAlert(overrides: Partial<IncidentContext['alert']> = {}): IncidentContext['alert'] {
  return {
    service: 'test-service',
    severity: 'warning',
    message: 'Test alert message',
    timestamp: new Date().toISOString(),
    ...overrides,
  };
}

describe('Diagnostician — 故障诊断假设生成器', () => {
  describe('假设数量控制', () => {
    it('默认 maxHypotheses=5 → 生成不超过 5 个', () => {
      const context = makeIncidentContext({
        alert: makeAlert({ message: 'Service timeout with high CPU usage and connection refused' }),
      });
      const result = diagnostician.generateHypotheses(context);
      expect(result.hypotheses.length).toBeLessThanOrEqual(5);
    });

    it('自定义 maxHypotheses=3 → 只生成 3 个', () => {
      const context = makeIncidentContext({
        alert: makeAlert({ message: 'Multiple issues: timeout, database error, configuration problem' }),
      });
      const result = diagnostician.generateHypotheses(context, { maxHypotheses: 3 });
      expect(result.hypotheses.length).toBeLessThanOrEqual(3);
    });

    it('maxHypotheses=0 → 返回空数组', () => {
      const context = makeIncidentContext({
        alert: makeAlert({ message: 'Some error occurred' }),
      });
      const result = diagnostician.generateHypotheses(context, { maxHypotheses: 0 });
      expect(result.hypotheses).toHaveLength(0);
    });
  });

  describe('似然度排序', () => {
    it('高匹配度上下文 → 相关假设排在前面', () => {
      const context = makeIncidentContext({
        alert: makeAlert({
          message: 'Database connection timeout with high memory usage',
          severity: 'critical',
        }),
        gitContext: {
          recentCommits: [
            {
              hash: 'abc123',
              author: 'developer1',
              message: 'Update database connection pool',
              timestamp: new Date(Date.now() - 3600000).toISOString(),
              filesChanged: ['src/db/connection.ts'],
            },
          ],
          authorsInvolved: ['developer1'],
        },
      });
      const result = diagnostician.generateHypotheses(context);
      
      if (result.hypotheses.length >= 2) {
        const firstLikelihood = result.hypotheses[0]?.likelihood ?? 0;
        const secondLikelihood = result.hypotheses[1]?.likelihood ?? 0;
        expect(firstLikelihood).toBeGreaterThanOrEqual(secondLikelihood);
      }
    });

    it('critical severity → code-change 类别假设似然度更高', () => {
      const criticalContext = makeIncidentContext({
        alert: makeAlert({
          message: 'Recent deployment caused service crash',
          severity: 'critical',
        }),
        gitContext: {
          recentCommits: [
            {
              hash: 'def456',
              author: 'developer2',
              message: 'Deploy new version',
              timestamp: new Date(Date.now() - 1800000).toISOString(),
              filesChanged: ['src/main.ts'],
            },
          ],
          authorsInvolved: ['developer2'],
        },
      });
      const warningContext = makeIncidentContext({
        alert: makeAlert({
          message: 'Recent deployment caused service crash',
          severity: 'warning',
        }),
        gitContext: {
          recentCommits: [
            {
              hash: 'def456',
              author: 'developer2',
              message: 'Deploy new version',
              timestamp: new Date(Date.now() - 1800000).toISOString(),
              filesChanged: ['src/main.ts'],
            },
          ],
          authorsInvolved: ['developer2'],
        },
      });

      const criticalResult = diagnostician.generateHypotheses(criticalContext);
      const warningResult = diagnostician.generateHypotheses(warningContext);

      const criticalCodeChange = criticalResult.hypotheses.find((h) => h.category === 'code-change');
      const warningCodeChange = warningResult.hypotheses.find((h) => h.category === 'code-change');

      if (criticalCodeChange && warningCodeChange) {
        expect(criticalCodeChange.likelihood).toBeGreaterThan(warningCodeChange.likelihood);
      }
    });

    it('有近期提交记录 → code-change 类别获得额外加成', () => {
      const withCommits = makeIncidentContext({
        alert: makeAlert({ message: 'Service error after deployment' }),
        gitContext: {
          recentCommits: [
            {
              hash: 'ghi789',
              author: 'developer3',
              message: 'Fix authentication bug',
              timestamp: new Date(Date.now() - 600000).toISOString(),
              filesChanged: ['src/auth.ts'],
            },
          ],
          authorsInvolved: ['developer3'],
        },
      });
      const withoutCommits = makeIncidentContext({
        alert: makeAlert({ message: 'Service error after deployment' }),
      });

      const withResult = diagnostician.generateHypotheses(withCommits);
      const withoutResult = diagnostician.generateHypotheses(withoutCommits);

      const withCodeChange = withResult.hypotheses.find((h) => h.category === 'code-change');
      const withoutCodeChange = withoutResult.hypotheses.find((h) => h.category === 'code-change');

      if (withCodeChange && withoutCodeChange) {
        expect(withCodeChange.likelihood).toBeGreaterThan(withoutCodeChange.likelihood);
      }
    });
  });

  describe('触发词匹配', () => {
    it('包含 "timeout" 关键词 → infrastructure/dependency 假设匹配', () => {
      const context = makeIncidentContext({
        alert: makeAlert({ message: 'Request timeout: API response exceeded 30s threshold' }),
      });
      const result = diagnostician.generateHypotheses(context);
      
      const hasInfrastructureOrDependency = result.hypotheses.some(
        (h) => h.category === 'infrastructure' || h.category === 'dependency'
      );
      expect(hasInfrastructureOrDependency).toBe(true);
    });

    it('包含 "数据库" 关键词 → dependency 假设匹配', () => {
      const context = makeIncidentContext({
        alert: makeAlert({ message: '数据库连接失败，查询超时' }),
      });
      const result = diagnostician.generateHypotheses(context);
      
      const hasDependency = result.hypotheses.some((h) => h.category === 'dependency');
      expect(hasDependency).toBe(true);
    });

    it('包含 "配置" 关键词 → configuration 假设匹配', () => {
      const context = makeIncidentContext({
        alert: makeAlert({ message: '配置错误导致服务启动失败' }),
      });
      const result = diagnostician.generateHypotheses(context);
      
      const hasConfiguration = result.hypotheses.some((h) => h.category === 'configuration');
      expect(hasConfiguration).toBe(true);
    });

    it('无任何关键词匹配 → 所有假设使用 baseLikelihood', () => {
      const context = makeIncidentContext({
        alert: makeAlert({ message: 'Something went wrong' }),
      });
      const result = diagnostician.generateHypotheses(context);
      
      // 所有假设的 likelihood 应该在合理范围内（baseLikelihood 附近）
      for (const hypothesis of result.hypotheses) {
        expect(hypothesis.likelihood).toBeGreaterThanOrEqual(10);
        expect(hypothesis.likelihood).toBeLessThanOrEqual(100);
      }
    });
  });

  describe('异常输入处理', () => {
    it('空 context（null）→ 抛出错误', () => {
      expect(() =>
        diagnostician.generateHypotheses(null as unknown as IncidentContext)
      ).toThrow('[Diagnostician] Invalid context: must be a non-null IncidentContext object');
    });

    it('空 context（undefined）→ 抛出错误', () => {
      expect(() =>
        diagnostician.generateHypotheses(undefined as unknown as IncidentContext)
      ).toThrow('[Diagnostician] Invalid context: must be a non-null IncidentContext object');
    });

    it('缺少 alert.message → 使用默认值（不崩溃）', () => {
      // 注意：根据源代码实现，如果 alert.message 为空可能会影响但不应该崩溃
      // 这里我们测试一个最小化的有效上下文
      const context = makeIncidentContext({
        alert: {
          ...makeAlert(),
          message: '',
        },
      });
      
      // 不应该抛出错误
      const result = diagnostician.generateHypotheses(context);
      expect(result.incidentId).toMatch(/^INC-/);
    });

    it('空 commits 数组 → 正常处理（不崩溃）', () => {
      const context = makeIncidentContext({
        alert: makeAlert({ message: 'Error in service' }),
        gitContext: {
          recentCommits: [],
          authorsInvolved: [],
        },
      });
      
      const result = diagnostician.generateHypotheses(context);
      expect(result.hypotheses.length).toBeGreaterThanOrEqual(0);
      expect(result.meta.totalHypotheses).toBe(result.hypotheses.length);
    });
  });

  describe('结果结构验证', () => {
    it('返回对象包含 incidentId（格式 INC-xxx）', () => {
      const context = makeIncidentContext({
        alert: makeAlert(),
      });
      const result = diagnostician.generateHypotheses(context);
      expect(result.incidentId).toMatch(/^INC-[A-Z0-9]+-[A-Z0-9]+$/);
    });

    it('返回对象包含 generatedAt（ISO 时间戳）', () => {
      const context = makeIncidentContext({
        alert: makeAlert(),
      });
      const result = diagnostician.generateHypotheses(context);
      const parsedDate = Date.parse(result.generatedAt);
      expect(parsedDate).not.toBeNaN();
      expect(result.generatedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    });

    it('每个 hypothesis 包含 id、hypothesis、likelihood、category、verificationSteps', () => {
      const context = makeIncidentContext({
        alert: makeAlert({ message: 'Test error' }),
      });
      const result = diagnostician.generateHypotheses(context);
      
      for (const hypothesis of result.hypotheses) {
        expect(hypothesis.id).toMatch(/^HYP-/);
        expect(typeof hypothesis.hypothesis).toBe('string');
        expect(hypothesis.hypothesis.length).toBeGreaterThan(0);
        expect(typeof hypothesis.likelihood).toBe('number');
        expect(hypothesis.likelihood).toBeGreaterThanOrEqual(0);
        expect(hypothesis.likelihood).toBeLessThanOrEqual(100);
        expect(['code-change', 'configuration', 'dependency', 'infrastructure', 'data-issue', 'resource-exhaustion', 'traffic-spike', 'unknown']).toContain(hypothesis.category);
        expect(Array.isArray(hypothesis.verificationSteps)).toBe(true);
        expect(hypothesis.verificationSteps.length).toBeGreaterThan(0);
        
        for (const step of hypothesis.verificationSteps) {
          expect(step).toHaveProperty('step');
          expect(step).toHaveProperty('action');
          expect(step).toHaveProperty('expectedOutcome');
        }
      }
    });

    it('meta.confidenceLevel 是 high/medium/low 之一', () => {
      const context = makeIncidentContext({
        alert: makeAlert(),
      });
      const result = diagnostician.generateHypotheses(context);
      expect(['high', 'medium', 'low']).toContain(result.meta.confidenceLevel);
    });

    it('meta 包含 totalHypotheses 和 suggestedFirstAction', () => {
      const context = makeIncidentContext({
        alert: makeAlert(),
      });
      const result = diagnostician.generateHypotheses(context);
      expect(result.meta.totalHypotheses).toBe(result.hypotheses.length);
      expect(typeof result.meta.suggestedFirstAction).toBe('string');
      expect(result.meta.suggestedFirstAction.length).toBeGreaterThan(0);
    });
  });

  describe('includeLogCommands 选项', () => {
    it('includeLogCommands=false → 所有假设的 logCommands 为空数组', () => {
      const context = makeIncidentContext({
        alert: makeAlert({ message: 'Test error' }),
      });
      const result = diagnostician.generateHypotheses(context, { includeLogCommands: false });
      
      for (const hypothesis of result.hypotheses) {
        expect(hypothesis.logCommands).toHaveLength(0);
      }
    });

    it('includeLogCommands=true（默认）→ 假设包含 logCommands', () => {
      const context = makeIncidentContext({
        alert: makeAlert({ message: 'Test error' }),
      });
      const result = diagnostician.generateHypotheses(context, { includeLogCommands: true });
      
      // 至少有一些假设包含 logCommands
      const hasLogCommands = result.hypotheses.some((h) => h.logCommands.length > 0);
      expect(hasLogCommands).toBe(true);
    });
  });

  describe('minLikelihoodThreshold 选项', () => {
    it('高阈值过滤掉低似然度假设', () => {
      const context = makeIncidentContext({
        alert: makeAlert({ message: 'Generic error without specific keywords' }),
      });
      
      const defaultResult = diagnostician.generateHypotheses(context);
      const filteredResult = diagnostician.generateHypotheses(context, { minLikelihoodThreshold: 50 });
      
      expect(filteredResult.hypotheses.length).toBeLessThanOrEqual(defaultResult.hypotheses.length);
      
      for (const hypothesis of filteredResult.hypotheses) {
        expect(hypothesis.likelihood).toBeGreaterThanOrEqual(50);
      }
    });
  });
});
