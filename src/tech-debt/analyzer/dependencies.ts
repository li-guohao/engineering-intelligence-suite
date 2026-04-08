import * as fs from 'node:fs';
import * as path from 'node:path';
import { DependencyInfo, DebtItem } from '../../shared/types.js';

// ==================== 类型定义 ====================

export interface ImportInfo {
  source: string;
  line: number;
  isTypeOnly: boolean;
  isDynamic: boolean;
  names: string[];
}

export interface ExportInfo {
  name: string;
  line: number;
  isDefault: boolean;
  isReExport: boolean;
  source?: string;
}

export interface DeadImportInfo {
  importInfo: ImportInfo;
  unusedNames: string[];
  reason: 'unused' | 'type-only' | 'side-effect';
}

export interface CircularDependency {
  chain: string[];
  cycleLength: number;
}

export interface DepNode {
  filePath: string;
  fanIn: number;
  fanOut: number;
  instability: number;
  imports: ImportInfo[];
  exports: ExportInfo[];
}

export interface DepEdge {
  from: string;
  to: string;
  type: DependencyInfo['type'];
}

export interface HighCouplingModule {
  filePath: string;
  totalConnections: number;
  threshold: number;
  fanIn: number;
  fanOut: number;
}

export interface DependencyResult {
  filePath: string;
  imports: ImportInfo[];
  exports: ExportInfo[];
  deadImports: DeadImportInfo[];
  circularDeps: CircularDependency[];
}

export interface DependencyGraph {
  nodes: DepNode[];
  edges: DepEdge[];
  circularDependencies: CircularDependency[];
  highCouplingModules: HighCouplingModule[];
}

export interface DependencyAnalyzerOptions {
  maxDepth?: number;
  couplingThreshold?: number;
  ignorePatterns?: string[];
  extensions?: string[];
}

export interface DependencyAnalyzer {
  analyzeFile(filePath: string): Promise<DependencyResult>;
  analyzeProject(rootDir: string): Promise<DependencyGraph>;
  convertToDebtItems(graph: DependencyGraph): DebtItem[];
}

// ==================== 常量定义 ====================

const DEFAULT_COUPLING_THRESHOLD = 10;
const DEFAULT_EXTENSIONS = ['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs'];
const DEFAULT_IGNORE_PATTERNS = ['node_modules', 'dist', '.git', '__tests__', '*.d.ts'];

// DFS 三色标记状态
const COLOR_WHITE = 0; // 未访问
const COLOR_GRAY = 1; // 正在访问（在当前递归栈中）
const COLOR_BLACK = 2; // 已完成访问

// 已知的副作用导入（通常用于 polyfill 或全局配置）- 用于 Dead Import 检测
const KNOWN_SIDE_EFFECT_IMPORTS = new Set([
  'polyfill',
  'core-js',
  'regenerator-runtime',
  '@babel/polyfill',
]) as ReadonlySet<string>;

// ==================== 导入解析引擎 ====================

class ImportParser {
  private readonly lines: string[];

  constructor(content: string) {
    this.lines = content.split('\n');
  }

  parseAll(): ImportInfo[] {
    const imports: ImportInfo[] = [];

    for (let i = 0; i < this.lines.length; i++) {
      const line = this.lines[i];
      if (!line) continue; // 安全检查：跳过空行
      const lineNumber = i + 1;

      const esModuleImport = this.parseESModuleImport(line, lineNumber);
      if (esModuleImport) {
        imports.push(esModuleImport);
        continue;
      }

      const commonJSRequire = this.parseCommonJSRequire(line, lineNumber);
      if (commonJSRequire) {
        imports.push(commonJSRequire);
        continue;
      }

      const dynamicImport = this.parseDynamicImport(line, lineNumber);
      if (dynamicImport) {
        imports.push(dynamicImport);
      }
    }

    return imports;
  }

  private parseESModuleImport(line: string, lineNumber: number): ImportInfo | null {
    let match: RegExpMatchArray | null = null;
    let isTypeOnly = false;
    let source: string | undefined;

    // 匹配 TypeScript 类型导入: import type { ... } from '...'
    const typeImportRegex = /^import\s+type\s+(\{[^}]+\}|\w+)\s+from\s+['"]([^'"]+)['"]/;
    const typeMatch = line.match(typeImportRegex);
    if (typeMatch) {
      match = typeMatch;
      isTypeOnly = true;
      source = typeMatch[2];
    }

