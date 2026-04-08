# Tech Debt Analyzer

## Description
AI-powered technical debt scanner that identifies, quantifies, and prioritizes code quality issues across your codebase. Provides actionable insights with ROI-based prioritization to help teams make data-driven remediation decisions.

## Capabilities

### Code Complexity Analysis
- **Cyclomatic Complexity Detection**: Flag functions with complexity > 15 (default threshold)
- **Long Function Identification**: Detect functions exceeding 50 lines of logic
- **Deep Nesting Scanner**: Find code blocks with nesting depth > 4 levels
- **Parameter Bloat Detection**: Identify functions with > 5 parameters (suggest extraction)
- **File Size Monitoring**: Alert on files exceeding 500 lines (suggest splitting)

### Dependency Analysis
- **Circular Dependency Detection**: DFS-based cycle detection in import/require graphs
- **Dead Import Finder**: Identify imported symbols that are never referenced
- **Coupling Metrics**: Calculate Fan-In / Fan-Out for each module to spot high-coupling hotspots
- **Module Dependency Graph**: Build complete dependency map for architectural insight
- **Stability Analysis**: Identify unstable modules (high Fan-In + high Fan-Out)

### Dead Code Detection
- **Unused Function Scanner**: Cross-reference definitions with call sites via symbol table
- **Unreachable Branch Detector**: Find code paths that can never execute (after return/throw)
- **Unused Variable Hunter**: Identify declared but never read variables
- **Commented-Out Code Block Finder**: Detect large blocks of commented-out production code
- **Dead Export Identifier**: Spot exported functions/methods with zero external consumers

### ROI-Based Prioritization
- **Impact Scoring**: Weight by frequency of change, team exposure, and bug correlation
- **Cost Estimation**: Estimate remediation effort based on LOC, complexity, and coupling
- **ROI Calculation**: `ROI = Impact / Cost` — sort descending for maximum value delivery
- **Quick Win Identification**: Highlight low-cost, high-impact items for immediate action

### Health Reporting
- **Overall Health Score**: 0-100 scale reflecting aggregate codebase health
- **Category Breakdown**: Separate scores for complexity, dependencies, dead code
- **Trend Comparison**: Support baseline comparison for tracking improvement over time
- **Executive Summary**: High-level overview suitable for stakeholder communication
- **Actionable Recommendations**: Pattern-specific suggestions based on detected issues

## When to Use

| Scenario | Rationale |
|----------|-----------|
| Before refactoring | Identify highest-ROI targets to maximize engineering effort |
| During code review | Catch accumulating debt early before it compounds |
| Sprint planning | Allocate dedicated tech debt reduction capacity |
| New developer onboarding | Surface risk areas and architectural pain points |
| Pre-release QA | Ensure no critical debt slips into production |
| Architecture review | Validate module boundaries and coupling patterns |

## How to Use

### Basic Scan
```
/tech-debt scan [path]
```
Perform a quick scan of the specified directory. Defaults to current working directory.
Outputs a summary table with top debt items and overall health score.

### Full Report
```
/tech-debt report [path] --top 30 --format markdown
```
Generate a comprehensive technical debt report including:
- Executive summary with health score
- Category-wise breakdown (complexity / dependencies / dead code)
- Top N prioritized items with ROI scores
- File-level heat map
- Actionable recommendations

### Quick Assessment
```
/tech-debt health [path]
```
Get a concise health score summary with key metrics. Ideal for CI/CD pipeline integration.

### Targeted Analysis
```
/tech-debt analyze [path] --category complexity --threshold complexity=10
```
Run a specific analyzer category with custom thresholds.

## Output

### Report Structure
```
┌─────────────────────────────────────────────┐
│  📊 Tech Debt Report                        │
│  Project: <project-name>                    │
│  Generated: <timestamp>                     │
│  Version: 0.1.0                             │
├─────────────────────────────────────────────┤
│  Overall Health Score: XX.X / 100           │
│                                             │
│  Category Scores:                           │
│    • Complexity:   XX.X / 100               │
│    • Dependencies: XX.X / 100               │
│    • Dead Code:    XX.X / 100               │
│                                             │
│  🔴 Critical: N items                       │
│  🟠 Warning:  N items                       │
│  🟡 Info:     N items                       │
│                                             │
│  ── Top Priority Items ──                   │
│  | Rank | File          | Issue      | ROI  │
│  |------|---------------|------------|------|
│  | 1    | src/foo.ts    | High CC    | 9.2  │
│  ...                                         │
│                                             │
│  ── Recommendations ──                      │
│  1. ...                                     │
└─────────────────────────────────────────────┘
```

