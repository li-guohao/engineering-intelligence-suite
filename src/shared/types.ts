export interface DebtItem {
  id: string;
  type: 'code-smell' | 'bug-risk' | 'performance' | 'security' | 'maintainability';
  file: string;
  line: number;
  description: string;
  severity: 'low' | 'medium' | 'high' | 'critical';
  metrics: ComplexityMetrics;
}

export interface ComplexityMetrics {
  cyclomatic: number;
  linesOfCode: number;
  paramsCount: number;
  nestingDepth: number;
}

export interface DependencyInfo {
  source: string;
  target: string;
  type: 'import' | 'require' | 'dynamic' | 'type-only';
  isCircular: boolean;
}

export interface DebtScore {
  impactScore: number;
  fixCost: number;
  roi: number;
  priority: number;
}

export interface SubTask {
  id: string;
  description: string;
  complexity: 'trivial' | 'simple' | 'moderate' | 'complex' | 'very-complex';
  uncertainty: 'low' | 'medium' | 'high' | 'very-high';
  estimates: CostEstimate;
}

export interface CostEstimate {
  optimistic: number;
  pessimistic: number;
  likely: number;
  mostLikely?: number;
  expected: number;
  stdDev: number;
  confidenceInterval: [number, number];
}

export interface IncidentContext {
  commits: CommitInfo[];
  deployments: DeploymentInfo[];
  logs: LogEntry[];
  timestamp: Date;
}

export interface CommitInfo {
  hash: string;
  author: string;
  message: string;
  date: Date;
  filesChanged: string[];
}

export interface DeploymentInfo {
  version: string;
  environment: string;
  status: 'success' | 'failed' | 'rolling-back';
  timestamp: Date;
}

export interface LogEntry {
  level: 'debug' | 'info' | 'warn' | 'error' | 'fatal';
  message: string;
  source: string;
  timestamp: Date;
  metadata?: Record<string, unknown>;
}

export interface DiagnosticHypothesis {
  hypothesis: string;
  likelihood: 'unlikely' | 'possible' | 'likely' | 'very-likely' | 'certain';
  verificationSteps: string[];
  logCommands: string[];
}

export interface PostmortemReport {
  timeline: TimelineEntry[];
  rootCause: RootCauseAnalysis;
  impact: ImpactAssessment;
  improvements: ImprovementAction[];
  lessonsLearned: string[];
}

export interface TimelineEntry {
  timestamp: Date;
  event: string;
  severity: 'info' | 'warning' | 'critical';
  source?: string;
}

export interface RootCauseAnalysis {
  primaryCause: string;
  contributingFactors: string[];
  category: 'code-bug' | 'infrastructure' | 'configuration' | 'third-party' | 'human-error' | 'unknown';
}

export interface ImpactAssessment {
  affectedUsers: number;
  downtimeMinutes: number;
  revenueImpact?: number;
  servicesAffected: string[];
}

export interface ImprovementAction {
  id: string;
  title: string;
  description: string;
  owner: string;
  priority: 'p0' | 'p1' | 'p2' | 'p3';
  status: 'open' | 'in-progress' | 'completed' | 'deferred';
  dueDate?: Date;
}

export type { KnowledgeBaseEntry } from '../on-call/knowledge-base.js';