    // 匹配标准 ES Module 导入: import { ... } from '...' 或 import X from '...'
    if (!match) {
      const standardImportRegex = /^import\s+(?:\{[^}]+\}|\w+(?:\s*,\s*\{[^}]+\})?)\s+from\s+['"]([^'"]+)['"]/;
      const standardMatch = line.match(standardImportRegex);
      if (standardMatch) {
        match = standardMatch;
        source = standardMatch[1];
      }
    }

    // 匹配默认导入: import X from '...'
    if (!match && !isTypeOnly) {
      const defaultImportRegex = /^import\s+\w+\s+from\s+['"]([^'"]+)['"]/;
      const defaultMatch = line.match(defaultImportRegex);
      if (defaultMatch) {
        match = defaultMatch;
        source = defaultMatch[1];
      }
    }

    // 匹配副作用导入: import '...'
    if (!source) {
      const sideEffectRegex = /^import\s+['"]([^'"]+)['"]\s*;?$/;
      const sideEffectMatch = line.match(sideEffectRegex);
      if (sideEffectMatch) {
        match = sideEffectMatch;
        source = sideEffectMatch[1];
      }
    }

    if (!source) return null;

    const names = this.extractImportNames(line);

    return {
      source,
      line: lineNumber,
      isTypeOnly,
      isDynamic: false,
      names,
    };
  }

  private parseCommonJSRequire(line: string, lineNumber: number): ImportInfo | null {
    // 匹配 require('...') 或 require("...")
    const requireRegex = /(?:const|let|var)\s+(?:\{[^}]+\}|[\w\s,]+)?=\s*require\s*\(\s*['"]([^'"]+)['"]\s*\)/;
    const match = line.match(requireRegex);

    if (!match || !match[1]) return null;

    const source = match[1];
    const names = this.extractRequireNames(line);

    return {
      source,
      line: lineNumber,
      isTypeOnly: false,
      isDynamic: false,
      names,
    };
  }

  private parseDynamicImport(line: string, lineNumber: number): ImportInfo | null {
    // 匹配动态导入: import('...') 或 import("...")
    const dynamicImportRegex = /import\s*\(\s*['"]([^'"]+)['"]\s*\)/;
    const match = line.match(dynamicImportRegex);

    if (!match || !match[1]) return null;

    return {
      source: match[1],
      line: lineNumber,
      isTypeOnly: false,
      isDynamic: true,
      names: [], // 动态导入通常不解构具体名称
    };
  }

  private extractImportNames(line: string): string[] {
    const names: string[] = [];

    // 提取大括号内的名称: { name1, name2 as alias }
    const braceMatch = line.match(/\{\s*([^}]+)\s*\}/);
    if (braceMatch?.[1]) {
      const innerNames = braceMatch[1]
        .split(',')
        .map((name) => name.trim())
        .map((name) => {
          // 处理别名: original as alias
          const asMatch = name.match(/(\w+)\s+as\s+(\w+)/);
          return asMatch ? asMatch[1] : name;
        })
        .filter((name): name is string => Boolean(name));
      names.push(...innerNames);
    }

    // 提取默认导入名称
    const defaultMatch = line.match(/^import\s+(\w+)\s+(?:from|\{)/);
    if (defaultMatch?.[1] && defaultMatch[1] !== 'type') {
      names.push(defaultMatch[1]);
    }

    return names;
  }

  private extractRequireNames(line: string): string[] {
    const names: string[] = [];

    // 提取解构赋值的名称: const { a, b } = require(...)
    const destructuringMatch = line.match(/(?:const|let|var)\s+\{\s*([^}]+)\s*\}\s*=/);
    if (destructuringMatch?.[1]) {
      const innerNames = destructuringMatch[1]
        .split(',')
        .map((name) => name.trim().split(':')[0]?.trim()) // 处理重命名: { original: alias }
        .filter((name): name is string => Boolean(name));
      names.push(...innerNames);
    }

    // 提取变量名: const x = require(...)
    const variableMatch = line.match(/(?:const|let|var)\s+(\w+)\s*=\s*require/);
    if (variableMatch?.[1]) {
      names.push(variableMatch[1]);
    }

    return names;
  }
}

