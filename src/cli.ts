#!/usr/bin/env node

import { writeFileSync } from 'node:fs';

import {
  getVersion,
  analyzeTechDebt,
  estimateCosts,
  diagnoseIncident,
  generatePostmortem,
} from './index.js';
import { KnowledgeBase } from './on-call/knowledge-base.js';
import { createLLMProvider } from './shared/config.js';
import type { LLMProvider } from './shared/llm-provider.js';

// ==================== 类型定义 ====================

interface ParsedCommand {
  command: string;
  subcommand?: string;
  args: string[];
  flags: Record<string, string | boolean>;
}

// ==================== 输入验证工具函数 ====================

function validateEnum<T extends string>(
  value: string | undefined,
  allowedValues: readonly T[],
  defaultValue: T,
  paramName: string
): T {
  if (!value) return defaultValue;
  if (allowedValues.includes(value as T)) return value as T;
  throw new Error(
    `无效的 ${paramName} 值 "${value}"，允许的值: ${allowedValues.join(', ')}`
  );
}

function validatePositiveNumber(
  value: number | undefined,
  paramName: string
): number {
  if (value === undefined) throw new Error(`缺少必填参数: --${paramName}`);
  if (!Number.isFinite(value) || value <= 0) {
    throw new Error(`--${paramName} 必须为正整数，当前值: ${value}`);
  }
  return value;
}

function validateNonNegativeNumber(
  value: number | undefined,
  fallback: number,
  paramName: string
): number {
  if (value === undefined) return fallback;
  if (!Number.isFinite(value) || value < 0) {
    throw new Error(`--${paramName} 必须为非负数，当前值: ${value}`);
  }
  return value;
}

// ==================== 主入口 ====================

async function main(): Promise<void> {
  const args = process.argv.slice(2);

  if (args.length === 0 || args[0] === '--help' || args[0] === '-h') {
    printHelp();
    process.exit(0);
  }

  if (args[0] === '--version' || args[0] === '-v') {
    console.log(`Engineering Intelligence Suite v${getVersion()}`);
    process.exit(0);
  }

  const parsed = parseArgs(args);
  const llmProvider = resolveLLMProvider(parsed.flags);

  try {
    switch (parsed.command) {
      case 'debt':
        await handleDebt(parsed, llmProvider);
        break;
      case 'estimate':
        await handleEstimate(parsed, llmProvider);
        break;
      case 'on-call':
        await handleOnCall(parsed, llmProvider);
        break;
      default:
        console.error(`\u672A\u77E5\u547D\u4EE4: ${parsed.command}`);
        printHelp();
        process.exit(1);
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`\u9519\u8BEF: ${message}`);
    process.exit(1);
  }
}

// ==================== 参数解析器 ====================

function parseArgs(args: string[]): ParsedCommand {
  const command = args[0] ?? '';
  const rest = args.slice(1);

  let subcommand: string | undefined;
  let positionalArgs: string[] = [];
  const flags: Record<string, string | boolean> = {};

  if (command === 'on-call' && rest.length > 0) {
    const firstToken = rest[0];
    if (firstToken !== undefined && !firstToken.startsWith('-')) {
      const possibleSubcommands = ['diagnose', 'postmortem', 'kb'];
      if (possibleSubcommands.includes(firstToken)) {
        subcommand = firstToken;
        rest.shift();
      }
    }
  }

  for (let i = 0; i < rest.length; i += 1) {
    const token = rest[i];
    if (!token) continue;

    if (token.startsWith('--')) {
      const key = token.slice(2);
      const nextToken = rest[i + 1];
      if (nextToken && !nextToken.startsWith('-')) {
        flags[key] = nextToken;
        i += 1;
      } else {
        flags[key] = true;
      }
    } else if (token.startsWith('-') && token.length > 1) {
      const shortFlag = token.slice(1);
      const longForm = SHORT_FLAG_MAP[shortFlag];
      if (longForm) {
        const nextToken = rest[i + 1];
        if (nextToken && !nextToken.startsWith('-')) {
          flags[longForm] = nextToken;
          i += 1;
        } else {
          flags[longForm] = true;
        }
      } else {
        positionalArgs.push(token);
      }
    } else {
      positionalArgs.push(token);
    }
  }

  return { command, subcommand, args: positionalArgs, flags };
}