### Severity Indicators
| Indicator | Meaning | ROI Range |
|-----------|---------|-----------|
| 🔴 Critical | Immediate attention required | ROI > 8.0 |
| 🟠 Warning | Should address this sprint | ROI 5.0 - 8.0 |
| 🟡 Info | Plan for next quarter | ROI 2.0 - 5.0 |
| 🔵 Low | Nice to have improvement | ROI < 2.0 |

## Parameters

| Parameter | Type | Default | Description |
|-----------|------|---------|-------------|
| `path` | string | `.` | Directory or file path to scan |
| `--top` | number | `20` | Number of top-priority items to display |
| `--format` | string | `markdown` | Output format: `markdown` or `json` |
| `--category` | string | `all` | Analyzer category: `complexity`, `dependencies`, `dead-code`, or `all` |
| `--thresholds` | object | defaults | Custom threshold overrides (JSON or key=value pairs) |
| `--exclude` | string[] | `['node_modules', 'dist', '.git', '**/*.test.*', '**/*.spec.*']` | Glob patterns to exclude from scan |
| `--include` | string[] | source file extensions | Glob patterns to include (overrides defaults) |
| `--baseline` | string | none | Path to previous report for trend comparison |
| `--verbose` | boolean | `false` | Include detailed metrics for each item |

### Threshold Overrides
```
--thresholds complexity=12,functionLength=40,nestingDepth=3
```

## Examples

```bash
# Scan current directory with default settings
/tech-debt scan

# Generate full report for src/, top 50 items, JSON output
/tech-debt report ./src --top 50 --format json

# Quick health check
/tech-debt health

# Analyze only complexity issues with stricter thresholds
/tech-debt analyze ./lib --category complexity --thresholds complexity=10

# Compare against last month's baseline
/tech-debt report . --baseline ./reports/baseline-2024-01.json

# Verbose mode with all details
/tech-debt report ./src --top 10 --verbose
```

## Integration

Compatible with the following AI coding assistants:

| Platform | Compatibility | Notes |
|----------|---------------|-------|
| Claude Code | ✅ Primary | Native skill support |
| Cursor | ✅ Full | `.cursorrules` integration |
| OpenClaw | ✅ Full | Skill protocol compliant |
| Codex CLI | ✅ Full | Instruction-based |
| Gemini CLI | ✅ Full | Custom instruction support |
| Windsurf | ⚠️ Partial | Via custom commands |
| GitHub Copilot | ⚠️ Partial | Via workspace instructions |

## Architecture

```
┌──────────────────────────────────────────────────────┐
│                   Tech Debt Analyzer                  │
├─────────────┬─────────────┬──────────────────────────┤
│ Complexity  │ Dependency  │    Dead Code             │
│  Analyzer   │  Analyzer   │     Analyzer             │
├─────────────┼─────────────┼──────────────────────────┤
│ • CC Metric │ • Import    │ • Symbol Table           │
│ • Func Len  │   Graph     │ • Call Graph             │
│ • Nesting   │ • DFS Cycle │ • Reachability           │
│ • Params    │   Detection │ • Usage Analysis         │
│ • File Size │ • Fan-In/Out│ • Comment Blocks         │
└─────────────┴─────────────┴──────────────────────────┘
                         │
                 ┌───────▼────────┐
                 │  ROI Engine    │
                 │  Impact / Cost │
                 └───────┬────────┘
                         │
                 ┌───────▼────────┐
                 │  Report        │
                 │  Generator     │
                 └────────────────┘
```

## Version
**0.1.0** — Initial release

## Changelog
- `0.1.0`: Core analyzers (complexity, dependencies, dead code), ROI scoring, Markdown/JSON reporting
