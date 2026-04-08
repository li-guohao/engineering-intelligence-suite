import { describe, it, expect } from 'vitest';
import { createPostmortemGenerator } from './postmortem.js';
import type { IncidentContext } from './context-collector.js';
import type { ResolutionInfo } from './postmortem.js';

const generator = createPostmortemGenerator();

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

function makeResolutionInfo(overrides: Partial<ResolutionInfo> & { resolvedAt: string; rootCause: string; resolution: string; resolver: string }): ResolutionInfo {
  return {
    downtimeMinutes: 30,
    severity: 'SEV-3',
    ...overrides,
  };
}

describe('PostmortemGenerator — Postmortem 报告生成器', () => {
  describe('报告结构完整性', () => {
    it('基本调用 → 返回包含 timeline/rootCause/impact/improvements/lessonsLearned', () => {
      const context = makeIncidentContext({ alert: makeAlert() });
      const resolution = makeResolutionInfo({
        resolvedAt: new Date().toISOString(),
        rootCause: '数据库连接池配置错误',
        resolution: '调整连接池大小并添加重试机制',
        resolver: 'oncall-engineer',
      });
      
      const report = generator.generate(context, resolution);
      
      expect(report).toHaveProperty('timeline');
      expect(report).toHaveProperty('rootCauseAnalysis');
      expect(report).toHaveProperty('impact');
      expect(report).toHaveProperty('improvements');
      expect(report).toHaveProperty('lessonsLearned');
    });

    it('timeline 是数组且不为空', () => {
      const context = makeIncidentContext({ alert: makeAlert() });
      const resolution = makeResolutionInfo({
        resolvedAt: new Date().toISOString(),
        rootCause: '测试根因',
        resolution: '测试解决方案',
        resolver: 'tester',
      });
      
      const report = generator.generate(context, resolution);
      
      expect(Array.isArray(report.timeline)).toBe(true);
      expect(report.timeline.length).toBeGreaterThan(0);
    });

    it('rootCause 包含 confirmedRootCause 和 contributingFactors', () => {
      const context = makeIncidentContext({ alert: makeAlert() });
      const resolution = makeResolutionInfo({
        resolvedAt: new Date().toISOString(),
        rootCause: '数据库连接池耗尽导致请求超时',
        resolution: '增加连接池上限',
        resolver: 'db-admin',
      });
      
      const report = generator.generate(context, resolution);
      
      expect(report.rootCauseAnalysis.confirmedRootCause).toBe('数据库连接池耗尽导致请求超时');
      expect(Array.isArray(report.rootCauseAnalysis.contributingFactors)).toBe(true);
      expect(report.rootCauseAnalysis.contributingFactors.length).toBeGreaterThan(0);
    });

    it('impact 包含 usersAffected/downtimeMinutes 相关字段', () => {
      const context = makeIncidentContext({ alert: makeAlert() });
      const resolution = makeResolutionInfo({
        resolvedAt: new Date().toISOString(),
        rootCause: '测试原因',
        resolution: '测试方案',
        resolver: 'resolver',
        downtimeMinutes: 45,
        usersAffected: 1000,
      });
      
      const report = generator.generate(context, resolution);
      
      expect(typeof report.impact.usersAffected).toBe('number');
      expect(report.impact.userFacing).toBeDefined();
      expect(report.impact.slaBreach).toBeDefined();
      expect(report.impact.dataLoss).toBeDefined();
    });

    it('improvements 是数组且元素包含必要字段', () => {
      const context = makeIncidentContext({ alert: makeAlert() });
      const resolution = makeResolutionInfo({
        resolvedAt: new Date().toISOString(),
        rootCause: '测试原因',
        resolution: '测试方案',
        resolver: 'resolver',
      });
      
      const report = generator.generate(context, resolution);
      
      expect(Array.isArray(report.improvements)).toBe(true);
      
      for (const improvement of report.improvements) {
        expect(improvement).toHaveProperty('id');
        expect(improvement).toHaveProperty('priority');
        expect(improvement).toHaveProperty('timeline');
        expect(improvement).toHaveProperty('category');
        expect(improvement).toHaveProperty('title');
        expect(improvement).toHaveProperty('description');
        expect(improvement).toHaveProperty('status');
        
        expect(['P0', 'P1', 'P2', 'P3']).toContain(improvement.priority);
        expect(['immediate', '1-week', '1-month', 'quarter']).toContain(improvement.timeline);
        expect(['process', 'tooling', 'monitoring', 'training', 'architecture']).toContain(improvement.category);
        expect(['open', 'in-progress', 'done']).toContain(improvement.status);
      }
    });

    it('lessonsLearned 包含不同类别的经验教训', () => {
      const context = makeIncidentContext({ alert: makeAlert() });
      const resolution = makeResolutionInfo({
        resolvedAt: new Date().toISOString(),
        rootCause: '测试原因',
        resolution: '测试方案',
        resolver: 'resolver',
      });
      
      const report = generator.generate(context, resolution);
      
      expect(Array.isArray(report.lessonsLearned)).toBe(true);
      expect(report.lessonsLearned.length).toBeGreaterThan(0);
      
      for (const lesson of report.lessonsLearned) {
        expect(['what-went-well', 'what-could-improve', 'surprise', 'action-item']).toContain(lesson.category);
        expect(typeof lesson.content).toBe('string');
        expect(lesson.content.length).toBeGreaterThan(0);
      }
    });
  });

  describe('严重度映射', () => {
    it('SEV-1 → 映射为 critical 级别', () => {
      const context = makeIncidentContext({ 
        alert: makeAlert({ severity: 'critical' }),
      });
      const resolution = makeResolutionInfo({
        resolvedAt: new Date().toISOString(),
        rootCause: '严重故障',
        resolution: '紧急修复',
        resolver: 'incident-commander',
        severity: 'SEV-1',
      });
      
      const report = generator.generate(context, resolution);
      expect(report.metadata.severity).toBe('SEV-1');
    });

    it('SEV-3 → 映射为默认级别', () => {
      const context = makeIncidentContext({ alert: makeAlert() });
      const resolution = makeResolutionInfo({
        resolvedAt: new Date().toISOString(),
        rootCause: '一般问题',
        resolution: '常规修复',
        resolver: 'engineer',
        severity: 'SEV-3',
      });
      
      const report = generator.generate(context, resolution);
      expect(report.metadata.severity).toBe('SEV-3');
    });

    it('无效的 severity 值 → 应抛出错误', () => {
      const context = makeIncidentContext({ alert: makeAlert() });
      const invalidResolution = {
        resolvedAt: new Date().toISOString(),
        rootCause: 'test',
        resolution: 'test',
        resolver: 'test',
        downtimeMinutes: 10,
        severity: 'INVALID' as ResolutionInfo['severity'],
      };
      
      expect(() => generator.generate(context, invalidResolution)).toThrow(
        '[PostmortemGenerator] Invalid resolution.severity'
      );
    });

    it('metadata 包含正确的 service 和 date 信息', () => {
      const testService = 'payment-api';
      const alertTime = new Date().toISOString();
      const context = makeIncidentContext({
        alert: makeAlert({ service: testService, timestamp: alertTime }),
      });
      const resolution = makeResolutionInfo({
        resolvedAt: new Date().toISOString(),
        rootCause: '测试',
        resolution: '测试',
        resolver: 'test',
      });
      
      const report = generator.generate(context, resolution);
      
      expect(report.metadata.service).toBe(testService);
      expect(report.metadata.date).toBeTruthy();
      expect(report.metadata.title).toContain(testService);
    });
  });

  describe('时间线构建', () => {
    it('提供完整 ResolutionInfo → timeline 包含多个事件', () => {
      const context = makeIncidentContext({
        alert: makeAlert({ 
          timestamp: new Date(Date.now() - 3600000).toISOString(),
          source: 'datadog',
          labels: { env: 'production' },
        }),
        gitContext: {
          recentCommits: [
            {
              hash: 'abc123def456',
              author: 'developer1',
              message: 'Fix critical bug in auth module',
              timestamp: new Date(Date.now() - 1800000).toISOString(),
              filesChanged: ['src/auth/login.ts'],
            },
          ],
          authorsInvolved: ['developer1'],
        },
        logContext: {
          errorLogs: [
            {
              file: 'src/auth/login.ts',
              line: 42,
              timestamp: new Date(Date.now() - 900000).toISOString(),
              level: 'error',
              content: 'Error: Authentication failed - invalid token',
            },
          ],
          logSources: ['/var/log/app.log'],
          keywordsUsed: ['error', 'auth'],
        },
      });
      const resolution = makeResolutionInfo({
        resolvedAt: new Date().toISOString(),
        rootCause: '认证模块 Token 验证逻辑错误',
        resolution: '修复 Token 校验正则表达式',
        resolver: 'on-call-engineer',
        downtimeMinutes: 25,
      });
      
      const report = generator.generate(context, resolution);
      
      // 应该有多个时间线事件：detection, response, investigation, mitigation, resolution
      expect(report.timeline.length).toBeGreaterThanOrEqual(4);
      
      // 验证时间线事件的阶段分布
      const phases = report.timeline.map((e) => e.phase);
      expect(phases).toContain('detection');
      expect(phases).toContain('resolution');
    });

    it('downtimeMinutes > 0 → 影响评估正确反映停机时间', () => {
      const context = makeIncidentContext({ alert: makeAlert() });
      const resolution = makeResolutionInfo({
        resolvedAt: new Date().toISOString(),
        rootCause: '测试原因',
        resolution: '测试方案',
        resolver: 'resolver',
        downtimeMinutes: 60,
        severity: 'SEV-2',
        usersAffected: 5000,
      });

      const report = generator.generate(context, resolution);

      // SEV-2 + downtimeMinutes=60 > 15，应该触发 SLA breach
      if (report.impact.userFacing) {
        expect(report.impact.slaBreach).toBe(60 > 15);
      }
    });

    it('usersAffected > 0 → 影响评估正确反映受影响用户数', () => {
      const affectedUsers = 10000;
      const context = makeIncidentContext({ alert: makeAlert() });
      const resolution = makeResolutionInfo({
        resolvedAt: new Date().toISOString(),
        rootCause: '测试原因',
        resolution: '测试方案',
        resolver: 'resolver',
        usersAffected: affectedUsers,
      });
      
      const report = generator.generate(context, resolution);
      
      expect(report.impact.usersAffected).toBe(affectedUsers);
    });
  });

  describe('统计指标计算', () => {
    it('stats 包含 mttr、mtti、detectionToResolution', () => {
      const alertTime = new Date(Date.now() - 3600000).toISOString();
      const resolveTime = new Date().toISOString();
      const context = makeIncidentContext({
        alert: makeAlert({ timestamp: alertTime }),
        collectionTime: new Date(Date.now() - 3000000).toISOString(),
      });
      const resolution = makeResolutionInfo({
        resolvedAt: resolveTime,
        rootCause: '测试原因',
        resolution: '测试方案',
        resolver: 'resolver',
        downtimeMinutes: 60,
      });
      
      const report = generator.generate(context, resolution);
      
      expect(report.stats.mttr).toBe(60); // 等于 downtimeMinutes
      expect(report.stats.mtti).toBeGreaterThanOrEqual(0);
      expect(report.stats.detectionToResolution).toBeGreaterThan(0);
    });

    it('mttr 应等于 downtimeMinutes', () => {
      const downtime = 45;
      const context = makeIncidentContext({ alert: makeAlert() });
      const resolution = makeResolutionInfo({
        resolvedAt: new Date().toISOString(),
        rootCause: '测试',
        resolution: '测试',
        resolver: 'test',
        downtimeMinutes: downtime,
      });
      
      const report = generator.generate(context, resolution);
      expect(report.stats.mttr).toBe(downtime);
    });
  });

  describe('Markdown 渲染', () => {
    it('renderMarkdown() 返回字符串', () => {
      const context = makeIncidentContext({ alert: makeAlert() });
      const resolution = makeResolutionInfo({
        resolvedAt: new Date().toISOString(),
        rootCause: '测试原因',
        resolution: '测试方案',
        resolver: 'resolver',
      });
      
      const report = generator.generate(context, resolution);
      const markdown = generator.renderMarkdown(report);
      
      expect(typeof markdown).toBe('string');
      expect(markdown.length).toBeGreaterThan(0);
    });

    it('包含标题 "# 🚨 Postmortem Report"', () => {
      const context = makeIncidentContext({ alert: makeAlert() });
      const resolution = makeResolutionInfo({
        resolvedAt: new Date().toISOString(),
        rootCause: '测试原因',
        resolution: '测试方案',
        resolver: 'resolver',
      });
      
      const report = generator.generate(context, resolution);
      const markdown = generator.renderMarkdown(report);
      
      expect(markdown).toContain('# 🚨 Postmortem Report:');
    });

    it('包含时间线、根因、影响等章节', () => {
      const context = makeIncidentContext({ alert: makeAlert() });
      const resolution = makeResolutionInfo({
        resolvedAt: new Date().toISOString(),
        rootCause: '数据库连接池耗尽',
        resolution: '优化连接池配置',
        resolver: 'db-admin',
      });
      
      const report = generator.generate(context, resolution);
      const markdown = generator.renderMarkdown(report);
      
      expect(markdown).toContain('## ⏱️ Timeline');
      expect(markdown).toContain('## 🔍 Root Cause Analysis');
      expect(markdown).toContain('## 💥 Impact Assessment');
      expect(markdown).toContain('## 📈 Metrics');
      expect(markdown).toContain('## ✅ Action Items & Improvements');
      expect(markdown).toContain('## 📝 Lessons Learned');
    });

    it('包含 Executive Summary 章节', () => {
      const context = makeIncidentContext({ alert: makeAlert() });
      const resolution = makeResolutionInfo({
        resolvedAt: new Date().toISOString(),
        rootCause: '测试根因',
        resolution: '测试方案',
        resolver: 'resolver',
      });
      
      const report = generator.generate(context, resolution);
      const markdown = generator.renderMarkdown(report);
      
      expect(markdown).toContain('## 📋 Executive Summary');
    });
  });

  describe('JSON 渲染', () => {
    it('renderJson() 返回有效的 JSON 字符串', () => {
      const context = makeIncidentContext({ alert: makeAlert() });
      const resolution = makeResolutionInfo({
        resolvedAt: new Date().toISOString(),
        rootCause: '测试原因',
        resolution: '测试方案',
        resolver: 'resolver',
      });
      
      const report = generator.generate(context, resolution);
      const jsonStr = generator.renderJson(report);
      
      expect(typeof jsonStr).toBe('string');
      
      // 应该能被解析为有效的 JSON
      const parsed = JSON.parse(jsonStr);
      expect(parsed.reportId).toBe(report.reportId);
      expect(parsed.metadata).toEqual(report.metadata);
    });
  });

  describe('异常输入处理', () => {
    it('缺少 resolvedAt → 应抛出错误', () => {
      const context = makeIncidentContext({ alert: makeAlert() });
      const invalidResolution = {
        ...makeResolutionInfo({
          resolvedAt: '',
          rootCause: 'test',
          resolution: 'test',
          resolver: 'test',
        }),
        resolvedAt: '' as string,
      };
      
      expect(() => generator.generate(context, invalidResolution)).toThrow(
        '[PostmortemGenerator] Invalid resolution.resolvedAt'
      );
    });

    it('缺少 rootCause → 应抛出错误', () => {
      const context = makeIncidentContext({ alert: makeAlert() });
      const invalidResolution = {
        resolvedAt: new Date().toISOString(),
        rootCause: '',
        resolution: 'test',
        resolver: 'test',
        downtimeMinutes: 10,
        severity: 'SEV-3' as const,
      };
      
      expect(() => generator.generate(context, invalidResolution)).toThrow(
        '[PostmortemGenerator] Invalid resolution.rootCause'
      );
    });

    it('renderMarkdown(null) → 应抛出错误', () => {
      expect(() =>
        generator.renderMarkdown(null as unknown as Parameters<typeof generator.renderMarkdown>[0])
      ).toThrow('[PostmortemGenerator] Invalid report: must be a valid PostmortemReport object');
    });

    it('downtimeMinutes 为负数 → 应抛出错误', () => {
      const context = makeIncidentContext({ alert: makeAlert() });
      const invalidResolution = {
        resolvedAt: new Date().toISOString(),
        rootCause: 'test',
        resolution: 'test',
        resolver: 'test',
        downtimeMinutes: -10,
        severity: 'SEV-3' as const,
      };
      
      expect(() => generator.generate(context, invalidResolution)).toThrow(
        '[PostmortemGenerator] Invalid resolution.downtimeMinutes'
      );
    });
  });

  describe('customSections 支持', () => {
    it('传入 customSections → 合并到报告中', () => {
      const context = makeIncidentContext({ alert: makeAlert() });
      const resolution = makeResolutionInfo({
        resolvedAt: new Date().toISOString(),
        rootCause: '测试原因',
        resolution: '测试方案',
        resolver: 'resolver',
      });
      
      const customData = {
        metadata: {
          title: '自定义标题',
          service: 'test-service',
          severity: 'SEV-2',
          date: '2024-01-01',
          duration: '30m',
          participants: ['test-user'],
        },
      };
      
      const report = generator.generate(context, resolution, { customSections: customData });
      
      expect(report.metadata.title).toBe('自定义标题');
    });
  });

  describe('diagnosticResult 增强', () => {
    it('提供 diagnosticResult → 时间线和改进措施应更丰富', () => {
      const context = makeIncidentContext({
        alert: makeAlert({ 
          timestamp: new Date(Date.now() - 3600000).toISOString(),
          severity: 'critical',
        }),
        gitContext: {
          recentCommits: [
            {
              hash: 'commit123',
              author: 'dev1',
              message: 'Breaking change in API',
              timestamp: new Date(Date.now() - 1800000).toISOString(),
              filesChanged: ['src/api.ts'],
            },
          ],
          authorsInvolved: ['dev1'],
        },
      });
      const resolution = makeResolutionInfo({
        resolvedAt: new Date().toISOString(),
        rootCause: 'API 接口变更未做兼容处理',
        resolution: '回滚到上一版本并添加兼容层',
        resolver: 'release-manager',
        downtimeMinutes: 90,
        severity: 'SEV-1',
      });
      
      const mockDiagnosticResult = {
        incidentId: 'INC-test-123456',
        generatedAt: new Date().toISOString(),
        contextSummary: 'API 服务不可用',
        hypotheses: [
          {
            id: 'HYP-1',
            hypothesis: '代码变更引入了不兼容的 API 改动',
            likelihood: 75,
            category: 'code-change' as const,
            verificationSteps: [
              { step: 1, action: '查看 Git 提交记录', expectedOutcome: '识别变更内容' },
            ],
            logCommands: [{ description: '查看提交', command: 'git log', platform: 'linux' as const }],
            supportingEvidence: ['发现 1 次近期提交'],
            contradictingEvidence: [],
            estimatedInvestigationTime: '15-30 分钟',
          },
        ],
        meta: {
          totalHypotheses: 1,
          confidenceLevel: 'high' as const,
          suggestedFirstAction: '[📝 代码变更] 查看最近的 Git 提交记录 (命令: git log --oneline -10)',
        },
      };
      
      const report = generator.generate(context, resolution, { diagnosticResult: mockDiagnosticResult });
      
      // 有诊断结果时，时间线应该包含诊断相关事件
      const hasDiagnosticEvent = report.timeline.some(
        (event) => event.description.includes('诊断引擎生成假设')
      );
      expect(hasDiagnosticEvent).toBe(true);
    });
  });

  describe('长时间停机的改进建议', () => {
    it('downtimeMinutes > 60 → 应生成 P0 优先级的自动化工具建设建议', () => {
      const context = makeIncidentContext({ alert: makeAlert() });
      const resolution = makeResolutionInfo({
        resolvedAt: new Date().toISOString(),
        rootCause: '测试原因',
        resolution: '测试方案',
        resolver: 'resolver',
        downtimeMinutes: 120,
      });
      
      const report = generator.generate(context, resolution);
      
      const hasAutomationImprovement = report.improvements.some(
        (imp) => imp.priority === 'P0' && imp.category === 'tooling'
      );
      expect(hasAutomationImprovement).toBe(true);
    });
  });

  describe('reportId 格式验证', () => {
    it('reportId 格式应为 PM-{date}-{random}', () => {
      const context = makeIncidentContext({ alert: makeAlert() });
      const resolution = makeResolutionInfo({
        resolvedAt: new Date().toISOString(),
        rootCause: '测试',
        resolution: '测试',
        resolver: 'test',
      });
      
      const report = generator.generate(context, resolution);
      
      expect(report.reportId).toMatch(/^PM-\d{8}-[A-Z0-9]+$/);
    });
  });

  describe('participants 列表', () => {
    it('participants 应包含 resolver 和 authorsInvolved', () => {
      const context = makeIncidentContext({
        alert: makeAlert(),
        gitContext: {
          recentCommits: [
            {
              hash: 'hash1',
              author: 'author1',
              message: 'commit 1',
              timestamp: new Date().toISOString(),
              filesChanged: ['file1.ts'],
            },
            {
              hash: 'hash2',
              author: 'author2',
              message: 'commit 2',
              timestamp: new Date().toISOString(),
              filesChanged: ['file2.ts'],
            },
          ],
          authorsInvolved: ['author1', 'author2'],
        },
      });
      const resolution = makeResolutionInfo({
        resolvedAt: new Date().toISOString(),
        rootCause: '测试',
        resolution: '测试',
        resolver: 'main-resolver',
      });
      
      const report = generator.generate(context, resolution);
      
      expect(report.metadata.participants).toContain('main-resolver');
      expect(report.metadata.participants).toContain('author1');
      expect(report.metadata.participants).toContain('author2');
    });
  });
});
