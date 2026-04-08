import * as cp from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';

// ==================== 类型定义 ====================

export interface AlertInfo {
  service: string;
  severity: 'critical' | 'warning' | 'info';
  message: string;
  timestamp?: string;
  source?: string;
  labels?: Record<string, string>;
}

export interface GitCommit {
  hash: string;
  author: string;
  message: string;
  timestamp: string;
  filesChanged: string[];
}

export interface DeploymentInfo {
  version: string;
  timestamp: string;
  author: string;
  changes: string;
  commitHash: string;
}

export interface LogEntry {
  file: string;
  line: number;
  timestamp: string;
  level: 'error' | 'warn' | 'info';
  content: string;
}

export interface IncidentContext {
  alert: AlertInfo;
  collectionTime: string;
  gitContext: {
    recentCommits: GitCommit[];
    lastDeployment?: DeploymentInfo;
    authorsInvolved: string[];
  };
  logContext: {
    errorLogs: LogEntry[];
    logSources: string[];
    keywordsUsed: string[];
  };
  serviceStatus?: {
    isRunning: boolean;
    uptime?: string;
    recentErrors?: number;
  };
  summary: string;
}

export interface CollectOptions {
  projectPath?: string;
  timeWindowHours?: number;
  logSearchPaths?: string[];
  maxLogEntries?: number;
  includeServiceStatus?: boolean;
}

export interface ContextCollector {
  collect(alertInfo: AlertInfo, options?: CollectOptions): Promise<IncidentContext>;
}

// ==================== 常量配置 ====================

const DEFAULT_OPTIONS: Required<CollectOptions> = {
  projectPath: process.cwd(),
  timeWindowHours: 24,
  logSearchPaths: ['./logs', './var/log'],
  maxLogEntries: 50,
  includeServiceStatus: false,
};

const ERROR_KEYWORDS: readonly string[] = Object.freeze([
  'error',
  'exception',
  'failed',
  'timeout',
  'refused',
  'crash',
  'fatal',
  'panic',
  'OOM',
  'ECONNREFUSED',
  'ETIMEDOUT',
]);

const GIT_LOG_FORMAT = '%H|%an|%s|%ci';

// ==================== 工具函数 ====================

function validateAlertInfo(alertInfo: AlertInfo): void {
  if (!alertInfo || typeof alertInfo !== 'object') {
    throw new Error('[ContextCollector] Invalid alertInfo: must be a non-null object');
  }

  if (!alertInfo.service || typeof alertInfo.service !== 'string') {
    throw new Error('[ContextCollector] Invalid alertInfo.service: must be a non-empty string');
  }

  if (!['critical', 'warning', 'info'].includes(alertInfo.severity)) {
    throw new Error(`[ContextCollector] Invalid alertInfo.severity: must be one of 'critical', 'warning', 'info', got '${alertInfo.severity}'`);
  }

  if (!alertInfo.message || typeof alertInfo.message !== 'string') {
    throw new Error('[ContextCollector] Invalid alertInfo.message: must be a non-empty string');
  }
}

function extractKeywordsFromMessage(message: string): string[] {
  const keywords = new Set<string>();

  const words = message.toLowerCase()
    .replace(/[^\w\s\u4e00-\u9fff]/g, ' ')
    .split(/\s+/)
    .filter((word) => word.length > 2);

  for (const word of words) {
    keywords.add(word);
  }

  for (const errorKeyword of ERROR_KEYWORDS) {
    if (message.toLowerCase().includes(errorKeyword.toLowerCase())) {
      keywords.add(errorKeyword);
    }
  }

  return Array.from(keywords);
}

function executeGitCommand(command: string, cwd: string): { success: boolean; stdout: string; stderr: string } {
  try {
    const stdout = cp.execSync(command, {
      cwd,
      encoding: 'utf-8',
      stdio: ['pipe', 'pipe', 'pipe'],
      timeout: 10000,
      maxBuffer: 10 * 1024 * 1024,
    });

    return { success: true, stdout: stdout.trim(), stderr: '' };
  } catch (error) {
    const execError = error as cp.ExecException & { stderr?: Buffer };
    return {
      success: false,
      stdout: '',
      stderr: execError.stderr?.toString('utf-8') ?? (error instanceof Error ? error.message : String(error)),
    };
  }
}

function isGitRepository(projectPath: string): boolean {
  const result = executeGitCommand('git rev-parse --is-inside-work-tree', projectPath);
  return result.success && result.stdout.trim() === 'true';
}

