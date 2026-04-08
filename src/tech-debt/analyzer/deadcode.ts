import * as ts from 'typescript';
import * as fs from 'fs';
import * as path from 'path';
import { DebtItem } from '../../shared/types.js';

export interface DeadCodeOptions {
  excludePatterns?: string[];
  ignorePrefix?: string[];
  minCommentedBlockLines?: number;
  checkUnusedVariables?: boolean;
}

export interface UnusedFunction {
  name: string;
  startLine: number;
  endLine: number;
  isExported: boolean;
  isClassMethod: boolean;
  reason: 'no-reference' | 'private-method' | 'test-file';
}

export interface UnreachableBranch {
  type: 'dead-if' | 'after-return' | 'after-throw' | 'after-break' | 'infinite-loop';
  startLine: number;
  endLine: number;
  context: string;
}

export interface UnusedVariable {
  name: string;
  startLine: number;
  kind: 'let' | 'const' | 'var';
  reason: 'never-read' | 'write-only';
}

export interface CommentedBlock {
  startLine: number;
  endLine: number;
  content: string;
  codeFeatures: string[];
}

export interface DeadCodeResult {
  filePath: string;
  unusedFunctions: UnusedFunction[];
  unreachableBranches: UnreachableBranch[];
  unusedVariables: UnusedVariable[];
  commentedOutBlocks: CommentedBlock[];
  totalDebtItems: DebtItem[];
}

export interface DeadCodeAnalyzer {
  analyzeFile(filePath: string): Promise<DeadCodeResult>;
  analyzeDirectory(dirPath: string): Promise<DeadCodeResult[]>;
}

const DEFAULT_OPTIONS: Required<DeadCodeOptions> = {
  excludePatterns: [],
  ignorePrefix: ['_', 'on', 'handle'],
  minCommentedBlockLines: 5,
  checkUnusedVariables: true
};

class DeadCodeAnalyzerImpl implements DeadCodeAnalyzer {
  private options: Required<DeadCodeOptions>;

  constructor(options: DeadCodeOptions = {}) {
    this.options = { ...DEFAULT_OPTIONS, ...options };
  }

  async analyzeFile(filePath: string): Promise<DeadCodeResult> {
    if (!fs.existsSync(filePath)) {
      throw new Error(`File not found: ${filePath}`);
    }

    const content = fs.readFileSync(filePath, 'utf-8');
    const fileName = path.basename(filePath);
    const isTestFile = this.isTestFile(fileName);

    const sourceFile = ts.createSourceFile(
      filePath,
      content,
      ts.ScriptTarget.Latest,
      true
    );

    const unusedFunctions = this.detectUnusedFunctions(sourceFile, content, isTestFile);
    const unreachableBranches = this.detectUnreachableBranches(sourceFile, content);
    const unusedVariables = this.options.checkUnusedVariables
      ? this.detectUnusedVariables(sourceFile, content)
      : [];
    const commentedOutBlocks = this.detectCommentedOutBlocks(content);

    const totalDebtItems = [
      ...unusedFunctions.map(fn => this.functionToDebtItem(fn, filePath)),
      ...unreachableBranches.map(branch => this.branchToDebtItem(branch, filePath)),
      ...unusedVariables.map(variable => this.variableToDebtItem(variable, filePath)),
      ...commentedOutBlocks.map(block => this.blockToDebtItem(block, filePath))
    ];

    return {
      filePath,
      unusedFunctions,
      unreachableBranches,
      unusedVariables,
      commentedOutBlocks,
      totalDebtItems
    };
  }

  async analyzeDirectory(dirPath: string): Promise<DeadCodeResult[]> {
    if (!fs.existsSync(dirPath)) {
      throw new Error(`Directory not found: ${dirPath}`);
    }

    const results: DeadCodeResult[] = [];
    const files = this.getAllFiles(dirPath);

    for (const file of files) {
      if (this.shouldExclude(file)) continue;
      try {
        const result = await this.analyzeFile(file);
        results.push(result);
      } catch (error) {
        console.error(`Error analyzing ${file}:`, error);
      }
    }

    return results;
  }

  private isTestFile(fileName: string): boolean {
    return fileName.startsWith('test') ||
           fileName.startsWith('spec') ||
           fileName.startsWith('mock');
  }

  private shouldExclude(filePath: string): boolean {
    const fileName = path.basename(filePath);
    return this.options.excludePatterns.some(pattern =>
      this.matchGlob(pattern, fileName)
    );
  }

