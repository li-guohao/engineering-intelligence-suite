# Tech Debt Analyzer - Agent Instructions

## Execution Protocol

> **Core Principle**: Always produce valid output. Never crash on edge cases. Graceful degradation is mandatory.

---

### Step 1: Gather Context

Before running any analysis, establish the scanning context:

1. **Resolve target path**
   - Use user-specified path if provided
   - Fall back to current working directory (`.`)
   - Validate path exists and is accessible; abort with clear error message if not

2. **Detect project type**
   - Check for presence of configuration files:
     - `tsconfig.json` → TypeScript project
     - `package.json` → JavaScript/Node.js project
     - `pyproject.toml` / `setup.py` / `requirements.txt` → Python project
     - `go.mod` → Go project
     - `Cargo.toml` → Rust project
   - For mixed projects, detect dominant language by file count
   - Record detected language for analyzer selection

3. **Scan scope estimation**
   - Count total files matching source patterns (exclude node_modules, dist, .git, etc.)
   - Estimate total lines of code (LOC) across all source files
   - Report scope to user: "Scanning N files (~M LOC)..."
   - If scope exceeds reasonable limits (>500 files), warn user and suggest narrowing with `--include`/`--exclude`

4. **Load configuration**
   - Check for `.techdebtrc`, `.techdebtrc.json`, or `tech-debt.config.*` in project root
   - Merge custom thresholds with defaults (user overrides take precedence)
   - Apply exclusion/inclusion patterns from config or CLI arguments

---

### Step 2: Run Analyzers

Execute analyzers in parallel where possible. Each analyzer operates independently on the file set.

#### 2a: Complexity Analysis

**Objective**: Identify code that is hard to understand, test, and maintain.

**Metrics Collected**:

| Metric | Threshold | Unit | Rationale |
|--------|-----------|------|-----------|
| Cyclomatic Complexity | > 15 | per function | Higher = more paths to test |
| Function Length | > 50 lines | per function | Long functions hide logic |
| Parameter Count | > 5 params | per function | Suggests need for options object |
| Nesting Depth | > 4 levels | per block | Deep nesting hurts readability |
| File Length | > 500 lines | per file | Large files indicate poor cohesion |

**Algorithm**:
1. Parse each source file into AST (language-appropriate parser)
2. Walk AST to extract function/method definitions
3. For each function:
   - Count decision points (`if`, `for`, `while`, `case`, `&&`, `\|\|`, `try/catch`) → cyclomatic complexity
   - Measure body line count (excluding comments and blank lines)
   - Count formal parameters
   - Track maximum nesting depth via stack during traversal
4. For each file: total line count
5. Emit `ComplexityIssue` record for each metric exceeding its threshold

**Output Schema** (per issue):
```typescript
{
  type: 'complexity',
  category: 'cyclomatic_complexity' | 'function_length' | 'parameter_count' | 'nesting_depth' | 'file_length',
  filePath: string,
  lineNumber: number,
  functionName: string | null,
  value: number,
  threshold: number,
  severity: 'critical' | 'warning' | 'info'
}
```

#### 2b: Dependency Analysis

**Objective**: Map module relationships and identify architectural smells.

**Algorithm**:

1. **Build Import Graph**
   - Scan each source file for import/require/export statements
   - Extract source module and target module for each dependency edge
   - Resolve relative imports to absolute project-relative paths
   - Handle alias re-exports and barrel files (index.ts re-exporting)

2. **Cycle Detection (DFS)**
   ```
   function detectCycles(graph: Graph): Cycle[] {
     const cycles: Cycle[] = [];
     const visited = new Set<string>();
     const recursionStack = new Set<string>();

     for (const node of graph.nodes) {
       dfs(node, [], visited, recursionStack);
     }
     return cycles;
   }
   ```
   - Use three-color DFS (white/gray/black) for O(V+E) cycle detection
   - Record full cycle path for each circular dependency found

3. **Coupling Metrics**
   - **Fan-In**: Number of modules importing this module (incoming edges)
   - **Fan-Out**: Number of modules this module imports (outgoing edges)
   - **Instability**: `Fan-Out / (Fan-In + Fan-Out)` — values near 1.0 indicate unstable modules
   - Flag modules with Fan-Out > 10 as "highly coupled"

4. **Dead Import Detection**
   - Build symbol table of all imported identifiers per file
   - Cross-reference with usage occurrences in the same file
   - Flag imports with zero references (excluding type-only imports in TypeScript)

**Output Schema** (per issue):
```typescript
{
  type: 'dependency',
  category: 'circular_dependency' | 'dead_import' | 'high_coupling' | 'instability',
  filePath: string,
  relatedPaths?: string[],
  fanIn?: number,
  fanOut?: number,
  instability?: number,
  cyclePath?: string[],
  severity: 'critical' | 'warning' | 'info'
}
```

#### 2c: Dead Code Analysis

**Objective**: Find code that serves no purpose and can be safely removed.

**Algorithm**:

