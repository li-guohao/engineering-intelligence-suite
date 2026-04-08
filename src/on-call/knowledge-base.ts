import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { randomUUID } from 'node:crypto';
import type {
  PostmortemReport,
} from '../shared/types.js';
import { OnCallError, OnCallErrorCode } from '../shared/errors.js';
import { logger } from '../shared/logger.js';

// ==================== 类型定义 ====================

export type RootCauseCategory =
  | 'code-change'
  | 'configuration'
  | 'dependency'
  | 'infrastructure'
  | 'data-issue'
  | 'resource-exhaustion'
  | 'traffic-spike'
  | 'security'
  | 'unknown';

export interface KnowledgeBaseEntry {
  id: string;
  timestamp: string;

  incident: {
    service: string;
    severity: string;
    shortDescription: string;
    duration: string;
  };

  symptoms: {
    alerts: string[];
    errors: string[];
    metrics: string[];
    userReports?: string[];
  };

  diagnosis: {
    rootCause: string;
    category: RootCauseCategory;
    hypothesisPath: string[];
    resolution: string;
    resolutionType: 'config-change' | 'code-fix' | 'rollback' | 'infra-fix' | 'temp-workaround' | 'other';
  };

  metadata: {
    responders: string[];
    tags: string[];
    environment: string;
    relatedEntries?: string[];
    confidence: number;
  };

  improvements: {
    immediate: string[];
    shortTerm: string[];
    longTerm: string[];
  };
}

export interface SearchResult {
  entry: KnowledgeBaseEntry;
  relevanceScore: number;
  matchReasons: string[];
}

export interface SimilarityMatch {
  entry: KnowledgeBaseEntry;
  similarity: number;
  commonSymptoms: string[];
  differences: string[];
  recommendation: string;
}

export interface KnowledgeBaseStats {
  totalEntries: number;
  entriesByCategory: Record<string, number>;
  entriesByEnvironment: Record<string, number>;
  entriesBySeverity: Record<string, number>;
  entriesByMonth: Record<string, number>;
  topTags: { tag: string; count: number }[];
  averageConfidence: number;
  mostCommonRootCauses: { cause: string; count: number }[];
  timeRange: { earliest: string; latest: string };
}

export interface SearchQuery {
  text?: string;
  service?: string;
  category?: RootCauseCategory;
  severity?: string;
  tags?: string[];
  dateRange?: { from: string; to: string };
  limit?: number;
}

export interface KnowledgeBaseOptions {
  storagePath?: string;
  autoSave?: boolean;
  maxEntries?: number;
  similarityThreshold?: number;
}

export interface MaintenanceSuggestion {
  priority: 'high' | 'medium' | 'low';
  category: string;
  title: string;
  description: string;
  actionItems: string[];
  affectedEntries?: number;
}

// ==================== 工具函数 ====================

function generateId(): string {
  return randomUUID();
}

function getTimestamp(): string {
  return new Date().toISOString();
}

function normalizeText(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^\w\s\u4e00-\u9fff]/g, ' ')
    .split(/\s+/)
    .filter((token) => token.length > 1);
}

function calculateCosineSimilarity(vecA: number[], vecB: number[]): number {
  if (vecA.length === 0 || vecB.length === 0) return 0;

  let dotProduct = 0;
  let normA = 0;
  let normB = 0;

  const maxLength = Math.max(vecA.length, vecB.length);

  for (let i = 0; i < maxLength; i++) {
    const a = i < vecA.length ? (vecA[i] ?? 0) : 0;
    const b = i < vecB.length ? (vecB[i] ?? 0) : 0;
    dotProduct += a * b;
    normA += a * a;
    normB += b * b;
  }

  const denominator = Math.sqrt(normA) * Math.sqrt(normB);
  if (denominator === 0) return 0;

  return dotProduct / denominator;
}

function calculateTimeDecay(timestamp: string, baseWeight: number = 1): number {
  const entryDate = new Date(timestamp);
  const now = new Date();
  const monthsDiff = (now.getTime() - entryDate.getTime()) / (1000 * 60 * 60 * 24 * 30);

  if (monthsDiff > 6) return baseWeight * 0.3;

  return baseWeight * (1 - (monthsDiff / 6) * 0.7);
}

// ==================== TF-IDF 向量化器 ====================

class TfIdfVectorizer {
  private vocabulary: Map<string, number> = new Map();
  private idf: Map<number, number> = new Map();
  private documentCount: number = 0;
  private documentFrequency: Map<number, number> = new Map();

  fit(documents: string[][]): void {
    this.documentCount = documents.length;
    this.vocabulary.clear();
    this.documentFrequency.clear();

    const allTerms = new Set<string>();
    documents.forEach((doc) => doc.forEach((term) => allTerms.add(term)));

    let index = 0;
    allTerms.forEach((term) => this.vocabulary.set(term, index++));

    documents.forEach((doc) => {
      const uniqueTerms = new Set(doc);
      uniqueTerms.forEach((term) => {
        const termIndex = this.vocabulary.get(term);
        if (termIndex !== undefined) {
          this.documentFrequency.set(
            termIndex,
            (this.documentFrequency.get(termIndex) ?? 0) + 1
          );
        }
      });
    });

    this.vocabulary.forEach((index) => {
      const df = this.documentFrequency.get(index) ?? 0;
      this.idf.set(index, Math.log(this.documentCount / (df + 1)) + 1);
    });
  }

  transform(document: string[]): number[] {
    const vector = new Array(this.vocabulary.size).fill(0);
    const termCounts = new Map<string, number>();

    document.forEach((term) => {
      termCounts.set(term, (termCounts.get(term) ?? 0) + 1);
    });

    termCounts.forEach((count, term) => {
      const index = this.vocabulary.get(term);
      if (index !== undefined) {
        const tf = count / document.length;
        const idf = this.idf.get(index) ?? 1;
        vector[index] = tf * idf;
      }
    });

    return vector;
  }
}

// ==================== 知识库主类 ====================