// ==================== 导出解析引擎 ====================

class ExportParser {
  private readonly lines: string[];

  constructor(content: string) {
    this.lines = content.split('\n');
  }

  parseAll(): ExportInfo[] {
    const exports: ExportInfo[] = [];

    for (let i = 0; i < this.lines.length; i++) {
      const line = this.lines[i];
      if (!line) continue; // 安全检查：跳过空行
      const lineNumber = i + 1;

      const exportInfo = this.parseExportLine(line, lineNumber);
      if (exportInfo) {
        exports.push(exportInfo);
      }
    }

    return exports;
  }

  private parseExportLine(line: string, lineNumber: number): ExportInfo | null {
    // 匹配默认导出: export default ...
    const defaultExportRegex = /^export\s+default\s+/;
    if (defaultExportRegex.test(line)) {
      return {
        name: 'default',
        line: lineNumber,
        isDefault: true,
        isReExport: false,
      };
    }

    // 匹配命名导出: export function/const/let/class/name
    const namedExportRegex = /^export\s+(?:function|const|let|class|var|enum|interface|type)\s+(\w+)/;
    const namedMatch = line.match(namedExportRegex);
    if (namedMatch?.[1]) {
      return {
        name: namedMatch[1],
        line: lineNumber,
        isDefault: false,
        isReExport: false,
      };
    }

    // 匹配解构导出: export { name1, name2 }
    const destructuredExportRegex = /^export\s+\{\s*([^}]+)\s*\}/;
    const destructuredMatch = line.match(destructuredExportRegex);
    if (destructuredMatch?.[1]) {
      const rawNames = destructuredMatch[1]
        .split(',')
        .map((n) => n.trim())
        .map((n) => {
          const asMatch = n.match(/(\w+)\s+as\s+(\w+)/);
          return asMatch ? asMatch[2] : n;
        });

      const names = rawNames.filter((name): name is string => typeof name === 'string' && name.length > 0);

      if (names.length > 0) {
        return {
          name: names[0] as string, // 已通过 length 检查确保存在
          line: lineNumber,
          isDefault: false,
          isReExport: false,
        };
      }
    }

    // 匹配重导出: export { ... } from '...'
    const reExportRegex = /^export\s+\{[^}]+\}\s+from\s+['"]([^'"]+)['"]/;
    const reExportMatch = line.match(reExportRegex);
    if (reExportMatch) {
      return {
        name: 're-export',
        line: lineNumber,
        isDefault: false,
        isReExport: true,
        source: reExportMatch[1],
      };
    }

    // 匹配重导出全部: export * from '...'
    const reExportAllRegex = /^export\s+\*\s+from\s+['"]([^'"]+)['"]/;
    const reExportAllMatch = line.match(reExportAllRegex);
    if (reExportAllMatch) {
      return {
        name: '*',
        line: lineNumber,
        isDefault: false,
        isReExport: true,
        source: reExportAllMatch[1],
      };
    }

    return null;
  }
}

// ==================== 循环依赖检测算法（DFS 三色标记法）====================

class CircularDependencyDetector {
  private adjacencyList: Map<string, Set<string>> = new Map();
  private visitedColors: Map<string, number> = new Map();
  private pathStack: string[] = [];
  private cyclesFound: CircularDependency[] = [];

  buildGraph(edges: DepEdge[]): void {
    this.adjacencyList.clear();

    for (const edge of edges) {
      if (!this.adjacencyList.has(edge.from)) {
        this.adjacencyList.set(edge.from, new Set());
      }
      this.adjacencyList.get(edge.from)!.add(edge.to);

      // 确保所有节点都在邻接表中（即使没有出边）
      if (!this.adjacencyList.has(edge.to)) {
        this.adjacencyList.set(edge.to, new Set());
      }
    }
  }