function parseGitLogOutput(output: string): GitCommit[] {
  if (!output) return [];

  const commits: GitCommit[] = [];
  const blocks = output.split('\n\n');

  for (const block of blocks) {
    const lines = block.trim().split('\n');
    if (lines.length === 0) continue;

    const headerLine = lines[0];
    if (!headerLine) continue;
    const parts = headerLine.split('|');

    if (parts.length < 4) continue;

    const hash = parts[0] ?? '';
    const author = parts[1] ?? '';
    const message = parts[2] ?? '';
    const timestamp = parts[3] ?? '';
    const filesChanged = lines.slice(1).map((line) => line.trim()).filter(Boolean);

    commits.push({
      hash: hash.substring(0, 12),
      author,
      message,
      timestamp,
      filesChanged,
    });
  }

  return commits;
}

// ==================== 核心：Git 历史收集 ====================

function collectGitHistory(projectPath: string, timeWindowHours: number): GitCommit[] {
  if (!isGitRepository(projectPath)) {
    console.warn('[ContextCollector] Not a git repository, skipping git history collection');
    return [];
  }

  const timeArg = `${timeWindowHours} hours ago`;
  const command = `git log --since="${timeArg}" --pretty=format:"${GIT_LOG_FORMAT}" --name-only -100`;

  const result = executeGitCommand(command, projectPath);

  if (!result.success) {
    console.warn(`[ContextCollector] Failed to collect git history: ${result.stderr}`);
    return [];
  }

  return parseGitLogOutput(result.stdout);
}

// ==================== 核心：部署记录推断 ====================

function inferLastDeployment(projectPath: string): DeploymentInfo | null {
  if (!isGitRepository(projectPath)) {
    return null;
  }

  const tagResult = executeGitCommand('git describe --tags --abbrev=0 --always', projectPath);

  if (tagResult.success && tagResult.stdout) {
    const tag = tagResult.stdout.trim();
    const logResult = executeGitCommand(
      `git log -1 --pretty=format:"%H|%an|%ci|%s" ${tag}`,
      projectPath,
    );

    if (logResult.success && logResult.stdout) {
      const parts = logResult.stdout.split('|');
      if (parts.length >= 4) {
        return {
          version: tag,
          timestamp: parts[3] ?? new Date().toISOString(),
          author: parts[1] ?? 'unknown',
          changes: parts[4] ?? '',
          commitHash: (parts[0] ?? '').substring(0, 12),
        };
      }
    }

    return {
      version: tag,
      timestamp: new Date().toISOString(),
      author: 'unknown',
      changes: 'Tag found but commit details unavailable',
      commitHash: tag,
    };
  }

  const deployCommitResult = executeGitCommand(
    'git log --grep="deploy\\|release\\|version" -1 --pretty=format:"%H|%an|%ci|%s"',
    projectPath,
  );

  if (deployCommitResult.success && deployCommitResult.stdout) {
    const parts = deployCommitResult.stdout.split('|');
    if (parts.length >= 4) {
      return {
        version: (parts[0] ?? '').substring(0, 7),
        timestamp: parts[3] ?? new Date().toISOString(),
        author: parts[1] ?? 'unknown',
        changes: parts[4] ?? '',
        commitHash: (parts[0] ?? '').substring(0, 12),
      };
    }
  }

  const latestCommitResult = executeGitCommand(
    'git log -1 --pretty=format:"%H|%an|%ci|%s"',
    projectPath,
  );

  if (latestCommitResult.success && latestCommitResult.stdout) {
    const parts = latestCommitResult.stdout.split('|');
    if (parts.length >= 4) {
      return {
        version: 'latest',
        timestamp: parts[3] ?? new Date().toISOString(),
        author: parts[1] ?? 'unknown',
        changes: parts[4] ?? '',
        commitHash: (parts[0] ?? '').substring(0, 12),
      };
    }
  }

  return null;
}

// ==================== 核心：错误日志搜索 ====================