/**
 * 故障知识库
 *
 * 用于存储、检索和分析历史故障案例的内存知识库，支持 TF-IDF 向量化语义搜索
 * 和余弦相似度匹配。是 On-Call 模块的核心基础设施，可从 Postmortem 报告导入案例，
 * 为诊断引擎提供历史参考。
 *
 * 核心能力：
 * - **CRUD 操作**：增删改查故障条目
 * - **多维检索**：支持全文、服务名、类别、严重度、标签、时间范围等复合查询
 * - **相似度匹配**：基于症状向量化的相似案例推荐
 * - **统计分析**：按类别/环境/严重度/月份维度的聚合统计
 * - **维护建议**：基于统计数据的自动化治理建议生成
 * - **持久化**：JSON 格式的文件导入导出
 * - **Postmortem 导入**：从复盘报告自动提取结构化条目
 *
 * @example
 * ```ts
 * import { KnowledgeBase } from 'engineering-intelligence-suite';
 *
 * // 创建实例
 * const kb = new KnowledgeBase({ autoSave: true, maxEntries: 5000 });
 *
 * // 添加故障条目
 * const entry = kb.add({
 *   incident: { service: 'payment-api', severity: 'major', shortDescription: 'Payment timeout', duration: '45min' },
 *   symptoms: { alerts: ['HighLatency'], errors: ['ETIMEDOUT'], metrics: ['CPU > 90%'] },
 *   diagnosis: { rootCause: 'DB pool exhausted', category: 'resource-exhaustion', hypothesisPath: [], resolution: 'Scale DB', resolutionType: 'config-change' },
 *   metadata: { responders: ['alice'], tags: ['database'], environment: 'prod', confidence: 85 },
 *   improvements: { immediate: ['Monitor pool'], shortTerm: ['Auto-scale'], longTerm: ['Connection proxy'] },
 * });
 *
 * // 相似案例检索
 * const similar = kb.findSimilar(['HighLatency', 'timeout', 'CPU high']);
 *
 * // 复合查询
 * const results = kb.search({ service: 'payment-api', category: 'resource-exhaustion', limit: 10 });
 *
 * // 统计与维护建议
 * const stats = kb.getStats();
 * const suggestions = kb.generateMaintenanceSuggestions(stats);
 *
 * // 持久化
 * await kb.saveToFile('./kb.json');
 * await kb.loadFromFile('./kb.json');
 * ```
 */
export class KnowledgeBase {
  private entries: Map<string, KnowledgeBaseEntry> = new Map();
  private options: Required<KnowledgeBaseOptions>;
  private vectorizer: TfIdfVectorizer = new TfIdfVectorizer();

  /**
   * 创建知识库实例
   *
   * @param options - 可选配置项
   * @param options.storagePath - 默认持久化文件路径，默认 ~/.eis/knowledge-base.json
   * @param options.autoSave - 是否在每次增删改后自动保存，默认 false
   * @param options.maxEntries - 最大条目容量限制，默认 10000
   * @param options.similarityThreshold - 相似度匹配最低阈值（0-100），默认 20
   */
  constructor(options: KnowledgeBaseOptions = {}) {
    this.options = {
      storagePath: options.storagePath ?? join(
        process.env.USERPROFILE || process.env.HOME || '.',
        '.eis',
        'knowledge-base.json'
      ),
      autoSave: options.autoSave ?? false,
      maxEntries: options.maxEntries ?? 10000,
      similarityThreshold: options.similarityThreshold ?? 20,
    };
  }

  // ==================== CRUD 操作 ====================

  /**
   * 添加故障条目到知识库
   *
   * 自动生成唯一 ID 和时间戳，并重建 TF-IDF 索引。
   * 若启用 autoSave，将自动持久化到文件。
   *
   * @param entryData - 条目数据（不含 id 和 timestamp，由系统自动生成）
   * @param entryData.incident - 事故基本信息（service 为必填）
   * @param entryData.symptoms - 症状信息（至少包含 alerts/errors/metrics 中的一项）
   * @param entryData.diagnosis - 诊断信息（rootCause 为必填）
   * @param entryData.metadata - 元数据（confidence 范围 0-100）
   * @param entryData.improvements - 改进措施（分 immediate/shortTerm/longTerm 三级）
   * @returns 完整的条目数据（含自动生成的 id 和 timestamp）
   * @throws {Error} 缺少必填字段（incident.service、diagnosis.rootCause、至少一个症状）时抛出异常
   */
  add(entryData: Omit<KnowledgeBaseEntry, 'id' | 'timestamp'>): KnowledgeBaseEntry {
    if (!entryData.incident?.service) {
      throw new OnCallError('incident.service is required', OnCallErrorCode.KNOWLEDGE_BASE_ERROR, false, { field: 'incident.service' });
    }
    if (!entryData.diagnosis?.rootCause) {
      throw new OnCallError('diagnosis.rootCause is required', OnCallErrorCode.KNOWLEDGE_BASE_ERROR, false, { field: 'diagnosis.rootCause' });
    }
    if (!entryData.symptoms || (!entryData.symptoms.alerts?.length && !entryData.symptoms.errors?.length && !entryData.symptoms.metrics?.length)) {
      throw new OnCallError('At least one symptom (alerts, errors, or metrics) is required', OnCallErrorCode.KNOWLEDGE_BASE_ERROR, false, { field: 'symptoms' });
    }
    if (entryData.metadata.confidence !== undefined && (entryData.metadata.confidence < 0 || entryData.metadata.confidence > 100)) {
      throw new OnCallError('metadata.confidence must be between 0 and 100', OnCallErrorCode.KNOWLEDGE_BASE_ERROR, false, { field: 'metadata.confidence', value: entryData.metadata.confidence });
    }

    if (this.entries.size >= this.options.maxEntries) {
      logger.warn(`Knowledge base has reached maximum capacity (${this.options.maxEntries} entries). Consider exporting old entries.`);
    }

    const entry: KnowledgeBaseEntry = {
      ...entryData,
      id: generateId(),
      timestamp: getTimestamp(),
    };

    this.entries.set(entry.id, entry);
    this.rebuildIndex();

    if (this.options.autoSave) {
      this.saveToFile(this.options.storagePath).catch(console.error);
    }

    return entry;
  }

  /**
   * 根据 ID 获取故障条目
   *
   * @param id - 条目唯一标识符
   * @returns 对应的条目数据，若不存在则返回 undefined
   * @throws {Error} id 为空时抛出异常
   */
  get(id: string): KnowledgeBaseEntry | undefined {
    if (!id) {
      throw new OnCallError('Entry ID is required', OnCallErrorCode.KNOWLEDGE_BASE_ERROR, false, { operation: 'get' });
    }
    return this.entries.get(id);
  }