  detect(): CircularDependency[] {
    this.cyclesFound = [];
    this.visitedColors.clear();
    this.pathStack = [];

    // 初始化所有节点为白色（未访问）
    for (const node of this.adjacencyList.keys()) {
      this.visitedColors.set(node, COLOR_WHITE);
    }

    // 对每个未访问的节点启动 DFS
    for (const [node, color] of this.visitedColors.entries()) {
      if (color === COLOR_WHITE) {
        this.dfs(node);
      }
    }

    // 去重循环依赖（同一环可能被多次发现）
    return this.deduplicateCycles();
  }

  private dfs(currentNode: string): void {
    // 标记为灰色（正在访问）
    this.visitedColors.set(currentNode, COLOR_GRAY);
    this.pathStack.push(currentNode);

    const neighbors = this.adjacencyList.get(currentNode) ?? new Set();

    for (const neighbor of neighbors) {
      const neighborColor = this.visitedColors.get(neighbor) ?? COLOR_WHITE;

      if (neighborColor === COLOR_GRAY) {
        // 发现回边 → 存在循环依赖
        this.recordCycle(neighbor);
      } else if (neighborColor === COLOR_WHITE) {
        // 继续深度优先搜索
        this.dfs(neighbor);
      }
      // 如果是黑色节点，说明已经完全访问过，无需处理
    }

    // 标记为黑色（访问完成）
    this.visitedColors.set(currentNode, COLOR_BLACK);
    this.pathStack.pop();
  }

  private recordCycle(cycleStart: string): void {
    // 从当前路径栈中提取循环链
    const startIndex = this.pathStack.indexOf(cycleStart);
    if (startIndex === -1) return;

    const cycleChain = [...this.pathStack.slice(startIndex), cycleStart];

    this.cyclesFound.push({
      chain: cycleChain,
      cycleLength: cycleChain.length - 1, // 环长度不含重复的起点
    });
  }

  private deduplicateCycles(): CircularDependency[] {
    const uniqueCycles: CircularDependency[] = [];
    const seenSignatures = new Set<string>();

    for (const cycle of this.cyclesFound) {
      // 生成循环的唯一签名：排序后的节点列表
      const signature = this.generateCycleSignature(cycle.chain);

      if (!seenSignatures.has(signature)) {
        seenSignatures.add(signature);
        uniqueCycles.push(cycle);
      }
    }

    // 按环长度升序排列（短环通常更值得关注）
    return uniqueCycles.sort((a, b) => a.cycleLength - b.cycleLength);
  }

  private generateCycleSignature(chain: string[]): string {
    // 移除重复的最后一个元素（它是起点的重复）
    const uniqueNodes = chain.slice(0, -1);
    // 排序以确保相同环的不同起始点产生相同的签名
    return uniqueNodes.slice().sort().join(' -> ');
  }
}

// ==================== 耦合度计算器 ====================

class CouplingCalculator {
  private readonly threshold: number;

  constructor(threshold: number = DEFAULT_COUPLING_THRESHOLD) {
    this.threshold = threshold;
  }

  calculate(nodes: DepNode[], edges: DepEdge[]): HighCouplingModule[] {
    // 计算 Fan-In：每个文件被多少其他文件导入
    const fanInMap = new Map<string, number>();
    for (const edge of edges) {
      const currentCount = fanInMap.get(edge.to) ?? 0;
      fanInMap.set(edge.to, currentCount + 1);
    }

    // 计算每个节点的耦合指标并识别高耦合模块
    const highCouplingModules: HighCouplingModule[] = [];

    for (const node of nodes) {
      const fanIn = fanInMap.get(node.filePath) ?? 0;
      const fanOut = node.imports.length;
      const totalConnections = fanIn + fanOut;

      // 更新节点的耦合信息
      node.fanIn = fanIn;
      node.fanOut = fanOut;
      node.instability = this.calculateInstability(fanIn, fanOut);

      // 检查是否超过阈值
      if (totalConnections > this.threshold) {
        highCouplingModules.push({
          filePath: node.filePath,
          totalConnections,
          threshold: this.threshold,
          fanIn,
          fanOut,
        });
      }
    }

    // 按总连接数降序排列
    return highCouplingModules.sort((a, b) => b.totalConnections - a.totalConnections);
  }

