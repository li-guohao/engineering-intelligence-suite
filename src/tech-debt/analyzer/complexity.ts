import { readFile, readdir, stat } from 'node:fs/promises';
import { join, extname } from 'node:path';
import type { DebtItem, ComplexityMetrics } from '../../shared/types.js';
import { logger } from '../../shared/logger.js';

const DEFAULT_THRESHOLDS = {
  maxCyclomaticComplexity: 15,
  maxFunctionLines: 50,
  maxParamCount: 5,
  maxNestingDepth: 4,
  maxFileLines: 500,
  maxExports: 20,
} as const;

interface Thresholds {
  readonly maxCyclomaticComplexity: number;
  readonly maxFunctionLines: number;
  readonly maxParamCount: number;
  readonly maxNestingDepth: number;
  readonly maxFileLines: number;
  readonly maxExports: number;
}

export interface FunctionMetrics {
  name: string;
  startLine: number;
  endLine: number;
  linesOfCode: number;
  cyclomaticComplexity: number;
  paramCount: number;
  nestingDepth: number;
  debtItems: DebtItem[];
}

export interface ComplexityResult {
  filePath: string;
  totalLines: number;
  functions: FunctionMetrics[];
  fileLevelDebt: DebtItem[];
}

export interface ComplexityAnalyzerOptions {
  thresholds?: Partial<Thresholds>;
}

function buildDebtItem(
  filePath: string,
  line: number,
  description: string,
  severity: DebtItem['severity'],
  metrics: ComplexityMetrics,
  generateId: () => string,
): DebtItem {
  return {
    id: generateId(),
    type: 'maintainability',
    file: filePath,
    line,
    description,
    severity,
    metrics,
  };
}

function extractFunctionNameFromLine(line: string): string | null {
  const patterns = [
    /^(?:export\s+)?(?:default\s+)?(?:async\s+)?function\s+(\w+)/,
    /^(?:export\s+)?(?:const|let|var)\s+(\w+)\s*=\s*(?:async\s+)?\(/,
    /^(?:export\s+)?(\w+)\s*\([^)]*\)\s*(?::\s*\w+(?:<[^>]+>)?)?\s*\{/,
    /^(?:public|private|protected|static|\s)*(?:async\s+)?(\w+)\s*\(/,
  ];
  for (const pattern of patterns) {
    const match = line.match(pattern);
    if (match) return match[1] ?? null;
  }
  return null;
}

function countParamsFromSignature(signature: string): number {
  const parenMatch = signature.match(/\(([^)]*)\)/);
  if (!parenMatch) return 0;
  const paramsStr = (parenMatch[1] ?? '').trim();
  if (!paramsStr || paramsStr === '_') return 0;
  const cleaned = paramsStr.replace(/\/\*[\s\S]*?\*\//g, '').trim();
  if (!cleaned) return 0;
  let depth = 0;
  let count = 0;
  let inGeneric = false;
  for (const char of cleaned) {
    if (char === '<' && !inGeneric) { depth += 1; continue; }
    if (char === '>') { depth = Math.max(0, depth - 1); continue; }
    if (depth > 0) continue;
    if (char === '(' || char === '[' || char === '{') { inGeneric = true; continue; }
    if (char === ')' || char === ']' || char === '}') { inGeneric = false; continue; }
    if (char === ',' && !inGeneric) { count += 1; }
  }
  return count + 1;
}

function calculateCyclomaticComplexity(lines: string[], startIdx: number, endIdx: number): number {
  let complexity = 1;
  const bodySlice = lines.slice(startIdx, endIdx + 1);
  const combined = bodySlice.join('\n');
  const branchPatterns = [
    /\bif\b/g,
    /\belse\s+if\b/g,
    /\bfor\b/g,
    /\bwhile\b/g,
    /\bcase\b/g,
    /\bcatch\b/g,
    /\?\s*[^?:]/g,
    /&&/g,
    /\|\|/g,
  ];
  for (const pattern of branchPatterns) {
    const matches = combined.match(pattern);
    if (matches) complexity += matches.length;
  }
  return complexity;
}

function calculateMaxNestingDepth(lines: string[], startIdx: number, endIdx: number): number {
  let maxDepth = 0;
  let currentDepth = 0;
  const nestingKeywords = ['if', 'for', 'while', 'switch', 'try', 'catch'];
  for (let i = startIdx; i <= endIdx; i += 1) {
    const trimmed = (lines[i] ?? '').trim();
    if (trimmed.startsWith('//') || trimmed.startsWith('/*') || trimmed.startsWith('*')) continue;
    const opensBlock = nestingKeywords.some((kw) => new RegExp(`\\b${kw}\\b.*\\{`).test(trimmed));
    const closesBlock = trimmed.endsWith('}') || trimmed.includes('}');
    if (opensBlock) currentDepth += 1;
    if (currentDepth > maxDepth) maxDepth = currentDepth;
    if (closesBlock) currentDepth = Math.max(0, currentDepth - 1);
  }
  return maxDepth;
}

function findMatchingBrace(lines: string[], startLineIndex: number): number {
  let braceCount = 0;
  let foundFirstBrace = false;
  const inStringChar = ['"', "'", '`'];
  for (let i = startLineIndex; i < lines.length; i += 1) {
    let inString: string | null = null;
    let escaped = false;
    for (const char of lines[i] ?? '') {
      if (escaped) { escaped = false; continue; }
      if (char === '\\' && inString) { escaped = true; continue; }
      if (!inString && inStringChar.includes(char)) { inString = char; continue; }
      if (inString === char) { inString = null; continue; }
      if (inString) continue;
      if (char === '{') {
        braceCount += 1;
        foundFirstBrace = true;
      } else if (char === '}') {
        braceCount -= 1;
        if (foundFirstBrace && braceCount === 0) return i;
      }
    }
  }
  return lines.length - 1;
}

function detectFunctions(lines: string[]): Array<{ name: string; startLineIdx: number; endLineIdx: number; paramCount: number }> {
  const functions: Array<{ name: string; startLineIdx: number; endLineIdx: number; paramCount: number }> = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i]!;
    const funcName = extractFunctionNameFromLine(line);
    if (funcName) {
      const paramCount = countParamsFromSignature(line);
      const endLineIdx = findMatchingBrace(lines, i);
      functions.push({ name: funcName, startLineIdx: i, endLineIdx, paramCount });
      i = endLineIdx + 1;
      continue;
    }
    i += 1;
  }
  return functions;
}