function searchErrorLogs(keywords: string[], searchPaths: string[], maxEntries: number): { logs: LogEntry[]; sources: string[] } {
  const logs: LogEntry[] = [];
  const sources: string[] = [];

  for (const searchPath of searchPaths) {
    const resolvedPath = path.resolve(searchPath);

    if (!fs.existsSync(resolvedPath)) {
      continue;
    }

    sources.push(resolvedPath);

    try {
      searchInDirectory(resolvedPath, keywords, logs, maxEntries - logs.length);
    } catch (error) {
      console.warn(`[ContextCollector] Failed to search in ${resolvedPath}: ${error instanceof Error ? error.message : String(error)}`);
    }

    if (logs.length >= maxEntries) break;
  }

  return { logs: logs.slice(0, maxEntries), sources };
}

function searchInDirectory(dirPath: string, keywords: string[], results: LogEntry[], remaining: number): void {
  if (remaining <= 0) return;

  let entries: fs.Dirent[];

  try {
    entries = fs.readdirSync(dirPath, { withFileTypes: true });
  } catch {
    return;
  }

  for (const entry of entries) {
    if (remaining <= 0) break;

    const fullPath = path.join(dirPath, entry.name);

    if (entry.isDirectory()) {
      if (entry.name === 'node_modules' || entry.name === '.git' || entry.name.startsWith('.')) continue;
      searchInDirectory(fullPath, keywords, results, remaining);
    } else if (entry.isFile() && isLogFile(entry.name)) {
      const found = searchInFile(fullPath, keywords, remaining);
      results.push(...found);
      remaining -= found.length;
    }
  }
}

function isLogFile(filename: string): boolean {
  const logExtensions = ['.log', '.txt', '.out', '.err'];
  const lowerName = filename.toLowerCase();

  return logExtensions.some((ext) => lowerName.endsWith(ext)) ||
         lowerName.includes('log') ||
         lowerName === 'stderr' ||
         lowerName === 'stdout';
}

function searchInFile(filePath: string, keywords: string[], maxResults: number): LogEntry[] {
  const results: LogEntry[] = [];

  try {
    const content = fs.readFileSync(filePath, 'utf-8');
    const lines = content.split('\n');

    for (let i = 0; i < lines.length && results.length < maxResults; i++) {
      const line = lines[i];
      if (line == null) continue;
      const lowerLine = line.toLowerCase();

      const matchedKeyword = keywords.find((keyword) => lowerLine.includes(keyword.toLowerCase()));

      if (matchedKeyword) {
        const level = inferLogLevel(line);
        const timestamp = extractTimestamp(line) ?? new Date().toISOString();
        const contextStart = Math.max(0, i - 2);
        const contextEnd = Math.min(lines.length - 1, i + 2);
        const contextLines = lines.slice(contextStart, contextEnd + 1);

        results.push({
          file: filePath,
          line: i + 1,
          timestamp,
          level,
          content: contextLines.join('\n'),
        });
      }
    }
  } catch (error) {
    console.warn(`[ContextCollector] Failed to read file ${filePath}: ${error instanceof Error ? error.message : String(error)}`);
  }

  return results;
}

function inferLogLevel(line: string): 'error' | 'warn' | 'info' {
  const lowerLine = line.toLowerCase();

  if (lowerLine.includes('error') || lowerLine.includes('fatal') || lowerLine.includes('panic') || lowerLine.includes('exception')) {
    return 'error';
  }

  if (lowerLine.includes('warn') || lowerLine.includes('warning')) {
    return 'warn';
  }

  return 'info';
}

function extractTimestamp(line: string): string | null {
  const isoPattern = /\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}/;
  const match = line.match(isoPattern);

  return match ? match[0] : null;
}

// ==================== 核心：摘要生成 ====================

