export class EISError extends Error {
  constructor(
    message: string,
    public readonly code: string,
    public readonly retryable: boolean = false,
    public readonly context?: Record<string, unknown>
  ) {
    super(message);
    this.name = 'EISError';
  }
}

export class TechDebtError extends EISError {
  constructor(message: string, code: string, context?: Record<string, unknown>) {
    super(message, code, false, context);
    this.name = 'TechDebtError';
  }
}

export class CostEstimateError extends EISError {
  constructor(message: string, code: string, context?: Record<string, unknown>) {
    super(message, code, false, context);
    this.name = 'CostEstimateError';
  }
}

export class OnCallError extends EISError {
  constructor(message: string, code: string, retryable: boolean = false, context?: Record<string, unknown>) {
    super(message, code, retryable, context);
    this.name = 'OnCallError';
  }
}

export const TechDebtErrorCode = {
  ANALYSIS_FAILED: 'ANALYSIS_FAILED',
  FILE_NOT_FOUND: 'FILE_NOT_FOUND',
  PARSE_ERROR: 'PARSE_ERROR',
  INVALID_PATH: 'INVALID_PATH',
} as const;

export const CostEstimateErrorCode = {
  PARSING_FAILED: 'PARSING_FAILED',
  INVALID_REQUIREMENTS: 'INVALID_REQUIREMENTS',
  CALCULATION_FAILED: 'CALCULATION_FAILED',
} as const;

export const OnCallErrorCode = {
  CONTEXT_COLLECTION_FAILED: 'CONTEXT_COLLECTION_FAILED',
  DIAGNOSIS_FAILED: 'DIAGNOSIS_FAILED',
  INVALID_ALERT: 'INVALID_ALERT',
  KNOWLEDGE_BASE_ERROR: 'KNOWLEDGE_BASE_ERROR',
} as const;