  private matchGlob(pattern: string, fileName: string): boolean {
    const regexPattern = pattern
      .replace(/\*/g, '.*')
      .replace(/\?/g, '.');
    const regex = new RegExp(`^${regexPattern}$`);
    return regex.test(fileName);
  }

  private getAllFiles(dirPath: string): string[] {
    const results: string[] = [];

    const walk = (currentPath: string) => {
      const entries = fs.readdirSync(currentPath, { withFileTypes: true });

      for (const entry of entries) {
        const fullPath = path.join(currentPath, entry.name);
        if (entry.isDirectory()) {
          if (entry.name !== 'node_modules' && entry.name !== 'dist') {
            walk(fullPath);
          }
        } else if (
          entry.name.endsWith('.ts') ||
          entry.name.endsWith('.tsx') ||
          entry.name.endsWith('.js') ||
          entry.name.endsWith('.jsx')
        ) {
          results.push(fullPath);
        }
      }
    };

    walk(dirPath);
    return results;
  }

  private detectUnusedFunctions(
    sourceFile: ts.SourceFile,
    _content: string,
    isTestFile: boolean
  ): UnusedFunction[] {
    const functionDefinitions: Map<string, {
      node: ts.Node;
      startLine: number;
      endLine: number;
      isExported: boolean;
      isClassMethod: boolean;
      isPrivate: boolean;
    }> = new Map();

    const functionReferences: Set<string> = new Set();

    const collectFunctionDefinitions = (node: ts.Node) => {
      if (this.isFunctionDefinition(node)) {
        const info = this.extractFunctionInfo(node, sourceFile);
        if (info && !this.shouldIgnoreFunction(info.name)) {
          functionDefinitions.set(info.name, info);
        }
      }
      ts.forEachChild(node, collectFunctionDefinitions);
    };

    const collectFunctionReferences = (node: ts.Node) => {
      if (ts.isCallExpression(node)) {
        const expr = node.expression;
        if (ts.isIdentifier(expr)) {
          functionReferences.add(expr.text);
        } else if (ts.isPropertyAccessExpression(expr)) {
          functionReferences.add(expr.name.text);
        }
      }

      if (ts.isIdentifier(node)) {
        const parent = node.parent;
        if (parent &&
            !ts.isFunctionDeclaration(parent) &&
            !ts.isVariableDeclaration(parent) &&
            !ts.isMethodDeclaration(parent) &&
            !ts.isPropertyDeclaration(parent) &&
            !ts.isParameter(parent) &&
            !ts.isPropertyAssignment(parent) &&
            !ts.isImportSpecifier(parent) &&
            !ts.isTypeReferenceNode(parent)) {
          functionReferences.add(node.text);
        }
      }

      ts.forEachChild(node, collectFunctionReferences);
    };

    collectFunctionDefinitions(sourceFile);
    collectFunctionReferences(sourceFile);

    const unusedFunctions: UnusedFunction[] = [];

    for (const [name, info] of functionDefinitions) {
      if (!functionReferences.has(name) && !info.isExported) {
        let reason: UnusedFunction['reason'] = 'no-reference';

        if (isTestFile) {
          reason = 'test-file';
        } else if (info.isPrivate && info.isClassMethod) {
          reason = 'private-method';
        }

        unusedFunctions.push({
          name,
          startLine: info.startLine,
          endLine: info.endLine,
          isExported: info.isExported,
          isClassMethod: info.isClassMethod,
          reason
        });
      }
    }

    return unusedFunctions;
  }

  private isFunctionDefinition(node: ts.Node): boolean {
    return ts.isFunctionDeclaration(node) ||
           ts.isFunctionExpression(node) ||
           ts.isArrowFunction(node) ||
           ts.isMethodDeclaration(node);
  }

  private shouldIgnoreFunction(name: string): boolean {
    return this.options.ignorePrefix.some(prefix =>
      name.startsWith(prefix)
    );
  }