  /**
   * 更新已有故障条目
   *
   * 执行浅合并更新，保留 id 和原始 timestamp 不变，自动重建 TF-IDF 索引。
   * 若启用 autoSave，将自动持久化到文件。
   *
   * @param id - 条目唯一标识符
   * @param updates - 需要更新的字段（部分更新）
   * @returns 更新后的完整条目数据；若 id 不存在则返回 null
   * @throws {Error} id 为空或 confidence 超出 [0,100] 范围时抛出异常
   */
  update(id: string, updates: Partial<KnowledgeBaseEntry>): KnowledgeBaseEntry | null {
    if (!id) {
      throw new OnCallError('Entry ID is required', OnCallErrorCode.KNOWLEDGE_BASE_ERROR, false, { operation: 'update' });
    }

    const existing = this.entries.get(id);
    if (!existing) {
      return null;
    }

    if (updates.metadata?.confidence !== undefined && (updates.metadata.confidence < 0 || updates.metadata.confidence > 100)) {
      throw new OnCallError('metadata.confidence must be between 0 and 100', OnCallErrorCode.KNOWLEDGE_BASE_ERROR, false, { field: 'metadata.confidence', value: updates.metadata.confidence });
    }

    const updated: KnowledgeBaseEntry = {
      ...existing,
      ...updates,
      id: existing.id,
      timestamp: existing.timestamp,
    };

    this.entries.set(id, updated);
    this.rebuildIndex();

    if (this.options.autoSave) {
      this.saveToFile(this.options.storagePath).catch(console.error);
    }

    return updated;
  }

  /**
   * 删除故障条目
   *
   * 同时自动重建 TF-IDF 索引。若启用 autoSave，将自动持久化到文件。
   *
   * @param id - 条目唯一标识符
   * @returns 是否成功删除（false 表示 id 不存在）
   * @throws {Error} id 为空时抛出异常
   */
  delete(id: string): boolean {
    if (!id) {
      throw new OnCallError('Entry ID is required', OnCallErrorCode.KNOWLEDGE_BASE_ERROR, false, { operation: 'delete' });
    }

    const deleted = this.entries.delete(id);
    if (deleted) {
      this.rebuildIndex();
      if (this.options.autoSave) {
        this.saveToFile(this.options.storagePath).catch(console.error);
      }
    }
    return deleted;
  }

  // ==================== 查询操作 ====================

  /**
   * 复合条件搜索故障条目
   *
   * 支持多维度过滤（全文、服务名、类别、严重度、标签、时间范围），
   * 结果按相关性评分降序排列，并应用时间衰减加权。
   *
   * @param query - 查询条件（所有字段可选，空查询返回全部条目按时间排序）
   * @param query.text - 全文搜索关键词
   * @param query.service - 服务名称精确匹配
   * @param query.category - 根因类别过滤
   * @param query.severity - 严重度过滤
   * @param query.tags - 标签匹配（任一匹配即命中）
   * @param query.dateRange - 时间范围 { from, to }，ISO 格式
   * @param query.limit - 返回结果上限，默认 50
   * @returns 匹配结果数组，每项包含条目数据、相关性评分和匹配原因
   */
  search(query: SearchQuery): SearchResult[] {
    const results: SearchResult[] = [];
    const limit = query.limit ?? 50;

    for (const entry of this.entries.values()) {
      let score = 0;
      const reasons: string[] = [];

      // 全文搜索
      if (query.text) {
        const searchText = query.text.toLowerCase();
        const searchableFields = [
          entry.incident.shortDescription,
          entry.diagnosis.rootCause,
          entry.diagnosis.resolution,
          ...entry.symptoms.alerts,
          ...entry.symptoms.errors,
          ...entry.symptoms.metrics,
          ...(entry.symptoms.userReports ?? []),
          ...entry.metadata.tags,
        ].join(' ').toLowerCase();

        if (searchableFields.includes(searchText)) {
          score += 40;
          reasons.push(`Exact match in description or symptoms`);
        } else {
          const terms = normalizeText(searchText);
          const matchedTerms = terms.filter((term) => searchableFields.includes(term));
          if (matchedTerms.length > 0) {
            score += Math.min(30, matchedTerms.length * 5);
            reasons.push(`Matched ${matchedTerms.length} keywords`);
          }
        }
      }

      // 服务过滤
      if (query.service) {
        if (entry.incident.service.toLowerCase() === query.service.toLowerCase()) {
          score += 15;
          reasons.push(`Service match: ${query.service}`);
        } else {
          continue;
        }
      }

      // 类别过滤
      if (query.category) {
        if (entry.diagnosis.category === query.category) {
          score += 10;
          reasons.push(`Category match: ${query.category}`);
        } else {
          continue;
        }
      }

      // 严重度过滤
      if (query.severity) {
        if (entry.incident.severity.toLowerCase() === query.severity.toLowerCase()) {
          score += 5;
          reasons.push(`Severity match: ${query.severity}`);
        } else {
          continue;
        }
      }

      // 标签过滤
      if (query.tags && query.tags.length > 0) {
        const matchedTags = query.tags.filter((tag) =>
          entry.metadata.tags.some((t) => t.toLowerCase() === tag.toLowerCase())
        );
        if (matchedTags.length > 0) {
          score += matchedTags.length * 8;
          reasons.push(`Matched tags: ${matchedTags.join(', ')}`);
        } else {
          continue;
        }
      }

      // 时间范围过滤
      if (query.dateRange) {
        const entryTime = new Date(entry.timestamp).getTime();
        const fromTime = new Date(query.dateRange.from).getTime();
        const toTime = new Date(query.dateRange.to).getTime();

        if (entryTime < fromTime || entryTime > toTime) {
          continue;
        }
        reasons.push(`Within date range`);
      }

      // 时间衰减加权
      score *= calculateTimeDecay(entry.timestamp);

      if (score > 0) {
        results.push({ entry, relevanceScore: Math.min(100, Math.round(score)), matchReasons: reasons });
      }
    }

    results.sort((a, b) => b.relevanceScore - a.relevanceScore);
    return results.slice(0, limit);
  }