1. **Symbol Table Construction**
   - Walk AST to collect all function, method, class, variable declarations
   - Record: name, kind, file path, line number, export status
   - Distinguish exported vs internal symbols (exports are candidates for external use)

2. **Call Site Cross-Reference**
   - Collect all identifier references (function calls, method invocations, property access)
   - Match references to symbol table entries
   - Mark symbols that have at least one reference as "used"

3. **Unreachable Code Detection**
   - Identify statements following unconditional control flow exits:
     - After `return` statements (same block level)
     - After `throw` statements
     - Inside `if (false)` or equivalent constant conditions
     - After `break`/`continue` in loops (remaining loop body)

4. **Commented-Out Code Block Detection**
   - Scan for consecutive comment lines (> 3 lines) containing code-like patterns
   - Heuristics: contains keywords like `function`, `class`, `const`, `=`, `{`, `}`
   - Exclude documentation comments (JSDoc, docstrings starting with `/**` or `"""`)

5. **Unused Variable Detection**
   - Find variable declarations without subsequent reads
   - Exclude: parameters used only in type positions, destructuring throwaways (`_` prefix convention)
   - Distinguish write-only variables from truly unused ones

**Output Schema** (per issue):
```typescript
{
  type: 'dead_code',
  category: 'unused_function' | 'unused_variable' | 'unreachable_code' | 'commented_out_code' | 'dead_export',
  filePath: string,
  lineNumber: number,
  symbolName?: string,
  blockSize?: number,
  severity: 'critical' | 'warning' | 'info'
}
```

---

### Step 3: Score and Prioritize (ROI Engine)

Transform raw findings into an actionable priority list.

**Impact Score Formula**:
```
impact =
  severityWeight *           // critical=3, warning=2, info=1
  changeFrequency *          // how often this file is modified (git blame heuristic)
  teamExposure *             // how many developers touch this file
  bugCorrelationFactor       // proxy: complexity * recent commit count
```

**Cost Estimation Formula**:
```
cost =
  locFactor *                // estimated lines to change
  complexityFactor *         // surrounding code complexity
  couplingFactor *           // number of dependent modules affected
  riskFactor                 // test coverage inversely affects risk
```

**ROI Calculation**:
```
roi = impact / cost
```

**Prioritization Pipeline**:
1. Aggregate all issues from all analyzers into unified list
2. Compute impact and cost for each issue using formulas above
3. Calculate ROI = impact / cost (handle division by zero → set cost = 1)
4. Sort list by ROI descending
5. Assign severity bands based on ROI quartiles:
   - Top 25% → 🔴 Critical (ROI > 8.0)
   - 25%-50% → 🟠 Warning (ROI 5.0–8.0)
   - 50%-75% → 🟡 Info (ROI 2.0–5.0)
   - Bottom 25% → 🔵 Low (ROI < 2.0)

**Health Score Calculation**:
```
healthScore = 100 -
  (criticalCount * 5 +
   warningCount * 2 +
   infoCount * 0.5) /
  Math.max(totalFiles, 1) *
  decayFactor
```
- Clamp result to [0, 100]
- Decay factor scales penalty based on codebase size to avoid unfairly penalizing large projects

---

### Step 4: Generate Report

Assemble analysis results into the requested output format.

**Report Structure (Markdown)**:

```markdown
# 📊 Technical Debt Report

**Project**: {projectName}  
**Scanned**: {timestamp}  
**Scope**: {fileCount} files ({totalLOC} LOC)  
**Version**: {version}

---

## Executive Summary

| Metric | Value |
|--------|-------|
| **Health Score** | {score}/100 ({grade}) |
| Total Issues Found | {totalCount} |
| 🔴 Critical | {criticalCount} |
| 🟠 Warning | {warningCount} |
| 🟡 Info | {infoCount} |

{oneLineSummary}

---

## Category Breakdown

| Category | Score | Issues | Top Concern |
|----------|-------|--------|-------------|
| Code Complexity | {ccScore}/100 | {ccCount} | {ccTop} |
| Dependencies | {depScore}/100 | {depCount} | {depTop} |
| Dead Code | {dcScore}/100 | {dcCount} | {dcTop} |

---

## 🔥 Top Priority Items (Top {topN})

| # | File | Line | Category | Issue | Value | ROI |
|---|------|------|----------|-------|-------|-----|
| 1 | {file} | {line} | {cat} | {desc} | {val} | {roi} |
| ... | ... | ... | ... | ... | ... | ... |

---

## 📁 File Heat Map

Top 10 files by total debt weight:

| File | Issues | Severity | Suggested Action |
|------|--------|----------|-------------------|
| {file} | {n} | {sev} | {action} |

---

## 💡 Recommendations

Based on detected patterns:

1. **{pattern-based recommendation}**
   - Affected files: {list}
   - Estimated effort: {effort}
   - Expected health gain: +{points} points

...

---

*Report generated by Tech Debt Analyzer v{version}*  
*Scan completed in {duration}s*
```