  private extractFunctionInfo(
    node: ts.Node,
    sourceFile: ts.SourceFile
  ): {
    node: ts.Node;
    name: string;
    startLine: number;
    endLine: number;
    isExported: boolean;
    isClassMethod: boolean;
    isPrivate: boolean;
  } | null {
    let name = '';
    let isExported = false;
    let isClassMethod = false;
    let isPrivate = false;

    if (ts.isFunctionDeclaration(node)) {
      name = node.name?.text ?? '';
      isExported = !!(
        node.modifiers?.some(m => m.kind === ts.SyntaxKind.ExportKeyword)
      );
      isClassMethod = false;
      isPrivate = !!(
        node.modifiers?.some(m => m.kind === ts.SyntaxKind.PrivateKeyword)
      );
    } else if (ts.isVariableDeclaration(node.parent) && ts.isIdentifier(node.parent.name)) {
      name = node.parent.name.text;
      isExported = false;
      isClassMethod = false;
      isPrivate = false;

      const varStatement = node.parent.parent.parent;
      if (ts.isVariableStatement(varStatement)) {
        isExported = !!(
          varStatement.modifiers?.some(m => m.kind === ts.SyntaxKind.ExportKeyword)
        );
      }
    } else if (ts.isMethodDeclaration(node)) {
      name = node.name.getText(sourceFile);
      isExported = false;
      isClassMethod = true;
      isPrivate = !!(
        node.modifiers?.some(m =>
          m.kind === ts.SyntaxKind.PrivateKeyword ||
          m.kind === ts.SyntaxKind.ProtectedKeyword
        )
      );
    } else if ((ts.isFunctionExpression(node) || ts.isArrowFunction(node)) &&
               ts.isVariableDeclaration(node.parent) &&
               ts.isIdentifier(node.parent.name)) {
      name = node.parent.name.text;
      isExported = false;
      isClassMethod = false;
      isPrivate = false;

      const varStatement = node.parent.parent.parent;
      if (ts.isVariableStatement(varStatement)) {
        isExported = !!(
          varStatement.modifiers?.some(m => m.kind === ts.SyntaxKind.ExportKeyword)
        );
      }
    } else {
      return null;
    }

    if (!name) return null;

    const startLine = sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile)).line + 1;
    const endLine = sourceFile.getLineAndCharacterOfPosition(node.getEnd()).line + 1;

    return {
      node,
      name,
      startLine,
      endLine,
      isExported,
      isClassMethod,
      isPrivate
    };
  }

  private detectUnreachableBranches(
    sourceFile: ts.SourceFile,
    content: string
  ): UnreachableBranch[] {
    const branches: UnreachableBranch[] = [];

    const checkNode = (node: ts.Node) => {

      if (ts.isIfStatement(node)) {
        this.checkDeadIf(node, sourceFile, content, branches);
      }


      const statements = this.getStatementsFromNode(node);
      for (let i = 0; i < statements.length; i++) {
        const stmt = statements[i]!;
        const nextStmt: ts.Statement | undefined = statements[i + 1];

        if (ts.isReturnStatement(stmt) || ts.isThrowStatement(stmt)) {
          if (nextStmt) {
            const startLine = sourceFile.getLineAndCharacterOfPosition(nextStmt.getStart(sourceFile)).line + 1;
            const endLine = sourceFile.getLineAndCharacterOfPosition(nextStmt.getEnd()).line + 1;
            const context = this.getContext(content, startLine, endLine);

            branches.push({
              type: ts.isReturnStatement(stmt) ? 'after-return' : 'after-throw',
              startLine,
              endLine,
              context
            });
          }
        }

        if (ts.isBreakStatement(stmt) || ts.isContinueStatement(stmt)) {
          if (nextStmt) {
            const startLine = sourceFile.getLineAndCharacterOfPosition(nextStmt.getStart(sourceFile)).line + 1;
            const endLine = sourceFile.getLineAndCharacterOfPosition(nextStmt.getEnd()).line + 1;
            const context = this.getContext(content, startLine, endLine);

            branches.push({
              type: 'after-break',
              startLine,
              endLine,
              context
            });
          }
        }
      }

      if (ts.isWhileStatement(node) || ts.isForStatement(node) || ts.isDoStatement(node)) {
        this.checkInfiniteLoop(node, sourceFile, content, branches);
      }

      ts.forEachChild(node, checkNode);
    };

    checkNode(sourceFile);
    return branches;
  }

  private getStatementsFromNode(node: ts.Node): ts.Statement[] {
    if (ts.isBlock(node)) {
      return Array.from(node.statements);
    }
    if (ts.isSourceFile(node)) {
      return Array.from(node.statements);
    }
    if (ts.isCaseClause(node) || ts.isDefaultClause(node)) {
      return Array.from(node.statements);
    }
    return [];
  }

  private checkDeadIf(
    node: ts.IfStatement,
    sourceFile: ts.SourceFile,
    content: string,
    branches: UnreachableBranch[]
  ): void {
    const exprText = node.expression.getText(sourceFile).trim().toLowerCase();

    if (exprText === 'false' || exprText === '!true') {
      const thenStart = sourceFile.getLineAndCharacterOfPosition(
        node.thenStatement.getStart(sourceFile)
      ).line + 1;
      const thenEnd = sourceFile.getLineAndCharacterOfPosition(
        node.thenStatement.getEnd()
      ).line + 1;

      branches.push({
        type: 'dead-if',
        startLine: thenStart,
        endLine: thenEnd,
        context: this.getContext(content, thenStart, thenEnd)
      });
    }

    if (exprText === 'true' || exprText === '!false') {
      if (node.elseStatement) {
        const elseStart = sourceFile.getLineAndCharacterOfPosition(
          node.elseStatement.getStart(sourceFile)
        ).line + 1;
        const elseEnd = sourceFile.getLineAndCharacterOfPosition(
          node.elseStatement.getEnd()
        ).line + 1;

        branches.push({
          type: 'dead-if',
          startLine: elseStart,
          endLine: elseEnd,
          context: this.getContext(content, elseStart, elseEnd)
        });
      }
    }
  }

  private checkInfiniteLoop(
    node: ts.WhileStatement | ts.ForStatement | ts.DoStatement,
    sourceFile: ts.SourceFile,
    content: string,
    branches: UnreachableBranch[]
  ): void {
    let isInfiniteLoop = false;

    if (ts.isWhileStatement(node)) {
      const exprText = node.expression.getText(sourceFile).trim().toLowerCase();
      isInfiniteLoop = exprText === 'true';
    } else if (ts.isForStatement(node)) {
      isInfiniteLoop = node.condition === undefined;
    } else if (ts.isDoStatement(node)) {
      const exprText = node.expression.getText(sourceFile).trim().toLowerCase();
      isInfiniteLoop = exprText === 'true';
    }

    if (isInfiniteLoop) {
      const loopStart = sourceFile.getLineAndCharacterOfPosition(
        node.getStart(sourceFile)
      ).line + 1;
      const loopEnd = sourceFile.getLineAndCharacterOfPosition(
        node.getEnd()
      ).line + 1;

      branches.push({
        type: 'infinite-loop',
        startLine: loopStart,
        endLine: loopEnd,
        context: this.getContext(content, loopStart, loopEnd)
      });
    }
  }

  private detectUnusedVariables(
    sourceFile: ts.SourceFile,
    _content: string
  ): UnusedVariable[] {
    const variableDeclarations: Map<string, {
      node: ts.VariableDeclaration;
      startLine: number;
      kind: 'let' | 'const' | 'var';
      isRead: boolean;
      isWritten: boolean;
    }> = new Map();

    const collectDeclarations = (node: ts.Node) => {
      if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name)) {
        const varName = node.name.text;

        if (varName.startsWith('_')) return;

        let kind: 'let' | 'const' | 'var' = 'const';

        const varDeclList = node.parent;
        if (ts.isVariableDeclarationList(varDeclList)) {
          if ((varDeclList.flags & ts.NodeFlags.Let) !== 0) kind = 'let';
          else if ((varDeclList.flags & ts.NodeFlags.Const) === 0) kind = 'var';
        }

        const startLine = sourceFile.getLineAndCharacterOfPosition(
          node.name.getStart(sourceFile)
        ).line + 1;

        variableDeclarations.set(varName, {
          node,
          startLine,
          kind,
          isRead: false,
          isWritten: false
        });
      }

      ts.forEachChild(node, collectDeclarations);
    };

    const analyzeUsages = (node: ts.Node) => {
      if (ts.isIdentifier(node)) {
        const varName = node.text;
        const varInfo = variableDeclarations.get(varName);

        if (varInfo && varInfo.node !== node.parent) {
          const parent = node.parent;

          if (ts.isBinaryExpression(parent)) {
            if (parent.left === node) {
              varInfo.isWritten = true;
            } else if (parent.right === node) {
              varInfo.isRead = true;
            }
          } else if (ts.isPostfixUnaryExpression(parent) ||
                     ts.isPrefixUnaryExpression(parent)) {
            varInfo.isWritten = true;
            varInfo.isRead = true;
          } else if (ts.isVariableDeclaration(parent)) {
            varInfo.isWritten = true;
          } else if (ts.isForInStatement(parent) || ts.isForOfStatement(parent)) {
            // Skip - iterator variable
          } else if (ts.isImportSpecifier(parent) || ts.isImportClause(parent)) {
            // Skip - import declaration
          } else {
            varInfo.isRead = true;
          }
        }
      }

      ts.forEachChild(node, analyzeUsages);
    };

    collectDeclarations(sourceFile);
    analyzeUsages(sourceFile);

    const unusedVars: UnusedVariable[] = [];

    for (const [name, info] of variableDeclarations) {
      const isExported = this.isVariableExported(info.node);

      if (!isExported && !info.isRead) {
        const reason: UnusedVariable['reason'] = info.isWritten ? 'write-only' : 'never-read';

        unusedVars.push({
          name,
          startLine: info.startLine,
          kind: info.kind,
          reason
        });
      }
    }

    return unusedVars;
  }

  private isVariableExported(node: ts.VariableDeclaration): boolean {
    let current: ts.Node = node;

    while (current) {
      if (ts.isVariableStatement(current)) {
        return !!(
          current.modifiers?.some(m => m.kind === ts.SyntaxKind.ExportKeyword)
        );
      }
      current = current.parent;
    }

    return false;
  }

  private detectCommentedOutBlocks(content: string): CommentedBlock[] {
    const lines = content.split('\n');
    const blocks: CommentedBlock[] = [];
    const minLines = this.options.minCommentedBlockLines;

    const CODE_KEYWORDS = [
      'function', 'const', 'let', 'var', 'return', 'if', 'else', 'for', 'while',
      'import', 'export', 'class', 'interface', 'type', 'new', 'await', 'async',
      '=>', '{', '}', '(', ')', '[', ']', ';', '=', '+', '-', '*', '/', '%',
      '===', '!==', '==', '!=', '<', '>', '<=', '>=', '&&', '||', '!', '?',
      '.', ',', ':', 'switch', 'case', 'break', 'continue', 'try', 'catch',
      'finally', 'throw', 'typeof', 'instanceof'
    ];

    let blockStart = -1;
    let currentBlockLines: string[] = [];
    let codeFeatureCount = 0;

    for (let i = 0; i < lines.length; i++) {
      const line: string = lines[i] ?? '';
      const trimmedLine = line.trim();

      const isSingleLineComment = trimmedLine.startsWith('//');
      const isBlockCommentStart = trimmedLine.startsWith('/*');
      const isBlockCommentEnd = trimmedLine.endsWith('*/');

      if (isSingleLineComment || isBlockCommentStart || isBlockCommentEnd) {
        if (blockStart === -1) {
          blockStart = i + 1;
          currentBlockLines = [];
          codeFeatureCount = 0;
        }

        const commentContent = isSingleLineComment
          ? trimmedLine.substring(2).trim()
          : isBlockCommentStart
            ? trimmedLine.substring(2, trimmedLine.endsWith('*/') ? trimmedLine.length - 2 : undefined).trim()
            : trimmedLine.substring(0, trimmedLine.length - 2).trim();

        currentBlockLines.push(commentContent);

        const features = this.extractCodeFeatures(commentContent, CODE_KEYWORDS);
        codeFeatureCount += features.length;

        const nextLine = i + 1 < lines.length ? (lines[i + 1] ?? '').trim() : '';
        const isNextLineComment = nextLine.startsWith('//') ||
                                  nextLine.startsWith('/*') ||
                                  nextLine.endsWith('*/');

        if (!isNextLineComment || i === lines.length - 1) {
          const blockLength = currentBlockLines.length;

          if (blockLength >= minLines && codeFeatureCount > blockLength) {
            const allContent = currentBlockLines.join('\n');
            const allFeatures = this.extractCodeFeatures(allContent, CODE_KEYWORDS);

            if (allFeatures.length >= Math.ceil(blockLength * 0.6)) {
              blocks.push({
                startLine: blockStart,
                endLine: i + 1,
                content: allContent,
                codeFeatures: [...new Set(allFeatures)]
              });
            }
          }

          blockStart = -1;
          currentBlockLines = [];
          codeFeatureCount = 0;
        }
      } else {
        if (blockStart !== -1) {
          blockStart = -1;
          currentBlockLines = [];
          codeFeatureCount = 0;
        }
      }
    }

    return blocks;
  }

  private extractCodeFeatures(text: string, keywords: string[]): string[] {
    const found: string[] = [];

    for (const keyword of keywords) {
      if (text.includes(keyword)) {
        found.push(keyword);
      }
    }

    return found;
  }

  private getContext(content: string, startLine: number, endLine: number): string {
    const lines = content.split('\n');
    const contextLines = lines.slice(Math.max(0, startLine - 1), endLine);
    return contextLines.join('\n').trim();
  }

  private functionToDebtItem(fn: UnusedFunction, filePath: string): DebtItem {
    const severityMap: Record<UnusedFunction['reason'], DebtItem['severity']> = {
      'no-reference': 'medium',
      'private-method': 'low',
      'test-file': 'low'
    };

    return {
      id: `deadcode-function-${fn.name}-${fn.startLine}`,
      type: 'maintainability',
      file: filePath,
      line: fn.startLine,
      description: `未使用的函数/方法 "${fn.name}" (${fn.reason})`,
      severity: severityMap[fn.reason],
      metrics: {
        cyclomatic: 1,
        linesOfCode: fn.endLine - fn.startLine + 1,
        paramsCount: 0,
        nestingDepth: 0
      }
    };
  }

  private branchToDebtItem(branch: UnreachableBranch, filePath: string): DebtItem {
    const severityMap: Record<UnreachableBranch['type'], DebtItem['severity']> = {
      'dead-if': 'medium',
      'after-return': 'low',
      'after-throw': 'low',
      'after-break': 'medium',
      'infinite-loop': 'high'
    };

    return {
      id: `deadcode-branch-${branch.type}-${branch.startLine}`,
      type: 'bug-risk',
      file: filePath,
      line: branch.startLine,
      description: `不可达代码分支 (${branch.type})`,
      severity: severityMap[branch.type],
      metrics: {
        cyclomatic: 1,
        linesOfCode: branch.endLine - branch.startLine + 1,
        paramsCount: 0,
        nestingDepth: 0
      }
    };
  }

  private variableToDebtItem(variable: UnusedVariable, filePath: string): DebtItem {
    const severity: DebtItem['severity'] = variable.reason === 'write-only' ? 'low' : 'medium';

    return {
      id: `deadcode-variable-${variable.name}-${variable.startLine}`,
      type: 'maintainability',
      file: filePath,
      line: variable.startLine,
      description: `未使用的变量 "${variable.name}" (${variable.reason}, ${variable.kind})`,
      severity,
      metrics: {
        cyclomatic: 1,
        linesOfCode: 1,
        paramsCount: 0,
        nestingDepth: 0
      }
    };
  }

  private blockToDebtItem(block: CommentedBlock, filePath: string): DebtItem {
    return {
      id: `deadcode-commented-block-${block.startLine}`,
      type: 'maintainability',
      file: filePath,
      line: block.startLine,
      description: `注释掉的代码块 (${block.endLine - block.startLine + 1} 行)`,
      severity: 'low',
      metrics: {
        cyclomatic: 1,
        linesOfCode: block.endLine - block.startLine + 1,
        paramsCount: 0,
        nestingDepth: 0
      }
    };
  }
}