  /**
   * 基于症状的相似案例检索
   *
   * 使用 TF-IDF 向量化 + 余弦相似度匹配，找出与给定症状最相似的历史故障案例。
   * 结果包含相似度评分、共同/差异症状及处理建议。
   *
   * @param symptoms - 当前故障的症状描述数组（如错误日志关键词、告警信息等）
   * @param limit - 返回结果数量上限，默认 5
   * @returns 相似案例数组，按相似度降序排列，每项含条目、相似度、共同/差异症状和建议
   * @throws {Error} symptoms 为空数组时抛出异常
   */
  findSimilar(symptoms: string[], limit: number = 5): SimilarityMatch[] {
    if (!symptoms || symptoms.length === 0) {
      throw new OnCallError('Symptoms array cannot be empty', OnCallErrorCode.KNOWLEDGE_BASE_ERROR, false, { operation: 'findSimilar' });
    }

    const normalizedSymptoms = symptoms.flatMap((s) => normalizeText(s));
    const queryVector = this.vectorizer.transform(normalizedSymptoms);

    const matches: SimilarityMatch[] = [];

    for (const entry of this.entries.values()) {
      const entrySymptoms = [
        ...entry.symptoms.alerts.flatMap(normalizeText),
        ...entry.symptoms.errors.flatMap(normalizeText),
        ...entry.symptoms.metrics.flatMap(normalizeText),
        ...(entry.symptoms.userReports ?? []).flatMap(normalizeText),
      ];

      const entryVector = this.vectorizer.transform(entrySymptoms);
      const rawSimilarity = calculateCosineSimilarity(queryVector, entryVector);
      const timeDecayedSimilarity = rawSimilarity * calculateTimeDecay(entry.timestamp, 100);
      const finalSimilarity = Math.round(timeDecayedSimilarity);

      if (finalSimilarity >= this.options.similarityThreshold) {
        const commonSymptoms = normalizedSymptoms.filter((s) => entrySymptoms.includes(s));
        const differences = normalizedSymptoms.filter((s) => !entrySymptoms.includes(s));

        matches.push({
          entry,
          similarity: finalSimilarity,
          commonSymptoms,
          differences,
          recommendation: this.generateRecommendation(entry, finalSimilarity),
        });
      }
    }

    matches.sort((a, b) => b.similarity - a.similarity);
    return matches.slice(0, limit);
  }

  private generateRecommendation(entry: KnowledgeBaseEntry, similarity: number): string {
    if (similarity > 80) {
      return `Highly similar case (${similarity}% match). Consider applying the same resolution: ${entry.diagnosis.resolution}`;
    } else if (similarity > 50) {
      return `Moderately similar case. Review hypothesis path: ${entry.diagnosis.hypothesisPath.join(' → ')}`;
    } else {
      return `Partially similar case. Check category [${entry.diagnosis.category}] for reference.`;
    }
  }

  // ==================== 统计操作 ====================

  /**
   * 获取知识库统计摘要
   *
   * 计算并返回知识库的多维聚合统计数据，包括：
   * 总条目数、按类别/环境/严重度/月份的分布、Top 标签、
   * 平均诊断置信度、最常见根因、时间范围等。
   *
   * @returns 统计数据对象；空库时返回零值结构（totalEntries: 0）
   */
  getStats(): KnowledgeBaseStats {
    const entries = Array.from(this.entries.values());

    if (entries.length === 0) {
      return {
        totalEntries: 0,
        entriesByCategory: {},
        entriesByEnvironment: {},
        entriesBySeverity: {},
        entriesByMonth: {},
        topTags: [],
        averageConfidence: 0,
        mostCommonRootCauses: [],
        timeRange: { earliest: '', latest: '' },
      };
    }

    const entriesByCategory: Record<string, number> = {};
    const entriesByEnvironment: Record<string, number> = {};
    const entriesBySeverity: Record<string, number> = {};
    const entriesByMonth: Record<string, number> = {};
    const tagCounts: Map<string, number> = new Map();
    const rootCauseCounts: Map<string, number> = new Map();
    let totalConfidence = 0;
    let earliest = entries[0]!.timestamp;
    let latest = entries[0]!.timestamp;

    const twelveMonthsAgo = new Date();
    twelveMonthsAgo.setMonth(twelveMonthsAgo.getMonth() - 12);

    for (const entry of entries) {
      // 分类统计
      entriesByCategory[entry.diagnosis.category] = (entriesByCategory[entry.diagnosis.category] ?? 0) + 1;
      entriesByEnvironment[entry.metadata.environment] = (entriesByEnvironment[entry.metadata.environment] ?? 0) + 1;
      entriesBySeverity[entry.incident.severity] = (entriesBySeverity[entry.incident.severity] ?? 0) + 1;

      // 月度统计（近12个月）
      const entryDate = new Date(entry.timestamp);
      if (entryDate >= twelveMonthsAgo) {
        const monthKey = `${entryDate.getFullYear()}-${String(entryDate.getMonth() + 1).padStart(2, '0')}`;
        entriesByMonth[monthKey] = (entriesByMonth[monthKey] ?? 0) + 1;
      }

      // 标签统计
      entry.metadata.tags.forEach((tag) => {
        tagCounts.set(tag, (tagCounts.get(tag) ?? 0) + 1);
      });

      // 根因统计
      rootCauseCounts.set(entry.diagnosis.rootCause, (rootCauseCounts.get(entry.diagnosis.rootCause) ?? 0) + 1);

      // 置信度累加
      totalConfidence += entry.metadata.confidence;

      // 时间范围
      if (entry.timestamp < earliest) earliest = entry.timestamp;
      if (entry.timestamp > latest) latest = entry.timestamp;
    }

    // 排序获取 Top 标签和根因
    const topTags = Array.from(tagCounts.entries())
      .sort((a, b) => b[1] - a[1])
      .slice(0, 10)
      .map(([tag, count]) => ({ tag, count }));

    const mostCommonRootCauses = Array.from(rootCauseCounts.entries())
      .sort((a, b) => b[1] - a[1])
      .slice(0, 5)
      .map(([cause, count]) => ({ cause, count }));

    return {
      totalEntries: entries.length,
      entriesByCategory,
      entriesByEnvironment,
      entriesBySeverity,
      entriesByMonth,
      topTags,
      averageConfidence: Math.round(totalConfidence / entries.length),
      mostCommonRootCauses,
      timeRange: { earliest, latest },
    };
  }