  private calculateInstability(fanIn: number, fanOut: number): number {
    // 不稳定性指标 I = Fan-Out / (Fan-In + Fan-Out)
    // I ∈ [0, 1]，值越接近 1 表示越不稳定（对外依赖多，被依赖少）
    const denominator = fanIn + fanOut;
    if (denominator === 0) return 0;
    return fanOut / denominator;
  }
}

// ==================== Dead Import 检测器 ====================

class DeadImportDetector {
  detect(imports: ImportInfo[], fileContent: string): DeadImportInfo[] {
    const deadImports: DeadImportInfo[] = [];

    for (const imp of imports) {
      if (imp.names.length === 0) continue; // 副作用导入或无名称导入

      const unusedNames = this.findUnusedNames(imp, fileContent);

      if (unusedNames.length > 0) {
        const reason = this.determineDeadReason(imp, unusedNames);

        deadImports.push({
          importInfo: imp,
          unusedNames,
          reason,
        });
      }
    }

    return deadImports;
  }

  private findUnusedNames(imp: ImportInfo, content: string): string[] {
    const unusedNames: string[] = [];

    for (const name of imp.names) {
      // 排除类型-only 导入（它们在编译后会被移除）
      if (imp.isTypeOnly) continue;

      // 构建正则表达式来匹配该名称的使用
      // 需要匹配标识符边界，避免误匹配（如 'utils' 匹配到 'utilsHelper'）
      const escapedName = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const usageRegex = new RegExp(`\\b${escapedName}\\b`, 'g');

      // 从导入行的下一行开始搜索（排除导入声明本身）
      const linesAfterImport = content.split('\n').slice(imp.line).join('\n');
      const matches = linesAfterImport.match(usageRegex);

      // 如果没有找到使用，则认为是未使用的导入
      if (!matches || matches.length === 0) {
        unusedNames.push(name);
      }
    }

    return unusedNames;
  }

  private determineDeadReason(imp: ImportInfo, _unusedNames: string[]): DeadImportInfo['reason'] {
    // 判断死导入的原因
    if (imp.isTypeOnly) return 'type-only';

    // 检查是否是已知的副作用导入
    if (KNOWN_SIDE_EFFECT_IMPORTS.has(imp.source)) return 'side-effect';

    return 'unused';
  }
}

// ==================== 文件扫描器 ====================

class FileScanner {
  private readonly options: Required<DependencyAnalyzerOptions>;

  constructor(options: DependencyAnalyzerOptions = {}) {
    this.options = {
      maxDepth: options.maxDepth ?? Infinity,
      couplingThreshold: options.couplingThreshold ?? DEFAULT_COUPLING_THRESHOLD,
      ignorePatterns: options.ignorePatterns ?? DEFAULT_IGNORE_PATTERNS,
      extensions: options.extensions ?? DEFAULT_EXTENSIONS,
    };
  }

  async scanDirectory(rootDir: string): Promise<string[]> {
    const files: string[] = [];
    await this.scanRecursive(rootDir, files, 0);
    return files;
  }

  private async scanRecursive(
    currentDir: string,
    accumulator: string[],
    currentDepth: number,
  ): Promise<void> {
    // 深度限制检查
    if (currentDepth >= this.options.maxDepth) return;

    try {
      const entries = await fs.promises.readdir(currentDir, { withFileTypes: true });

      for (const entry of entries) {
        const fullPath = path.join(currentDir, entry.name);

        // 跳过忽略的模式
        if (this.shouldIgnore(entry.name, fullPath)) continue;

        if (entry.isDirectory()) {
          await this.scanRecursive(fullPath, accumulator, currentDepth + 1);
        } else if (entry.isFile() && this.hasSupportedExtension(entry.name)) {
          accumulator.push(fullPath);
        }
      }
    } catch (error) {
      console.error(`扫描目录失败: ${currentDir}`, error);
    }
  }

  private shouldIgnore(name: string, fullPath: string): boolean {
    for (const pattern of this.options.ignorePatterns) {
      // 支持通配符模式
      if (pattern.includes('*')) {
        const regex = new RegExp(
          pattern.replace(/\*/g, '.*').replace(/\?/g, '.'),
        );
        if (regex.test(name) || regex.test(fullPath)) return true;
      } else {
        // 精确匹配目录或文件名
        if (name === pattern || fullPath.includes(pattern)) return true;
      }
    }
    return false;
  }