function countExports(lines: string[]): number {
  let count = 0;
  for (const line of lines) {
    const trimmed = line.trim();
    if (/^export\s+(default\s+)?(function|class|const|let|var|interface|type|enum|abstract)/.test(trimmed)) {
      count += 1;
    } else if (/^export\s*\{/.test(trimmed)) {
      const match = trimmed.match(/\{([^}]*)\}/);
      if (match) count += (match[1] ?? '').split(',').filter((s) => s.trim().length > 0).length;
    }
  }
  return count;
}

function assessSeverityByRatio(value: number, threshold: number): DebtItem['severity'] {
  const ratio = value / threshold;
  if (ratio >= 2.0) return 'critical';
  if (ratio >= 1.5) return 'high';
  if (ratio >= 1.2) return 'medium';
  return 'low';
}

function analyzeFunction(
  funcInfo: { name: string; startLineIdx: number; endLineIdx: number; paramCount: number },
  lines: string[],
  filePath: string,
  thresholds: Thresholds,
  generateId: () => string,
): FunctionMetrics {
  const { name, startLineIdx, endLineIdx, paramCount } = funcInfo;
  const startLine = startLineIdx + 1;
  const endLine = endLineIdx + 1;
  const linesOfCode = endLine - startLine + 1;
  const cyclomaticComplexity = calculateCyclomaticComplexity(lines, startLineIdx, endLineIdx);
  const nestingDepth = calculateMaxNestingDepth(lines, startLineIdx, endLineIdx);
  const metrics: ComplexityMetrics = { cyclomatic: cyclomaticComplexity, linesOfCode, paramsCount: paramCount, nestingDepth };
  const debtItems: DebtItem[] = [];
  if (cyclomaticComplexity > thresholds.maxCyclomaticComplexity) {
    debtItems.push(buildDebtItem(
      filePath, startLine,
      `函数 "${name}" 圈复杂度过高 (${cyclomaticComplexity} > ${thresholds.maxCyclomaticComplexity})，建议拆分或简化分支逻辑`,
      assessSeverityByRatio(cyclomaticComplexity, thresholds.maxCyclomaticComplexity),
      metrics,
      generateId,
    ));
  }
  if (linesOfCode > thresholds.maxFunctionLines) {
    debtItems.push(buildDebtItem(
      filePath, startLine,
      `函数 "${name}" 行数过多 (${linesOfCode} > ${thresholds.maxFunctionLines})，建议拆分为更小的职责单元`,
      assessSeverityByRatio(linesOfCode, thresholds.maxFunctionLines),
      metrics,
      generateId,
    ));
  }
  if (paramCount > thresholds.maxParamCount) {
    debtItems.push(buildDebtItem(
      filePath, startLine,
      `函数 "${name}" 参数数量过多 (${paramCount} > ${thresholds.maxParamCount})，考虑使用对象参数合并`,
      assessSeverityByRatio(paramCount, thresholds.maxParamCount),
      metrics,
      generateId,
    ));
  }
  if (nestingDepth > thresholds.maxNestingDepth) {
    debtItems.push(buildDebtItem(
      filePath, startLine,
      `函数 "${name}" 嵌套层级过深 (${nestingDepth > thresholds.maxNestingDepth})，建议使用早返回减少嵌套`,
      assessSeverityByRatio(nestingDepth, thresholds.maxNestingDepth),
      metrics,
      generateId,
    ));
  }
  return { name, startLine, endLine, linesOfCode, cyclomaticComplexity, paramCount, nestingDepth, debtItems };
}