/**
 * 创建死代码分析器实例
 *
 * 基于 TypeScript Compiler API 进行 AST 分析，检测源代码中的四类死代码：
 * 未使用的函数/方法、不可达代码分支（如 if(false) 后的块）、未使用的变量、
 * 注释掉的代码块。是 Tech Debt 分析管线的第三个核心分析器。
 *
 * @param options - 可选配置项
 * @param options.excludePatterns - 排除的文件 glob 模式列表
 * @param options.ignorePrefix - 忽略的函数名前缀列表，默认 ['_', 'on', 'handle']
 * @param options.minCommentedBlockLines - 注释代码块最小行数阈值，默认 5 行
 * @param options.checkUnusedVariables - 是否检测未使用变量，默认 true
 * @returns 死代码分析器实例，提供 analyzeFile 和 analyzeDirectory 方法
 * @example
 * ```ts
 * const analyzer = createDeadCodeAnalyzer({
 *   ignorePrefix: ['_', 'test', 'mock'],
 *   minCommentedBlockLines: 10,
 * });
 *
 * // 分析单个文件
 * const result = await analyzer.analyzeFile('src/utils/legacy.ts');
 * console.log(result.unusedFunctions); // 未使用的函数列表
 * console.log(result.unreachableBranches); // 不可达分支列表
 * console.log(result.totalDebtItems); // 所有债务项汇总
 *
 * // 分析整个目录
 * const results = await analyzer.analyzeDirectory('./src');
 * ```
 */
export function createDeadCodeAnalyzer(options?: DeadCodeOptions): DeadCodeAnalyzer {
  return new DeadCodeAnalyzerImpl(options);
}