const SHORT_FLAG_MAP: Record<string, string> = {
  f: 'format',
  o: 'output',
  n: 'top-n',
  r: 'rate',
  c: 'currency',
  p: 'project',
  s: 'service',
  m: 'message',
  k: 'keywords',
  l: 'llm',
};

function resolveLLMProvider(flags: Record<string, string | boolean>): LLMProvider | null {
  const llmEnabled = flags.llm === true || flags.llm === 'true';
  if (!llmEnabled) return null;

  const providerType = (flags.provider as LLMProvider['type']) ?? undefined;
  const model = typeof flags.model === 'string' ? flags.model : undefined;

  try {
    return createLLMProvider(providerType, { model });
  } catch (error) {
    console.warn(`[EIS] LLM provider creation failed: ${error instanceof Error ? error.message : error}`);
    return null;
  }
}

// ==================== 帮助信息 ====================

function printHelp(): void {
  console.log(`
Engineering Intelligence Suite v${getVersion()}

Usage: eis <command> [options]

Commands:
  debt <path>                分析项目技术债务
  estimate <requirements...>  开发成本估算
  on-call <subcommand>       On-Call 智能助手

On-Call Subcommands:
  diagnose                   诊断故障
  postmortem                 生成事故复盘报告
  kb                         知识库操作

Global Options:
  -h, --help                 显示帮助信息
  -v, --version              显示版本号
  -l, --llm                  启用 LLM 增强模式（需配置 API Key）
  --provider <type>          LLM 提供商: openai | anthropic | ollama (默认: 自动检测)
  --model <name>             模型名称 (默认: gpt-4o-mini / claude-sonnet-4-20250514 / qwen2.5:7b)

LLM 环境变量:
  OPENAI_API_KEY              OpenAI / Kimi Code / DeepSeek API Key
  ANTHROPIC_API_KEY           Claude API Key
  OLLAMA_HOST                 Ollama 服务地址 (默认: http://localhost:11434)

Examples:
  eis debt ./my-project --format markdown --top-n 30
  eis estimate "实现用户登录注册功能" --rate 800 --currency ¥
  eis on-call diagnose --service api-gateway --message "高延迟告警"
  eis on-call postmortem --incident INC-2026-001 --severity SEV-1
  eis on-call kb search "数据库连接超时"
  # LLM 增强模式（推荐）
  eis debt . --llm --provider openai --model gpt-4o
  eis estimate "重构支付模块" --llm --provider anthropic
  eis on-call diagnose -s api-gateway -m "500错误" --llm
`.trim());
}

function printDebtHelp(): void {
  console.log(`
eis debt <path> [options]

分析指定项目路径的技术债务，输出完整报告。

Arguments:
  path                      项目路径 (默认: 当前目录)

Options:
  -f, --format <format>     输出格式: markdown | json (默认: markdown)
  -o, --output <path>       输出文件路径 (默认: stdout)
  -n, --top-n <number>      Top N 数量 (默认: 20)
  --no-complexity            跳过复杂度分析
  --no-deps                  跳过依赖分析
  --no-deadcode              跳过死代码检测

Examples:
  eis debt ./src
  eis debt . -f json -o report.json
  eis debt ./my-project --no-deadcode -n 50
`.trim());
}

function printEstimateHelp(): void {
  console.log(`
eis estimate <requirements...> [options]

基于需求文本进行开发成本估算，使用 PERT 算法。

Arguments:
  requirements               需求描述文本（支持多词或引号包裹的长文本）

Options:
  -f, --format <format>     输出格式: markdown | json | github-issues (默认: markdown)
  -o, --output <path>       输出文件路径 (默认: stdout)
  -r, --rate <number>       日薪，用于成本计算 (默认: 0)
  -c, --currency <symbol>   货币符号 (默认: ¥)
  -p, --project <path>      项目路径（用于代码熟悉度分析）

Examples:
  eis estimate "实现用户认证模块"
  eis estimate "开发支付接口" "集成第三方支付" -r 1000 -c $
  eis estimate "重构订单系统" -p ./order-service -f json
`.trim());
}

function printOnCallHelp(): void {
  console.log(`
eis on-call <command> [options]

On-Call 智能助手：故障诊断、事故复盘、知识库管理。

Commands:
  diagnose                   诊断故障根因
  postmortem                 生成事故复盘报告
  kb                         知识库操作 (search | stats)

Run 'eis on-call <command> --help' for more information on a command.
`.trim());
}