async function analyzeSingleFile(filePath: string, thresholds: Thresholds, generateId: () => string): Promise<ComplexityResult> {
  const emptyResult: ComplexityResult = { filePath, totalLines: 0, functions: [], fileLevelDebt: [] };
  try {
    const fileStat = await stat(filePath);
    if (!fileStat.isFile()) return emptyResult;
  } catch {
    return emptyResult;
  }
  const ext = extname(filePath).toLowerCase();
  if (!['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cts'].includes(ext)) return emptyResult;
  let content: string;
  try {
    content = await readFile(filePath, 'utf-8');
  } catch {
    logger.warn(`[ComplexityAnalyzer] 无法读取文件: ${filePath}`);
    return emptyResult;
  }
  const lines = content.split(/\r?\n/);
  if (lines.length === 0) return emptyResult;
  const totalLines = lines.length;
  const rawFunctions = detectFunctions(lines);
  const functions = rawFunctions.map((f) => analyzeFunction(f, lines, filePath, thresholds, generateId));
  const fileLevelDebt: DebtItem[] = [];
  if (totalLines > thresholds.maxFileLines) {
    fileLevelDebt.push(buildDebtItem(
      filePath, 1,
      `文件行数过多 (${totalLines} > ${thresholds.maxFileLines})，建议拆分为多个模块`,
      assessSeverityByRatio(totalLines, thresholds.maxFileLines),
      { cyclomatic: 0, linesOfCode: totalLines, paramsCount: 0, nestingDepth: 0 },
      generateId,
    ));
  }
  const exportCount = countExports(lines);
  if (exportCount > thresholds.maxExports) {
    fileLevelDebt.push(buildDebtItem(
      filePath, 1,
      `文件导出数量过多 (${exportCount} > ${thresholds.maxExports})，可能违反单一职责原则`,
      assessSeverityByRatio(exportCount, thresholds.maxExports),
      { cyclomatic: 0, linesOfCode: totalLines, paramsCount: 0, nestingDepth: 0 },
      generateId,
    ));
  }
  return { filePath, totalLines, functions, fileLevelDebt };
}

/**
 * 创建代码复杂度分析器实例
 *
 * 用于分析 TypeScript/JavaScript 源文件的圈复杂度、函数行数、参数数量、嵌套深度等指标，
 * 识别超出阈值的高复杂度函数和文件级债务项。是 Tech Debt 分析管线的基础组件之一。
 *
 * @param options - 可选配置项
 * @param options.thresholds - 自定义分析阈值，可覆盖默认值（maxCyclomaticComplexity: 15, maxFunctionLines: 50 等）
 * @returns 复杂度分析器实例，提供 analyzeFile 和 analyzeDirectory 方法
 * @example
 * ```ts
 * const analyzer = createComplexityAnalyzer({ thresholds: { maxCyclomaticComplexity: 10 } });
 *
 * // 分析单个文件
 * const result = await analyzer.analyzeFile('src/utils/helper.ts');
 * console.log(result.functions); // 函数级复杂度详情
 * console.log(result.fileLevelDebt); // 文件级债务项
 *
 * // 分析整个目录
 * const results = await analyzer.analyzeDirectory('./src');
 * ```
 */
export function createComplexityAnalyzer(options?: ComplexityAnalyzerOptions): ComplexityAnalyzer {
  const thresholds: Thresholds = { ...DEFAULT_THRESHOLDS, ...(options?.thresholds ?? {}) };
  let debtIdCounter = 0;

  function generateDebtId(): string {
    debtIdCounter += 1;
    return `complexity-${Date.now()}-${debtIdCounter}`;
  }

  return {
    async analyzeFile(filePath: string): Promise<ComplexityResult> {
      if (!filePath || typeof filePath !== 'string') {
        return { filePath: filePath ?? '', totalLines: 0, functions: [], fileLevelDebt: [] };
      }
      return analyzeSingleFile(filePath, thresholds, generateDebtId);
    },
    async analyzeDirectory(dirPath: string): Promise<ComplexityResult[]> {
      if (!dirPath || typeof dirPath !== 'string') return [];
      const results: ComplexityResult[] = [];
      async function walk(currentDir: string): Promise<void> {
        let entries: string[];
        try {
          entries = await readdir(currentDir);
        } catch {
          logger.warn(`[ComplexityAnalyzer] 无法读取目录: ${currentDir}`);
          return;
        }
        const tasks = entries.map(async (entry) => {
          const fullPath = join(currentDir, entry);
          try {
            const entryStat = await stat(fullPath);
            if (entryStat.isDirectory()) {
              const ignored = ['node_modules', '.git', 'dist', 'build', '__tests__', '.next', '.nuxt', 'coverage'];
              if (ignored.includes(entry)) return;
              await walk(fullPath);
            } else if (entryStat.isFile()) {
              const result = await analyzeSingleFile(fullPath, thresholds, generateDebtId);
              if (result.functions.length > 0 || result.fileLevelDebt.length > 0) {
                results.push(result);
              }
            }
          } catch {
            // 跳过无权限访问的文件/目录
          }
        });
        await Promise.all(tasks);
      }
      await walk(dirPath);
      return results;
    },
  };
}

export interface ComplexityAnalyzer {
  analyzeFile(filePath: string): Promise<ComplexityResult>;
  analyzeDirectory(dirPath: string): Promise<ComplexityResult[]>;
}