  /**
   * 基于统计数据生成维护建议
   *
   * 分析知识库的统计特征，自动识别潜在问题并生成可操作的治理建议：
   * - 高频故障类别检测（某类占比 >30% 时告警）
   * - 生产环境问题集中度分析
   * - 诊断置信度偏低警告
   * - 近期故障率异常下降（回归测试窗口期提示）
   * - 重复性根因治理建议
   *
   * @param stats - 由 getStats() 返回的统计对象
   * @returns 维护建议数组，按优先级排序（high → medium → low）
   */
  generateMaintenanceSuggestions(stats: KnowledgeBaseStats): MaintenanceSuggestion[] {
    const suggestions: MaintenanceSuggestion[] = [];

    // 高频故障类别检测
    const categoryEntries = Object.entries(stats.entriesByCategory);
    if (categoryEntries.length > 0) {
      const sorted = categoryEntries.sort((a, b) => b[1] - a[1]);
      const [topCategory, count] = sorted[0]!;
      const ratio = count / stats.totalEntries;
      if (ratio > 0.3) {
        suggestions.push({
          priority: 'high',
          category: 'fault-pattern',
          title: `高频故障类别: ${topCategory}`,
          description: `"${topCategory}" 类故障占比 ${Math.round(ratio * 100)}%，建议进行专项治理`,
          actionItems: [
            `审查所有 "${topCategory}" 类历史案例的根因模式`,
            `制定针对性的预防措施和监控策略`,
            `考虑技术方案改进以减少此类故障发生频率`,
          ],
          affectedEntries: count,
        });
      }
    }

    // 环境问题分析
    const envEntries = Object.entries(stats.entriesByEnvironment);
    const prodIssues = envEntries.find(([env]) => env === 'prod')?.[1] ?? 0;
    if (prodIssues > stats.totalEntries * 0.7) {
      suggestions.push({
        priority: 'high',
        category: 'environment',
        title: '生产环境问题集中',
        description: `${Math.round(prodIssues / stats.totalEntries * 100)}% 的故障发生在生产环境，建议加强生产环境的监控和预警机制`,
        actionItems: [
          '评估当前生产环境的监控覆盖率和告警阈值',
          '增加预发布环境的测试深度',
          '建立变更审批和灰度发布流程',
        ],
        affectedEntries: prodIssues,
      });
    }

    // 置信度偏低警告
    if (stats.averageConfidence < 60 && stats.totalEntries > 5) {
      suggestions.push({
        priority: 'medium',
        category: 'documentation',
        title: '诊断置信度偏低',
        description: `平均诊断置信度为 ${stats.averageConfidence}%，低于健康水平 (60%)，表明诊断过程可能存在不确定性`,
        actionItems: [
          '完善故障排查文档和决策树',
          '组织定期的故障演练 (GameDay)',
          '建立诊断结果复核机制',
          '补充自动化诊断工具',
        ],
      });
    }

    // 长期未发生的潜在风险
    const monthsWithData = Object.keys(stats.entriesByMonth);
    if (monthsWithData.length > 6) {
      const recentMonths = monthsWithData.slice(-3);
      const olderMonths = monthsWithData.slice(0, -3);
      const recentTotal = recentMonths.reduce((sum, m) => sum + (stats.entriesByMonth[m] ?? 0), 0);
      const olderTotal = olderMonths.reduce((sum, m) => sum + (stats.entriesByMonth[m] ?? 0), 0);

      if (olderTotal > 0 && recentTotal / olderTotal < 0.3) {
        suggestions.push({
          priority: 'low',
          category: 'regression-testing',
          title: '近期故障率显著下降',
          description: '近期故障数量相比历史平均水平大幅下降，建议利用此窗口期加强回归测试和系统韧性建设',
          actionItems: [
            '对历史高频故障场景进行回归测试',
            '验证现有防护措施的有效性',
            '更新应急预案和 runbook',
            '评估是否可以下线过时的临时解决方案',
          ],
        });
      }
    }

    // 常见根因治理建议
    if (stats.mostCommonRootCauses.length > 0) {
      const topCause = stats.mostCommonRootCauses[0]!;
      if (topCause.count >= 3) {
        suggestions.push({
          priority: 'medium',
          category: 'root-cause',
          title: `重复性根因: ${topCause.cause.substring(0, 50)}${topCause.cause.length > 50 ? '...' : ''}`,
          description: `该根因已导致 ${topCause.count} 次故障，建议从根本上消除`,
          actionItems: [
            '分析该根因的根本来源（可能是流程、架构或人为因素）',
            '制定长期修复计划而非临时规避',
            '添加针对性的自动化检测或防护',
          ],
          affectedEntries: topCause.count,
        });
      }
    }

    return suggestions;
  }

  // ==================== 持久化操作 ====================

  /**
   * 将知识库持久化到 JSON 文件
   *
   * 自动创建不存在的目录。所有条目以 JSON 数组格式写入。
   *
   * @param path - 目标文件路径（如 './data/kb.json'）
   * @throws {Error} 文件写入失败或路径无效时抛出异常
   */
  async saveToFile(path: string): Promise<void> {
    try {
      const dir = dirname(path);
      if (!existsSync(dir)) {
        mkdirSync(dir, { recursive: true });
      }

      const data = Array.from(this.entries.values());
      writeFileSync(path, JSON.stringify(data, null, 2), 'utf-8');
    } catch (error) {
      throw new OnCallError(
        `Failed to save knowledge base to ${path}: ${error instanceof Error ? error.message : String(error)}`,
        OnCallErrorCode.KNOWLEDGE_BASE_ERROR,
        false,
        { operation: 'saveToFile', path }
      );
    }
  }

  /**
   * 从 JSON 文件加载知识库数据
   *
   * 读取并解析 JSON 文件，合并导入条目到当前知识库（已存在的条目执行深度合并）。
   * 导入完成后自动重建 TF-IDF 索引。
   *
   * @param path - 源文件路径（如 './data/kb.json'）
   * @throws {Error} 文件不存在、格式非法或读取失败时抛出异常
   */
  async loadFromFile(path: string): Promise<void> {
    try {
      if (!existsSync(path)) {
        throw new OnCallError(`File not found: ${path}`, OnCallErrorCode.KNOWLEDGE_BASE_ERROR, false, { operation: 'loadFromFile', path });
      }

      const content = readFileSync(path, 'utf-8');
      const data: unknown = JSON.parse(content);

      if (!Array.isArray(data)) {
        throw new OnCallError('Invalid format: expected an array of entries', OnCallErrorCode.KNOWLEDGE_BASE_ERROR, false, { operation: 'loadFromFile', path });
      }

      let importCount = 0;

      for (const item of data) {
        if (!this.validateEntry(item)) {
          console.warn('Skipping invalid entry:', item);
          continue;
        }

        const entry = item as KnowledgeBaseEntry;

        if (this.entries.has(entry.id)) {
          const existing = this.entries.get(entry.id)!;
          const merged: KnowledgeBaseEntry = {
            ...existing,
            ...entry,
            incident: { ...existing.incident, ...entry.incident },
            symptoms: { ...existing.symptoms, ...entry.symptoms },
            diagnosis: { ...existing.diagnosis, ...entry.diagnosis },
            metadata: { ...existing.metadata, ...entry.metadata },
            improvements: {
              immediate: [...new Set([...existing.improvements.immediate, ...entry.improvements.immediate])],
              shortTerm: [...new Set([...existing.improvements.shortTerm, ...entry.improvements.shortTerm])],
              longTerm: [...new Set([...existing.improvements.longTerm, ...entry.improvements.longTerm])],
            },
          };
          this.entries.set(entry.id, merged);
        } else {
          this.entries.set(entry.id, entry);
        }

        importCount++;
      }

      this.rebuildIndex();
      logger.info(`Loaded ${importCount} entries from ${path}`);
    } catch (error) {
      throw new OnCallError(
        `Failed to load knowledge base from ${path}: ${error instanceof Error ? error.message : String(error)}`,
        OnCallErrorCode.KNOWLEDGE_BASE_ERROR,
        false,
        { operation: 'loadFromFile', path }
      );
    }
  }