function printDiagnoseHelp(): void {
  console.log(`
eis on-call diagnose [options]

基于告警信息自动诊断可能的故障根因。

Options:
  -s, --service <name>       服务名称 (必填之一，与 --message 二选一)
  -m, --message <text>       告警消息内容 (必填之一)
  --severity <level>         告警级别: critical | warning | info (默认: critical)
  -p, --project <path>      项目路径（用于收集 Git 上下文）
  -k, --keywords <list>      日志搜索关键词 (逗号分隔)

Examples:
  eis on-call diagnose -s api-gateway -m "响应时间超过5s"
  eis on-call diagnose -s payment-service -m "连接超时" --severity critical -p ./payment
`.trim());
}

function printPostmortemHelp(): void {
  console.log(`
eis on-call postmortem [options]

生成完整的事故复盘报告 (Postmortem Report)。

Options:
  --incident <id>            事故 ID (必填)
  --service <name>           服务名称
  --severity <level>         严重级别: SEV-1 ~ SEV-5 (默认: SEV-3)
  --root-cause <text>        根因描述 (不提供则自动诊断推断)
  --resolution <text>        解决方案描述
  --downtime <minutes>       停机时长（分钟）(默认: 0)
  --affected <count>         受影响用户数
  -p, --project <path>      项目路径

Examples:
  eis on-call postmortem --incident INC-2026-001 --service api-gateway --severity SEV-1
  eis on-call postmortem --incident INC-001 --root-cause "DB连接池耗尽" --downtime 45
`.trim());
}

function printKbHelp(): void {
  console.log(`
eis on-call kb <action> [options]

知识库管理：搜索相似事件、查看统计信息。

Actions:
  search <query>             搜索相似历史事件
  stats                      显示知识库统计信息

Options:
  -f, --file <path>          知识库数据文件路径

Examples:
  eis on-call kb search "数据库连接超时"
  eis on-call kb search "内存溢出" -f ./kb-data.json
  eis on-call kb stats
`.trim());
}

// ==================== 通用：输出处理 ====================

function outputResult(content: string, outputPath?: string): void {
  if (outputPath && typeof outputPath === 'string') {
    try {
      writeFileSync(outputPath, content, 'utf-8');
      console.log(`\u62A5\u544A\u5DF2\u4FDD\u5B58\u81F3: ${outputPath}`);
    } catch (error) {
      throw new Error(`\u5199\u5165\u6587\u4EF6\u5931\u8D25 (${outputPath}): ${error instanceof Error ? error.message : String(error)}`);
    }
  } else {
    console.log(content);
  }
}

function getFlagString(flags: Record<string, string | boolean>, key: string, fallback?: string): string | undefined {
  const val = flags[key];
  if (val === true || val === false) return undefined;
  return (val as string) ?? fallback;
}

function getFlagNumber(flags: Record<string, string | boolean>, key: string, fallback?: number): number | undefined {
  const raw = getFlagString(flags, key);
  if (raw === undefined) return fallback;
  const parsed = Number(raw);
  return Number.isFinite(parsed) ? parsed : fallback;
}

// ==================== Command: debt ====================

async function handleDebt(parsed: ParsedCommand, _llmProvider: LLMProvider | null): Promise<void> {
  if (parsed.flags['help'] === true) {
    printDebtHelp();
    return;
  }

  const projectPath = parsed.args[0] ?? '.';
  const format = validateEnum(
    getFlagString(parsed.flags, 'format'),
    ['markdown', 'json'] as const,
    'markdown',
    'format'
  );
  const outputPath = getFlagString(parsed.flags, 'output');
  const topN = validatePositiveNumber(
    getFlagNumber(parsed.flags, 'top-n', 20),
    'top-n'
  );

  const includeComplexity = parsed.flags['no-complexity'] !== true;
  const includeDependencies = parsed.flags['no-deps'] !== true;
  const includeDeadCode = parsed.flags['no-deadcode'] !== true;

  if (_llmProvider) {
    console.log('[EIS] LLM 增强模式已启用（AI 推荐生成）');
  }

  console.log(`\u6B63\u5728\u5206\u6790\u6280\u672F\u503A: ${projectPath}`);

  const report = await analyzeTechDebt({
    projectPath,
    includeComplexity,
    includeDependencies,
    includeDeadCode,
    topN,
    outputFormat: format,
  });

  outputResult(report, outputPath);
}

