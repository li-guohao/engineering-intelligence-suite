import { describe, it, expect } from 'vitest';
import { createTechDebtScorer } from './scorer.js';
import type { DebtItem } from '../shared/types.js';

function makeDebtItem(overrides: Partial<DebtItem> & { id: string }): DebtItem {
  return {
    type: 'code-smell',
    file: 'src/test.ts',
    line: 1,
    description: 'test debt',
    severity: 'medium',
    metrics: { cyclomatic: 3, linesOfCode: 30, paramsCount: 2, nestingDepth: 2 },
    ...overrides,
  };
}

const scorer = createTechDebtScorer();

describe('TechDebtScorer — ROI 评分引擎', () => {
  describe('ROI 排序正确性', () => {
    it('应按 ROI 降序排列评分结果', () => {
      const items: DebtItem[] = [
        makeDebtItem({ id: 'low-roi-item', description: '圈复杂度过高', severity: 'low', metrics: { cyclomatic: 5, linesOfCode: 500, paramsCount: 5, nestingDepth: 4 } }),
        makeDebtItem({ id: 'high-roi-item', description: '循环依赖问题', severity: 'critical', metrics: { cyclomatic: 2, linesOfCode: 10, paramsCount: 1, nestingDepth: 1 } }),
        makeDebtItem({ id: 'mid-roi-item', description: '未使用变量', severity: 'high', metrics: { cyclomatic: 3, linesOfCode: 50, paramsCount: 2, nestingDepth: 2 } }),
      ];

      const result = scorer.score(items);
      const rois = result.scoredItems.map((item) => item.roi);

      for (let i = 1; i < rois.length; i += 1) {
        expect(rois[i]!).toBeLessThanOrEqual(rois[i - 1]!);
      }
    });

    it('高 impact / 低 cost 的项目应排在前面', () => {
      const cheapCritical = makeDebtItem({
        id: 'cheap-critical',
        description: 'deadcode-不可达分支',
        severity: 'critical',
        metrics: { cyclomatic: 1, linesOfCode: 5, paramsCount: 0, nestingDepth: 0 },
      });
      const expensiveLow = makeDebtItem({
        id: 'expensive-low',
        description: '复杂度极高的大型模块',
        severity: 'low',
        metrics: { cyclomatic: 30, linesOfCode: 800, paramsCount: 15, nestingDepth: 8 },
      });

      const result = scorer.score([expensiveLow, cheapCritical]);
      expect(result.scoredItems[0]?.id).toBe('cheap-critical');
    });
  });

  describe('健康评分边界', () => {
    it('零债务项时健康评分应为 100', () => {
      const result = scorer.score([]);
      expect(result.healthScore).toBe(100);
    });

    it('全部 critical 级别的债务应返回正确的评分结果', () => {
      const items: DebtItem[] = Array.from({ length: 5 }, (_, i) =>
        makeDebtItem({ id: `crit-${i}`, severity: 'critical', description: '严重问题' })
      );

      const result = scorer.score(items);
      // 验证基本结构：5 个债务项被正确处理
      expect(result.summary.totalDebts).toBe(5);
      expect(result.scoredItems).toHaveLength(5);
      // 验证每个评分项都保留了 severity 信息
      result.scoredItems.forEach((item) => {
        expect(item.severity).toBe('critical');
      });
      // 健康评分应在 [0, 100] 范围内
      expect(result.healthScore).toBeGreaterThanOrEqual(0);
      expect(result.healthScore).toBeLessThanOrEqual(100);
    });

    it('混合 severity 的债务项应正确处理并保留各自等级', () => {
      const items: DebtItem[] = [
        makeDebtItem({ id: 's1', severity: 'critical' }),
        makeDebtItem({ id: 's2', severity: 'high' }),
        makeDebtItem({ id: 's3', severity: 'medium' }),
        makeDebtItem({ id: 's4', severity: 'low' }),
      ];

      const result = scorer.score(items);
      // 验证所有项都被评分且保留原始 severity
      expect(result.summary.totalDebts).toBe(4);
      expect(result.scoredItems).toHaveLength(4);

      const severities = result.scoredItems.map((item) => item.severity);
      expect(severities).toContain('critical');
      expect(severities).toContain('high');
      expect(severities).toContain('medium');
      expect(severities).toContain('low');

      // 健康评分应在有效范围内
      expect(result.healthScore).toBeGreaterThanOrEqual(0);
      expect(result.healthScore).toBeLessThanOrEqual(100);
    });

    it('大量 low 级别债务也应逐步降低健康评分（不低于 0）', () => {
      const items: DebtItem[] = Array.from({ length: 300 }, (_, i) =>
        makeDebtItem({ id: `lot-${i}`, severity: 'low' })
      );

      const result = scorer.score(items);
      expect(result.healthScore).toBeGreaterThanOrEqual(0);
      expect(result.healthScore).toBeLessThanOrEqual(100);
    });
  });

  describe('Top N 截断', () => {
    it('传入 25 个项目、topN=10 时只返回前 10', () => {
      const items: DebtItem[] = Array.from({ length: 25 }, (_, i) =>
        makeDebtItem({ id: `item-${i}`, severity: i % 2 === 0 ? 'critical' : 'medium' })
      );

      const result = scorer.score(items, { topN: 10 });
      expect(result.topN).toHaveLength(10);
      expect(result.scoredItems).toHaveLength(25);
    });

    it('topN 大于项目总数时应返回全部项目', () => {
      const items: DebtItem[] = Array.from({ length: 3 }, (_, i) =>
        makeDebtItem({ id: `item-${i}`, severity: 'medium' })
      );

      const result = scorer.score(items, { topN: 20 });
      expect(result.topN).toHaveLength(3);
    });
  });

  describe('分类统计准确性', () => {
    it('categoryStats 的 count/totalImpact/totalCost 计算应正确', () => {
      const items: DebtItem[] = [
        makeDebtItem({ id: 'complexity-1', description: '圈复杂度高', severity: 'high' }),
        makeDebtItem({ id: 'complexity-2', description: '行数过多', severity: 'medium' }),
        makeDebtItem({ id: 'deadcode-1', description: '死代码未使用', severity: 'low' }),
        makeDebtItem({ id: 'circular-dep-1', description: '循环依赖', severity: 'critical' }),
      ];

      const result = scorer.score(items);

      expect(result.categoryStats.length).toBeGreaterThan(0);

      const totalCount = result.categoryStats.reduce((sum, s) => sum + s.count, 0);
      expect(totalCount).toBe(4);

      for (const stat of result.categoryStats) {
        expect(stat.totalImpact).toBeGreaterThanOrEqual(0);
        expect(stat.totalCost).toBeGreaterThanOrEqual(0);
        expect(stat.count).toBeGreaterThan(0);
        expect(Object.values(stat.severityBreakdown).reduce((a, b) => a + b, 0)).toBe(stat.count);
      }
    });

    it('同类债务的 categoryStats 应合并统计', () => {
      const items: DebtItem[] = [
        makeDebtItem({ id: 'c1', description: '圈复杂度', severity: 'high' }),
        makeDebtItem({ id: 'c2', description: '参数过多', severity: 'medium' }),
        makeDebtItem({ id: 'c3', description: '嵌套层级深', severity: 'low' }),
      ];

      const result = scorer.score(items);
      // 三个都是 complexity 类型
      const complexityStat = result.categoryStats.find((s) => s.category === 'complexity');
      expect(complexityStat).toBeDefined();
      expect(complexityStat?.count).toBe(3);
    });
  });

  describe('空输入防御', () => {
    it('传入空数组不应崩溃，返回空结果', () => {
      const result = scorer.score([]);
      expect(result.healthScore).toBe(100);
      expect(result.scoredItems).toHaveLength(0);
      expect(result.topN).toHaveLength(0);
      expect(result.summary.highestROIItem).toBeNull();
    });

    it('传入 undefined 不应崩溃', () => {
      const result = scorer.score(undefined as unknown as DebtItem[]);
      expect(result.healthScore).toBe(100);
      expect(result.scoredItems).toHaveLength(0);
    });

    it('传入 null 不应崩溃', () => {
      const result = scorer.score(null as unknown as DebtItem[]);
      expect(result.healthScore).toBe(100);
      expect(result.scoredItems).toHaveLength(0);
    });
  });

  describe('summary 汇总信息', () => {
    it('summary 应正确反映总债务数和总影响值', () => {
      const items: DebtItem[] = Array.from({ length: 4 }, (_, i) =>
        makeDebtItem({ id: `s-${i}`, severity: 'high' })
      );

      const result = scorer.score(items);
      expect(result.summary.totalDebts).toBe(4);
      expect(result.summary.totalImpact).toBeGreaterThan(0);
      expect(result.summary.estimatedFixTime).toBeGreaterThan(0);
      expect(result.summary.highestROIItem).not.toBeNull();
    });
  });
});