  private validateEntry(item: unknown): boolean {
    if (typeof item !== 'object' || item === null) return false;
    const entry = item as Record<string, unknown>;

    return (
      typeof entry.id === 'string' &&
      typeof entry.timestamp === 'string' &&
      typeof entry.incident === 'object' &&
      entry.incident !== null &&
      typeof (entry.incident as Record<string, unknown>).service === 'string' &&
      typeof entry.diagnosis === 'object' &&
      entry.diagnosis !== null &&
      typeof (entry.diagnosis as Record<string, unknown>).rootCause === 'string' &&
      typeof entry.symptoms === 'object' &&
      entry.symptoms !== null
    );
  }

  // ==================== 批量操作 ====================

  /**
   * 从 Postmortem 报告导入故障条目
   *
   * 自动从 PostmortemReport 中提取结构化信息（症状、根因、改进措施等），
   * 映射为 KnowledgeBaseEntry 格式并添加到知识库。
   *
   * @param report - Postmortem 报告对象（需包含 timeline、rootCause、impact、improvements 等字段）
   * @returns 导入后生成的知识库条目
   * @throws {Error} report 为空、缺少时间线或根因信息时抛出异常
   */
  importFromPostmortem(report: PostmortemReport): KnowledgeBaseEntry {
    if (!report) {
      throw new OnCallError('Postmortem report is required', OnCallErrorCode.KNOWLEDGE_BASE_ERROR, false, { operation: 'importFromPostmortem' });
    }
    if (!report.timeline || report.timeline.length === 0) {
      throw new OnCallError('Postmortem report must have timeline entries', OnCallErrorCode.KNOWLEDGE_BASE_ERROR, false, { operation: 'importFromPostmortem' });
    }
    if (!report.rootCause) {
      throw new OnCallError('Postmortem report must have root cause analysis', OnCallErrorCode.KNOWLEDGE_BASE_ERROR, false, { operation: 'importFromPostmortem' });
    }

    // 从时间线提取症状信息
    const alerts: string[] = [];
    const errors: string[] = [];
    const metrics: string[] = [];

    report.timeline.forEach((entry) => {
      const eventLower = entry.event.toLowerCase();
      if (eventLower.includes('alert') || eventLower.includes('告警')) {
        alerts.push(entry.event);
      }
      if (eventLower.includes('error') || eventLower.includes('错误') || eventLower.includes('exception') || eventLower.includes('异常')) {
        errors.push(entry.event);
      }
      if (eventLower.includes('cpu') || eventLower.includes('memory') || eventLower.includes('latency') || eventLower.includes('延迟')) {
        metrics.push(entry.event);
      }
    });

    // 映射根因分类
    const categoryMap: Record<string, RootCauseCategory> = {
      'code-bug': 'code-change',
      infrastructure: 'infrastructure',
      configuration: 'configuration',
      'third-party': 'dependency',
      'human-error': 'configuration',
      unknown: 'unknown',
    };

    // 从改进措施中提取行动项
    const immediate: string[] = [];
    const shortTerm: string[] = [];
    const longTerm: string[] = [];

    report.improvements.forEach((action) => {
      switch (action.priority) {
        case 'p0':
        case 'p1':
          immediate.push(action.title);
          break;
        case 'p2':
          shortTerm.push(action.title);
          break;
        case 'p3':
          longTerm.push(action.title);
          break;
      }
    });

    // 提取服务名（从影响的服务列表或时间线推断）
    const service = report.impact.servicesAffected[0] ?? 'unknown-service';

    // 推断严重度
    const severity = report.impact.downtimeMinutes > 60 ? 'critical' :
                      report.impact.downtimeMinutes > 15 ? 'major' : 'minor';

    // 推断持续时间
    const duration = report.impact.downtimeMinutes > 0
      ? `${report.impact.downtimeMinutes}min`
      : 'unknown';

    // 构建假设路径（从时间线的关键事件推断）
    const hypothesisPath = report.timeline
      .filter((e) => e.severity === 'warning' || e.severity === 'critical')
      .slice(0, 5)
      .map((e) => e.event);

    // 推断解决类型
    const resolutionTypeMap: Record<string, KnowledgeBaseEntry['diagnosis']['resolutionType']> = {
      'code-bug': 'code-fix',
      infrastructure: 'infra-fix',
      configuration: 'config-change',
      'third-party': 'other',
      'human-error': 'config-change',
      unknown: 'temp-workaround',
    };

    const entryData: Omit<KnowledgeBaseEntry, 'id' | 'timestamp'> = {
      incident: {
        service,
        severity,
        shortDescription: report.rootCause.primaryCause,
        duration,
      },
      symptoms: {
        alerts,
        errors,
        metrics,
      },
      diagnosis: {
        rootCause: report.rootCause.primaryCause,
        category: categoryMap[report.rootCause.category] ?? 'unknown',
        hypothesisPath,
        resolution: report.lessonsLearned.join('; ') || 'See postmortem details',
        resolutionType: resolutionTypeMap[report.rootCause.category] ?? 'other',
      },
      metadata: {
        responders: report.improvements.map((a) => a.owner).filter(Boolean),
        tags: ['postmortem-import', report.rootCause.category],
        environment: 'prod',
        confidence: 75,
      },
      improvements: {
        immediate,
        shortTerm,
        longTerm,
      },
    };

    return this.add(entryData);
  }