// ==================== Command: estimate ====================

async function handleEstimate(parsed: ParsedCommand, _llmProvider: LLMProvider | null): Promise<void> {
  if (parsed.flags['help'] === true) {
    printEstimateHelp();
    return;
  }

  if (parsed.args.length === 0) {
    throw new Error('estimate: \u8BF7\u63D0\u4F9B\u9700\u6C42\u63CF\u8FF0');
  }

  const format = validateEnum(
    getFlagString(parsed.flags, 'format'),
    ['markdown', 'json', 'github-issues'] as const,
    'markdown',
    'format'
  );
  const outputPath = getFlagString(parsed.flags, 'output');
  const dailyRate = validateNonNegativeNumber(
    getFlagNumber(parsed.flags, 'rate', 0),
    0,
    'rate'
  );
  const currencySymbol = getFlagString(parsed.flags, 'currency', '\u00A5');
  const projectPath = getFlagString(parsed.flags, 'project');

  console.log('\u6B63\u5728\u4F30\u7B97\u5F00\u53D1\u6210\u672C...');

  const report = await estimateCosts({
    requirements: parsed.args,
    projectPath,
    dailyRate,
    currencySymbol,
    outputFormat: format,
  });

  outputResult(report, outputPath);
}

// ==================== Command: on-call ====================

async function handleOnCall(parsed: ParsedCommand, llmProvider: LLMProvider | null): Promise<void> {
  if (!parsed.subcommand || parsed.flags['help'] === true) {
    printOnCallHelp();
    return;
  }

  switch (parsed.subcommand) {
    case 'diagnose':
      await handleDiagnose(parsed, llmProvider);
      break;
    case 'postmortem':
      await handlePostmortem(parsed, llmProvider);
      break;
    case 'kb':
      await handleKb(parsed);
      break;
    default:
      console.error(`\u672A\u77E5 on-call \u5B50\u547D\u4EE4: ${parsed.subcommand}`);
      printOnCallHelp();
      process.exit(1);
  }
}

async function handleDiagnose(parsed: ParsedCommand, _llmProvider: LLMProvider | null): Promise<void> {
  if (parsed.flags['help'] === true) {
    printDiagnoseHelp();
    return;
  }

  const service = getFlagString(parsed.flags, 'service');
  const message = getFlagString(parsed.flags, 'message');

  if (!service && !message) {
    throw new Error('diagnose: \u8BF7\u901A\u8FC7 --service (-s) \u6216 --message (-m) \u63D0\u4F9B\u544A\u8B66\u4FE1\u606F');
  }

  if (_llmProvider) {
    console.log('[EIS] LLM 增强模式已启用（AI 智能诊断）');
  }

  const severity = validateEnum(
    getFlagString(parsed.flags, 'severity'),
    ['critical', 'warning', 'info'] as const,
    'critical',
    'severity'
  );
  const projectPath = getFlagString(parsed.flags, 'project');
  const keywordsRaw = getFlagString(parsed.flags, 'keywords');
  const maxHypotheses = validatePositiveNumber(
    getFlagNumber(parsed.flags, 'max-hypotheses', 5),
    'max-hypotheses'
  );

  const logKeywords = keywordsRaw ? keywordsRaw.split(',').map((k) => k.trim()).filter(Boolean) : undefined;

  console.log(`\u6B63\u5728\u8BCA\u65AD\u6545\u969C...`);

  const report = await diagnoseIncident({
    alertService: service,
    alertMessage: message,
    alertSeverity: severity,
    projectPath,
    logKeywords,
    maxHypotheses,
  });

  console.log(report);
}