  private hasSupportedExtension(fileName: string): boolean {
    const ext = path.extname(fileName).toLowerCase();
    return this.options.extensions.includes(ext);
  }
}

// ==================== 主分析器类 ====================

export class DefaultDependencyAnalyzer implements DependencyAnalyzer {
  private readonly options: Required<DependencyAnalyzerOptions>;
  private readonly fileScanner: FileScanner;
  private readonly couplingCalculator: CouplingCalculator;

  constructor(options: DependencyAnalyzerOptions = {}) {
    this.options = {
      maxDepth: options.maxDepth ?? Infinity,
      couplingThreshold: options.couplingThreshold ?? DEFAULT_COUPLING_THRESHOLD,
      ignorePatterns: options.ignorePatterns ?? DEFAULT_IGNORE_PATTERNS,
      extensions: options.extensions ?? DEFAULT_EXTENSIONS,
    };

    this.fileScanner = new FileScanner(this.options);
    this.couplingCalculator = new CouplingCalculator(this.options.couplingThreshold);
  }

  async analyzeFile(filePath: string): Promise<DependencyResult> {
    // 参数合法性校验
    if (!filePath || typeof filePath !== 'string') {
      throw new Error('filePath 必须是非空字符串');
    }

    const absolutePath = path.resolve(filePath);

    try {
      const content = await fs.promises.readFile(absolutePath, 'utf-8');

      // 解析导入和导出
      const importParser = new ImportParser(content);
      const exportParser = new ExportParser(content);

      const imports = importParser.parseAll();
      const exports = exportParser.parseAll();

      // 检测死导入
      const deadImportDetector = new DeadImportDetector();
      const deadImports = deadImportDetector.detect(imports, content);

      // 单文件无法检测循环依赖（需要项目级分析）
      const circularDeps: CircularDependency[] = [];

      return {
        filePath: absolutePath,
        imports,
        exports,
        deadImports,
        circularDeps,
      };
    } catch (error) {
      throw new Error(`分析文件失败: ${absolutePath}. 原因: ${(error as Error).message}`);
    }
  }

  async analyzeProject(rootDir: string): Promise<DependencyGraph> {
    // 参数合法性校验
    if (!rootDir || typeof rootDir !== 'string') {
      throw new Error('rootDir 必须是非空字符串');
    }

    const absoluteRootDir = path.resolve(rootDir);

    try {
      // 1. 扫描所有支持的源文件
      const files = await this.fileScanner.scanDirectory(absoluteRootDir);

      // 2. 分析每个文件的导入/导出
      const nodes: DepNode[] = [];
      const allEdges: DepEdge[] = [];

      for (const filePath of files) {
        const result = await this.analyzeFile(filePath);

        const node: DepNode = {
          filePath: result.filePath,
          fanIn: 0, // 稍后由 CouplingCalculator 计算
          fanOut: result.imports.length,
          instability: 0, // 稍后由 CouplingCalculator 计算
          imports: result.imports,
          exports: result.exports,
        };
        nodes.push(node);

        // 构建边（依赖关系）
        for (const imp of result.imports) {
          const edgeType = this.determineEdgeType(imp);
          allEdges.push({
            from: result.filePath,
            to: this.resolveModulePath(result.filePath, imp.source),
            type: edgeType,
          });
        }
      }

      // 3. 检测循环依赖
      const cycleDetector = new CircularDependencyDetector();
      cycleDetector.buildGraph(allEdges);
      const circularDependencies = cycleDetector.detect();

      // 4. 计算耦合度并识别高耦合模块
      const highCouplingModules = this.couplingCalculator.calculate(nodes, allEdges);

      return {
        nodes,
        edges: allEdges,
        circularDependencies,
        highCouplingModules,
      };
    } catch (error) {
      throw new Error(`分析项目失败: ${absoluteRootDir}. 原因: ${(error as Error).message}`);
    }
  }