  /**
   * 导出所有条目（按时间降序）
   *
   * @returns 所有知识库条目的数组，按 timestamp 降序排列（最新的在前）
   */
  exportAll(): KnowledgeBaseEntry[] {
    return Array.from(this.entries.values()).sort(
      (a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime()
    );
  }

  // ==================== 内部方法 ====================

  private rebuildIndex(): void {
    const documents: string[][] = [];

    for (const entry of this.entries.values()) {
      const doc = [
        ...entry.symptoms.alerts.flatMap(normalizeText),
        ...entry.symptoms.errors.flatMap(normalizeText),
        ...entry.symptoms.metrics.flatMap(normalizeText),
        ...(entry.symptoms.userReports ?? []).flatMap(normalizeText),
      ];
      documents.push(doc);
    }

    if (documents.length > 0) {
      this.vectorizer.fit(documents);
    }
  }

  /**
   * 清空知识库
   *
   * 删除所有条目并重置 TF-IDF 向量化器。此操作不可撤销。
   */
  clear(): void {
    this.entries.clear();
    this.vectorizer = new TfIdfVectorizer();
  }

  /**
   * 获取知识库当前条目数量
   *
   * @readonly
   */
  get size(): number {
    return this.entries.size;
  }
}

// ==================== 使用示例 ====================

/**
 * 使用示例：
 *
 * ```typescript
 * import { KnowledgeBase } from './knowledge-base.js';
 *
 * // 创建实例
 * const kb = new KnowledgeBase({
 *   autoSave: true,
 *   maxEntries: 5000,
 *   similarityThreshold: 25,
 * });
 *
 * // 添加条目
 * const entry = kb.add({
 *   incident: {
 *     service: 'payment-api',
 *     severity: 'major',
 *     shortDescription: 'Payment timeout during peak hours',
 *     duration: '45min',
 *   },
 *   symptoms: {
 *     alerts: ['HighLatency', 'ErrorRateIncreased'],
 *     errors: ['ETIMEDOUT', 'Connection refused'],
 *     metrics: ['CPU > 90%', 'Memory usage critical'],
 *     userReports: ['Cannot complete payment'],
 *   },
 *   diagnosis: {
 *     rootCause: 'Database connection pool exhausted',
 *     category: 'resource-exhaustion',
 *     hypothesisPath: [
 *       'Network issue?',
 *       'Database overload?',
 *       'Connection pool misconfiguration?',
 *     ],
 *     resolution: 'Increased connection pool size and added circuit breaker',
 *     resolutionType: 'config-change',
 *   },
 *   metadata: {
 *     responders: ['alice', 'bob'],
 *     tags: ['database', 'performance', 'payment'],
 *     environment: 'prod',
 *     confidence: 85,
 *   },
 *   improvements: {
 *     immediate: ['Monitor connection pool usage'],
 *     shortTerm: ['Implement auto-scaling for DB connections'],
 *     longTerm: ['Migrate to connection pooling proxy'],
 *   },
 * });
 *
 * // 搜索相似事件
 * const similar = kb.findSimilar(['HighLatency', 'timeout', 'CPU high']);
 *
 * // 复合查询
 * const results = kb.search({
 *   service: 'payment-api',
 *   category: 'resource-exhaustion',
 *   tags: ['database'],
 *   limit: 10,
 * });
 *
 * // 获取统计信息
 * const stats = kb.getStats();
 * const suggestions = kb.generateMaintenanceSuggestions(stats);
 *
 * // 持久化
 * await kb.saveToFile('./kb-data.json');
 * await kb.loadFromFile('./kb-data.json');
 *
 * // 从 Postmortem 导入
 * const importedEntry = kb.importFromPostmortem(postmortemReport);
 * ```
 */

// ==================== 单元测试示例 ====================

/*
 * 单元测试示例（使用 Vitest）：
 *
 * ```typescript
 * import { describe, it, expect, beforeEach } from 'vitest';
 * import { KnowledgeBase, type KnowledgeBaseEntry } from './knowledge-base.js';
 * import type { PostmortemReport } from '../shared/types.js';
 *
 * describe('KnowledgeBase', () => {
 *   let kb: KnowledgeBase;
 *
 *   beforeEach(() => {
 *     kb = new KnowledgeBase({ autoSave: false });
 *   });
 *
 *   describe('CRUD Operations', () => {
 *     it('should add a new entry', () => {
 *       const entry = kb.add(createTestEntry());
 *       expect(entry.id).toBeDefined();
 *       expect(entry.timestamp).toBeDefined();
 *       expect(kb.size).toBe(1);
 *     });
 *
 *     it('should retrieve an entry by ID', () => {
 *       const added = kb.add(createTestEntry());
 *       const retrieved = kb.get(added.id);
 *       expect(retrieved).toEqual(added);
 *     });
 *
 *     it('should update an entry', () => {
 *       const added = kb.add(createTestEntry());
 *       const updated = kb.update(added.id, {
 *         metadata: { ...added.metadata, confidence: 95 },
 *       });
 *       expect(updated).not.toBeNull();
 *       expect(updated!.metadata.confidence).toBe(95);
 *     });
 *
 *     it('should delete an entry', () => {
 *       const added = kb.add(createTestEntry());
 *       expect(kb.delete(added.id)).toBe(true);
 *       expect(kb.get(added.id)).toBeUndefined();
 *       expect(kb.size).toBe(0);
 *     });
 *
 *     it('should throw on invalid input', () => {
 *       expect(() => kb.add({} as any)).toThrow();
 *       expect(() => kb.add({ ...createTestEntry(), metadata: { confidence: 101 } })).toThrow();
 *     });
 *   });
 *
 *   describe('Search Operations', () => {
 *     beforeEach(() => {
 *       kb.add(createTestEntry({
 *         incident: { service: 'api-gateway', severity: 'major', shortDescription: 'High latency', duration: '30min' },
 *         symptoms: { alerts: ['CPU High'], errors: ['Timeout'], metrics: ['Latency > 2s'] },
 *         diagnosis: { rootCause: 'DB overload', category: 'resource-exhaustion', hypothesisPath: [], resolution: 'Scale DB', resolutionType: 'infra-fix' },
 *         metadata: { responders: [], tags: ['performance'], environment: 'prod', confidence: 80 },
 *         improvements: { immediate: [], shortTerm: [], longTerm: [] },
 *       }));
 *       kb.add(createTestEntry({
 *         incident: { service: 'auth-service', severity: 'critical', shortDescription: 'Auth failure', duration: '15min' },
 *         symptoms: { alerts: ['AuthError'], errors: ['Token expired'], metrics: [] },
 *         diagnosis: { rootCause: 'Config error', category: 'configuration', hypothesisPath: [], resolution: 'Fix config', resolutionType: 'config-change' },
 *         metadata: { responders: [], tags: ['auth', 'security'], environment: 'staging', confidence: 90 },
 *         improvements: { immediate: [], shortTerm: [], longTerm: [] },
 *       }));
 *     });
 *
 *     it('should search by text', () => {
 *       const results = kb.search({ text: 'latency' });
 *       expect(results.length).toBeGreaterThan(0);
 *       expect(results[0].relevanceScore).toBeGreaterThan(0);
 *     });
 *
 *     it('should filter by service', () => {
 *       const results = kb.search({ service: 'api-gateway' });
 *       expect(results.every(r => r.entry.incident.service === 'api-gateway')).toBe(true);
 *     });
 *
 *     it('should find similar entries by symptoms', () => {
 *       const similar = kb.findSimilar(['CPU High', 'Timeout', 'Latency']);
 *       expect(similar.length).toBeGreaterThan(0);
 *       expect(similar[0].similarity).toBeGreaterThan(0);
 *       expect(similar[0].commonSymptoms.length).toBeGreaterThan(0);
 *     });
 *   });
 *
 *   describe('Statistics', () => {
 *     it('should calculate correct statistics', () => {
 *       kb.add(createTestEntry({
 *         diagnosis: { rootCause: 'test', category: 'code-change', hypothesisPath: [], resolution: 'fix', resolutionType: 'code-fix' },
 *         metadata: { responders: [], tags: ['bug'], environment: 'prod', confidence: 70 },
 *         ...createBaseEntry()
 *       }));
 *
 *       const stats = kb.getStats();
 *       expect(stats.totalEntries).toBe(1);
 *       expect(stats.entriesByCategory['code-change']).toBe(1);
 *       expect(stats.averageConfidence).toBe(70);
 *     });
 *
 *     it('should generate maintenance suggestions', () => {
 *       // Add multiple entries with same category
 *       for (let i = 0; i < 5; i++) {
 *         kb.add(createTestEntry({
 *           diagnosis: { rootCause: 'DB issue', category: 'infrastructure', hypothesisPath: [], resolution: 'scale', resolutionType: 'infra-fix' },
 *           metadata: { responders: [], tags: ['db'], environment: 'prod', confidence: 55 },
 *           ...createBaseEntry()
 *         }));
 *       }
 *
 *       const stats = kb.getStats();
 *       const suggestions = kb.generateMaintenanceSuggestions(stats);
 *       expect(suggestions.length).toBeGreaterThan(0);
 *     });
 *   });
 *
 *   describe('Persistence', () => {
 *     it('should save and load entries', async () => {
 *       kb.add(createTestEntry());
 *       const testPath = './test-kb.json';
 *
 *       await kb.saveToFile(testPath);
 *
 *       const kb2 = new KnowledgeBase({ autoSave: false });
 *       await kb2.loadFromFile(testPath);
 *
 *       expect(kb2.size).toBe(1);
 *
 *       // Cleanup
 *       const { unlinkSync } = await import('node:fs');
 *       unlinkSync(testPath);
 *     });
 *   });
 *
 *   describe('Postmortem Import', () => {
 *     it('should import from postmortem report', () => {
 *       const report: PostmortemReport = {
 *         timeline: [
 *           { timestamp: new Date(), event: 'Alert: CPU > 90%', severity: 'critical' },
 *           { timestamp: new Date(), event: 'Error: Connection timeout', severity: 'warning' },
 *           { timestamp: new Date(), event: 'Resolved: Database scaled', severity: 'info' },
 *         ],
 *         rootCause: {
 *           primaryCause: 'Database connection pool exhausted',
 *           contributingFactors: ['Traffic spike', 'Insufficient pool size'],
 *           category: 'infrastructure',
 *         },
 *         impact: {
 *           affectedUsers: 1000,
 *           downtimeMinutes: 45,
 *           servicesAffected: ['api-gateway', 'payment-service'],
 *         },
 *         improvements: [
 *           { id: '1', title: 'Increase pool size', description: '', owner: 'alice', priority: 'p1', status: 'open' },
 *           { id: '2', title: 'Add monitoring', description: '', owner: 'bob', priority: 'p2', status: 'open' },
 *         ],
 *         lessonsLearned: ['Need better capacity planning', 'Add auto-scaling'],
 *       };
 *
 *       const entry = kb.importFromPostmortem(report);
 *       expect(entry.id).toBeDefined();
 *       expect(entry.diagnosis.rootCause).toBe('Database connection pool exhausted');
 *       expect(entry.symptoms.alerts).toContain('Alert: CPU > 90%');
 *       expect(entry.metadata.tags).toContain('postmortem-import');
 *     });
 *   });
 * });
 *
 * function createTestEntry(overrides?: Partial<Omit<KnowledgeBaseEntry, 'id' | 'timestamp'>>): Omit<KnowledgeBaseEntry, 'id' | 'timestamp'> {
 *   return {
 *     incident: {
 *       service: 'test-service',
 *       severity: 'major',
 *       shortDescription: 'Test incident',
 *       duration: '10min',
 *       ...overrides?.incident,
 *     },
 *     symptoms: {
 *       alerts: ['TestAlert'],
 *       errors: ['TestError'],
 *       metrics: ['TestMetric'],
 *       ...overrides?.symptoms,
 *     },
 *     diagnosis: {
 *       rootCause: 'Test root cause',
 *       category: 'code-change',
 *       hypothesisPath: [],
 *       resolution: 'Test fix',
 *       resolutionType: 'code-fix',
 *       ...overrides?.diagnosis,
 *     },
 *     metadata: {
 *       responders: ['tester'],
 *       tags: ['test'],
 *       environment: 'dev',
 *       confidence: 80,
 *       ...overrides?.metadata,
 *     },
 *     improvements: {
 *       immediate: ['Fix immediately'],
 *       shortTerm: ['Improve soon'],
 *       longTerm: ['Plan ahead'],
 *       ...overrides?.improvements,
 *     },
 *   };
 * }
 *
 * function createBaseEntry() {
 *   return {
 *     incident: { service: 'test-svc', severity: 'major', shortDescription: 'test', duration: '5min' },
 *     symptoms: { alerts: ['a'], errors: ['e'], metrics: ['m'] },
 *     improvements: { immediate: [], shortTerm: [], longTerm: [] },
 *   };
 * }
 * ```
 */