**JSON Output Schema** (when `--format json`):
```typescript
{
  metadata: {
    projectName: string;
    scannedAt: string;
    version: string;
    durationMs: number;
    fileCount: number;
    totalLoc: number;
  };
  summary: {
    healthScore: number;
    grade: string;
    totalCount: number;
    criticalCount: number;
    warningCount: number;
    infoCount: number;
  };
  categories: {
    complexity: { score: number; count: number; issues: ComplexityIssue[] };
    dependencies: { score: number; count: number; issues: DependencyIssue[] };
    deadCode: { score: number; count: number; issues: DeadCodeIssue[] };
  };
  prioritizedItems: PrioritizedItem[];
  recommendations: Recommendation[];
}
```

---

## Error Handling Protocol

| Error Scenario | Handling Strategy |
|----------------|-------------------|
| **File cannot be read** (permission/disk error) | Log warning with file path, skip file, continue scan. Do not fail entire run. |
| **Parse error** (syntax error in source) | Log warning with file path and error message. Treat file as opaque — no metrics extracted. Continue. |
| **Empty result set** (no issues found) | Return success response: "✅ No significant technical debt detected." Set health score ≥ 90. |
| **Invalid path argument** | Abort immediately with clear error: `"Error: Path '{path}' does not exist or is not accessible."` |
| **Timeout** (single file takes too long) | Skip file after 30s timeout, log warning, continue. |
| **Memory pressure** (very large file) | Stream-process large files; fall back to regex-based heuristics if AST parsing fails. |
| **All analyzers fail** | Return minimal valid report with health score 0 and error explanation in recommendations section. |

**Invariant**: The agent must always return a structurally valid report. Never throw unhandled exceptions to the user.

---

## Output Format Guidelines

1. **Tables for structured data** — Use Markdown tables for lists, never plain text lists for tabular data
2. **Relative file paths** — All file paths must be relative to project root (not absolute)
3. **Severity emoji indicators** — Prefix items with 🔴🟠🟡🔵 for visual scanning
4. **Rounded numbers** — All floating-point values rounded to 1 decimal place
5. **Timestamp footer** — Every report includes generation timestamp and version in footer
6. **Consistent ordering** — Items within same severity band sorted by ROI descending, then by file path ascending
7. **Truncation** — Long file paths truncated with `...` in narrow columns; full path available in verbose mode

---

## Performance Optimization

For large codebases (>200 files):

1. **Parallel file processing** — Process files concurrently (respect system resource limits, max 8 concurrent)
2. **Incremental caching** — Cache AST parse results keyed by file hash; re-use on re-scan if unchanged
3. **Selective analysis** — If `--category` specified, skip unrelated analyzers entirely
4. **Early termination** — Stop processing a file after N issues exceed threshold (configurable)
5. **Progress reporting** — Emit progress updates every 50 files processed so user knows system is working

---

## Tips for Better Results

### For Users
- **Exclude noise directories**: Always exclude `node_modules`, `dist`, `build`, `.git`, `__pycache__`, vendor folders
- **Exclude test files**: Test files often have intentional complexity/dead code patterns
- **Exclude generated code**: Auto-generated files (protobuf, swagger client, etc.) should not be analyzed
- **Timing**: Run after major feature completion for best baseline snapshot
- **Trend tracking**: Save reports periodically and compare with `--baseline` to measure improvement
- **Focus strategy**: Address Top 10 items first for quick wins; don't try to fix everything at once

### For Agent Implementation
- **Language-specific parsers**: Use tree-sitter or language-native parser for accurate AST; fall back to regex heuristics only as last resort
- **Ignore conventions**: Respect `.gitignore`, `.eslintignore`, and common ignore patterns automatically
- **Type-aware analysis**: For TypeScript, leverage type checker information when available (resolves re-exports accurately)
- **Git integration**: Use `git log` and `git blame` data for change frequency estimation in ROI scoring
- **Test detection**: Heuristically identify test files by filename patterns (`*.test.*`, `*.spec.*`, `__tests__/`) and handle differently

---

## Configuration File Format

Users can create `.techdebtrc.json` in project root for persistent configuration:

```json
{
  "thresholds": {
    "cyclomaticComplexity": 15,
    "functionLength": 50,
    "parameterCount": 5,
    "nestingDepth": 4,
    "fileLength": 500,
    "fanOutLimit": 10
  },
  "exclude": [
    "node_modules",
    "dist",
    ".git",
    "**/*.test.ts",
    "**/*.spec.ts",
    "**/__tests__/**"
  ],
  "include": ["**/*.ts", "**/*.tsx", "**/*.js", "**/*.jsx"],
  "severityOverrides": {
    "cyclomaticComplexity": { "warning": 10, "critical": 20 },
    "functionLength": { "warning": 40, "critical": 80 }
  },
  "report": {
    "topN": 20,
    "format": "markdown"
  }
}
```

CLI arguments always override config file values.