  private determineEdgeType(imp: ImportInfo): DependencyInfo['type'] {
    if (imp.isDynamic) return 'dynamic';
    if (imp.isTypeOnly) return 'type-only';
    return 'import';
  }

  private resolveModulePath(fromFile: string, modulePath: string): string {
    // 解析相对路径导入
    if (modulePath.startsWith('.') || modulePath.startsWith('..')) {
      const resolvedPath = path.resolve(path.dirname(fromFile), modulePath);

      // 尝试添加常见扩展名
      for (const ext of this.options.extensions) {
        const withExt = resolvedPath + ext;
        if (fs.existsSync(withExt)) return withExt;

        // 尝试 index 文件
        const indexPath = path.join(resolvedPath, `index${ext}`);
        if (fs.existsSync(indexPath)) return indexPath;
      }

      return resolvedPath; // 返回解析后的路径，即使文件不存在
    }

    // 对于包导入（node_modules），保持原始路径
    return modulePath;
  }

  convertToDebtItems(graph: DependencyGraph): DebtItem[] {
    const debtItems: DebtItem[] = [];

    // 将循环依赖转换为债务项
    for (const cycle of graph.circularDependencies) {
      if (cycle.chain.length === 0) continue;
      debtItems.push({
        id: `circular-dep-${cycle.chain.join('-')}`,
        type: 'maintainability',
        file: cycle.chain[0] as string, // 已通过 length 检查确保存在
        line: 1,
        description: `检测到循环依赖: ${cycle.chain.join(' → ')}`,
        severity: cycle.cycleLength <= 3 ? 'high' : 'medium',
        metrics: {
          cyclomatic: 0,
          linesOfCode: 0,
          paramsCount: 0,
          nestingDepth: cycle.cycleLength,
        },
      });
    }

    // 将高耦合模块转换为债务项
    for (const module of graph.highCouplingModules) {
      debtItems.push({
        id: `high-coupling-${module.filePath.replace(/[/\\]/g, '-')}`,
        type: 'maintainability',
        file: module.filePath,
        line: 1,
        description: `高耦合模块: 共 ${module.totalConnections} 个连接 (Fan-In: ${module.fanIn}, Fan-Out: ${module.fanOut})`,
        severity: module.totalConnections > module.threshold * 2 ? 'high' : 'medium',
        metrics: {
          cyclomatic: 0,
          linesOfCode: 0,
          paramsCount: 0,
          nestingDepth: module.totalConnections,
        },
      });
    }

    return debtItems;
  }
}

// ==================== 工厂函数 ====================

/**
 * 创建依赖关系分析器实例
 *
 * 用于分析项目的模块依赖关系，检测循环依赖、高耦合模块、死导入（unused imports）等问题。
 * 支持 ES Module、CommonJS 和动态导入的解析，通过 DFS 三色标记法检测循环依赖。
 *
 * @param options - 可选配置项
 * @param options.maxDepth - 目录扫描最大深度，默认无限制
 * @param options.couplingThreshold - 高耦合判定阈值（连接数），默认 10
 * @param options.ignorePatterns - 忽略的目录/文件模式列表，默认包含 node_modules、dist 等
 * @param options.extensions - 分析的文件扩展名列表，默认 [.ts, .tsx, .js, .jsx, .mjs, .cjs]
 * @returns 依赖分析器实例，提供 analyzeFile、analyzeProject 和 convertToDebtItems 方法
 * @example
 * ```ts
 * const analyzer = createDependencyAnalyzer({ couplingThreshold: 15 });
 *
 * // 分析单个文件的导入导出
 * const fileResult = await analyzer.analyzeFile('src/api/users.ts');
 *
 * // 分析整个项目并构建依赖图
 * const graph = await analyzer.analyzeProject('./src');
 * console.log(graph.circularDependencies); // 循环依赖列表
 * console.log(graph.highCouplingModules); // 高耦合模块列表
 *
 * // 将分析结果转换为债务项（供 Scorer 使用）
 * const debtItems = (analyzer as any).convertToDebtItems(graph);
 * ```
 */
export function createDependencyAnalyzer(
  options?: DependencyAnalyzerOptions,
): DependencyAnalyzer {
  return new DefaultDependencyAnalyzer(options);
}