async function handlePostmortem(parsed: ParsedCommand, _llmProvider: LLMProvider | null): Promise<void> {
  if (parsed.flags['help'] === true) {
    printPostmortemHelp();
    return;
  }

  const incidentId = getFlagString(parsed.flags, 'incident');

  if (!incidentId) {
    throw new Error('postmortem: --incident \u4E3A\u5FC5\u586B\u9879');
  }

  const service = getFlagString(parsed.flags, 'service');
  const severity = getFlagString(parsed.flags, 'severity');
  const rootCause = getFlagString(parsed.flags, 'root-cause');
  const resolution = getFlagString(parsed.flags, 'resolution');
  const resolver = getFlagString(parsed.flags, 'resolver');
  const downtimeMinutes = validateNonNegativeNumber(
    getFlagNumber(parsed.flags, 'downtime', 0),
    0,
    'downtime'
  );
  const usersAffected = getFlagNumber(parsed.flags, 'affected');
  const projectPath = getFlagString(parsed.flags, 'project');

  console.log(`\u6B63\u5728\u751F\u6210\u4E8B\u6545\u590D\u76D8\u62A5\u544A: ${incidentId}`);

  const report = await generatePostmortem({
    incidentId,
    service,
    severity,
    rootCause,
    resolution,
    resolver,
    downtimeMinutes,
    usersAffected,
    projectPath,
  });

  console.log(report);
}

async function handleKb(parsed: ParsedCommand): Promise<void> {
  const kbAction = parsed.args[0];

  if (!kbAction || parsed.flags['help'] === true || !['search', 'stats'].includes(kbAction)) {
    printKbHelp();
    return;
  }

  const kbFile = getFlagString(parsed.flags, 'file');
  const kb = new KnowledgeBase(kbFile ? { storagePath: kbFile } : undefined);

  try {
    if (kbFile) {
      await kb.loadFromFile(kbFile);
    }
  } catch {
    // 首次使用时文件不存在是正常的
  }

  if (kbAction === 'search') {
    const query = parsed.args.slice(1).join(' ');
    if (!query) {
      throw new Error('kb search: \u8BF7\u63D0\u4F9B\u641C\u7D22\u5173\u952E\u8BCD');
    }

    const results = kb.search({ text: query, limit: 10 });

    if (results.length === 0) {
      console.log('\u672A\u627E\u5230\u76F8\u4F3C\u7684\u5386\u53F2\u4E8B\u4EF6\u3002');
      return;
    }

    console.log(`\u627E\u5230 ${results.length} \u4E2A\u76F8\u5173\u4E8B\u4EF6:\n`);
    for (let i = 0; i < results.length; i += 1) {
      const r = results[i]!;
      console.log(`${i + 1}. [${r.relevanceScore}\u5206] ${r.entry.incident.service} - ${r.entry.incident.shortDescription}`);
      console.log(`   \u6839\u56E0: ${r.entry.diagnosis.rootCause}`);
      console.log(`   \u539F\u56E0: ${r.entry.diagnosis.category} | \u65F6\u95F4: ${r.entry.incident.duration}`);
      if (r.matchReasons.length > 0) {
        console.log(`   \u5339\u914D\u539F\u56E0: ${r.matchReasons.join(', ')}`);
      }
      console.log('');
    }
  } else if (kbAction === 'stats') {
    const stats = kb.getStats();

    console.log(`\u77E5\u8BC6\u5E93\u7EDF\u8BA1`);
    console.log(`=`.repeat(40));
    console.log(`\u603B\u6761\u6570:     ${stats.totalEntries}`);
    console.log(`\u5E73\u5747\u7F6E\u4FE1\u5EA6: ${stats.averageConfidence}%`);
    console.log(`\u65F6\u95F4\u8303\u56F4:   ${stats.timeRange.earliest ?? 'N/A'} ~ ${stats.timeRange.latest ?? 'N/A'}`);
    console.log('');

    if (Object.keys(stats.entriesByCategory).length > 0) {
      console.log('\u6309\u7C7B\u522B:');
      for (const [cat, count] of Object.entries(stats.entriesByCategory)) {
        console.log(`  ${cat}: ${count}`);
      }
      console.log('');
    }

    if (stats.topTags.length > 0) {
      console.log('\u70ED\u95E8\u6807\u7B7E:');
      for (const t of stats.topTags) {
        console.log(`  ${t.tag}: ${t.count}`);
      }
      console.log('');
    }

    if (stats.mostCommonRootCauses.length > 0) {
      console.log('\u9AD8\u9891\u6839\u56E0:');
      for (const rc of stats.mostCommonRootCauses) {
        console.log(`  ${rc.cause}: ${rc.count}\u6B21`);
      }
    }
  }
}

main();