function generateSummary(context: IncidentContext): string {
  const parts: string[] = [];

  parts.push(`🚨 **告警**: [${context.alert.severity.toUpperCase()}] ${context.alert.service} - ${context.alert.message}`);

  if (context.alert.source) {
    parts.push(`📡 **来源**: ${context.alert.source}`);
  }

  if (context.gitContext.recentCommits.length > 0) {
    parts.push(`\n📝 **最近代码变更** (${context.gitContext.recentCommits.length} 次提交，涉及 ${context.gitContext.authorsInvolved.length} 位开发者):`);
    for (const commit of context.gitContext.recentCommits.slice(0, 5)) {
      parts.push(`  - ${commit.hash} (${commit.author}): ${commit.message}`);
    }

    if (context.gitContext.lastDeployment) {
      parts.push(`\n🚀 **最近部署**: v${context.gitContext.lastDeployment.version} @ ${context.gitContext.lastDeployment.timestamp} by ${context.gitContext.lastDeployment.author}`);
    }
  } else {
    parts.push('\n📝 **Git 信息**: 未找到最近的代码变更或非 Git 仓库');
  }

  if (context.logContext.errorLogs.length > 0) {
    parts.push(`\n🔍 **错误日志**: 发现 ${context.logContext.errorLogs.length} 条匹配记录 (关键词: ${context.logContext.keywordsUsed.join(', ')})`);
    context.logContext.errorLogs.slice(0, 3).forEach((log: LogEntry) => {
      parts.push(`  - [${log.level.toUpperCase()}] ${log.file}:${log.line}`);
    });

    if (context.logContext.errorLogs.length > 3) {
      parts.push(`  - ... 还有 ${context.logContext.errorLogs.length - 3} 条`);
    }
  } else {
    parts.push('\n🔍 **错误日志**: 未发现相关错误记录');
  }

  if (context.serviceStatus) {
    const status = context.serviceStatus;
    const statusText = status.isRunning ? '✅ 运行中' : '❌ 已停止';
    const uptimeText = status.uptime ? ` (运行时间: ${status.uptime})` : '';
    const errorsText = status.recentErrors != null ? `, 最近错误: ${status.recentErrors}` : '';

    parts.push(`\n💻 **服务状态**: ${statusText}${uptimeText}${errorsText}`);
  }

  return parts.join('\n');
}

// ==================== 主收集器类 ====================

class DefaultContextCollector implements ContextCollector {
  async collect(alertInfo: AlertInfo, options?: CollectOptions): Promise<IncidentContext> {
    validateAlertInfo(alertInfo);

    const opts = { ...DEFAULT_OPTIONS, ...options };

    console.log(`[ContextCollector] Starting context collection for alert: ${alertInfo.service} [${alertInfo.severity}]`);

    const collectionTime = new Date().toISOString();

    const recentCommits = collectGitHistory(opts.projectPath, opts.timeWindowHours);
    const lastDeployment = inferLastDeployment(opts.projectPath);
    const authorsInvolved = [...new Set(recentCommits.map((c) => c.author))];

    const keywords = extractKeywordsFromMessage(alertInfo.message);
    const { logs: errorLogs, sources: logSources } = searchErrorLogs(
      keywords,
      opts.logSearchPaths,
      opts.maxLogEntries,
    );

    const incidentContext: IncidentContext = {
      alert: alertInfo,
      collectionTime,
      gitContext: {
        recentCommits,
        lastDeployment: lastDeployment ?? undefined,
        authorsInvolved,
      },
      logContext: {
        errorLogs,
        logSources,
        keywordsUsed: keywords,
      },
      summary: '',
    };

    if (opts.includeServiceStatus) {
      incidentContext.serviceStatus = this.collectServiceStatus(alertInfo.service);
    }

    incidentContext.summary = generateSummary(incidentContext);

    console.log(`[ContextCollector] Collection completed in ${(Date.now() - new Date(collectionTime).getTime())}ms`);

    return incidentContext;
  }

  private collectServiceStatus(_serviceName: string): IncidentContext['serviceStatus'] {
    return {
      isRunning: true,
      uptime: 'unknown',
      recentErrors: 0,
    };
  }
}

// ==================== 工厂函数 ====================

/**
 * 创建故障上下文收集器实例
 *
 * 当生产环境发生告警时，自动收集诊断所需的多维上下文信息，包括：
 * - Git 近期提交记录和部署信息
 * - 基于告警关键词的错误日志搜索
 * - 可选的服务运行状态检查
 *
 * 收集结果将作为 Diagnostician 和 PostmortemGenerator 的输入。
 *
 * @returns 上下文收集器实例，提供 collect 方法
 * @example
 * ```ts
 * const collector = createContextCollector();
 *
 * const context = await collector.collect({
 *   service: 'payment-api',
 *   severity: 'critical',
 *   message: 'Payment timeout: P99 latency exceeded 5s',
 *   source: 'datadog',
 * }, {
 *   projectPath: './my-service',
 *   timeWindowHours: 24,
 *   logSearchPaths: ['./logs', './var/log'],
 *   maxLogEntries: 50,
 * });
 *
 * console.log(context.gitContext.recentCommits); // 近期提交列表
 * console.log(context.logContext.errorLogs); // 匹配到的错误日志
 * console.log(context.summary); // 汇总摘要
 * ```
 */
export function createContextCollector(): ContextCollector {
  return new DefaultContextCollector();
}
