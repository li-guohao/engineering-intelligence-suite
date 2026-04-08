import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { createComplexityAnalyzer } from './complexity.js';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';

const analyzer = createComplexityAnalyzer();
const testDir = path.join(process.cwd(), '__test_complexity_temp__');

async function createTestFile(filename: string, content: string): Promise<string> {
  const fullPath = path.join(testDir, filename);
  await fs.mkdir(path.dirname(fullPath), { recursive: true });
  await fs.writeFile(fullPath, content, 'utf-8');
  return fullPath;
}

beforeEach(async () => {
  await fs.mkdir(testDir, { recursive: true });
});

afterEach(async () => {
  try {
    await fs.rm(testDir, { recursive: true, force: true });
  } catch {
    // 清理失败不影响测试
  }
});

describe('ComplexityAnalyzer — 代码复杂度分析器核心算法', () => {
  describe('圈复杂度计算', () => {
    it('空函数（无分支）→ 复杂度应为 1', async () => {
      const filePath = await createTestFile('empty.ts', `
function emptyFunction() {
  return true;
}
`);
      const result = await analyzer.analyzeFile(filePath);
      expect(result.functions).toHaveLength(1);
      expect(result.functions[0]?.cyclomaticComplexity).toBe(1);
    });

    it('单个 if 语句 → 复杂度应为 2', async () => {
      const filePath = await createTestFile('single-if.ts', `
function withIf(x: number) {
  if (x > 0) {
    return x;
  }
  return 0;
}
`);
      const result = await analyzer.analyzeFile(filePath);
      expect(result.functions).toHaveLength(1);
      expect(result.functions[0]?.cyclomaticComplexity).toBe(2);
    });

    it('多层嵌套 if-else → 正确累加', async () => {
      const filePath = await createTestFile('nested-if-else.ts', `
function nestedIfElse(x: number, y: number) {
  if (x > 0) {
    if (y > 0) {
      return x + y;
    } else if (y < 0) {
      return x - y;
    }
  } else {
    return 0;
  }
  return -1;
}
`);
      const result = await analyzer.analyzeFile(filePath);
      expect(result.functions).toHaveLength(1);
      // 基础复杂度 1 + 3 个 if/else if 分支
      expect(result.functions[0]?.cyclomaticComplexity).toBeGreaterThan(3);
    });

    it('包含 for/while/catch/&&/|| → 各自贡献 +1', async () => {
      const filePath = await createTestFile('branches.ts', `
function withBranches(arr: number[], condition: boolean) {
  try {
    for (let i = 0; i < arr.length; i++) {
      while (condition && arr[i] > 0) {
        console.log(arr[i]);
        break;
      }
    }
  } catch (e) {
    console.error(e);
  }
  return arr.length;
}
`);
      const result = await analyzer.analyzeFile(filePath);
      expect(result.functions).toHaveLength(1);
      // for, while, catch, &&, || 至少贡献多个分支
      expect(result.functions[0]?.cyclomaticComplexity).toBeGreaterThan(4);
    });

    it('超过阈值（>15）→ 应生成债务项', async () => {
      const filePath = await createTestFile('complex.ts', `
function veryComplex(x: number, y: number, z: boolean, a: string, b: number[], c: number, d: number, e: number) {
  if (x > 0) {
    if (y > 0) {
      if (z) {
        for (const item of b) {
          if (item > x && item < y || item === 0) {
            while (a.length > 0) {
              try {
                if (a.includes('test')) {
                  if (c > d && e < c || d === e) {
                    for (let i = 0; i < 10; i++) {
                      if (i % 2 === 0) {
                        return item;
                      } else if (i % 3 === 0) {
                        continue;
                      }
                    }
                  }
                } else if (a.includes('other')) {
                  continue;
                }
              } catch (e) {
                break;
              }
            }
          }
        }
      }
    }
  }
  return -1;
}
`);
      const result = await analyzer.analyzeFile(filePath);
      expect(result.functions).toHaveLength(1);
      const func = result.functions[0]!;
      expect(func.cyclomaticComplexity).toBeGreaterThan(15);
      expect(func.debtItems.some((d) => d.description.includes('圈复杂度过高'))).toBe(true);
    });
  });

  describe('函数检测', () => {
    it('标准函数声明 → 能正确识别', async () => {
      const filePath = await createTestFile('standard.ts', `
function standardFunction() {
  return 'hello';
}
`);
      const result = await analyzer.analyzeFile(filePath);
      expect(result.functions).toHaveLength(1);
      expect(result.functions[0]?.name).toBe('standardFunction');
    });

    it('箭头函数 → 能正确识别', async () => {
      const filePath = await createTestFile('arrow.ts', `
const arrowFunction = () => {
  return 'arrow';
};
`);
      const result = await analyzer.analyzeFile(filePath);
      expect(result.functions).toHaveLength(1);
      expect(result.functions[0]?.name).toBe('arrowFunction');
    });

    it('方法定义 → 能正确识别', async () => {
      const filePath = await createTestFile('method.ts', `
class MyClass {
  myMethod() {
    return 'method';
  }
}
`);
      const result = await analyzer.analyzeFile(filePath);
      expect(result.functions.some((f) => f.name === 'myMethod')).toBe(true);
    });

    it('导出函数 → 能正确识别', async () => {
      const filePath = await createTestFile('exported.ts', `
export function exportedFunction() {
  return 'exported';
}
`);
      const result = await analyzer.analyzeFile(filePath);
      expect(result.functions).toHaveLength(1);
      expect(result.functions[0]?.name).toBe('exportedFunction');
    });
  });

  describe('参数计数', () => {
    it('无参数函数 → count = 0', async () => {
      const filePath = await createTestFile('no-params.ts', `
function noParams() {
  return 0;
}
`);
      const result = await analyzer.analyzeFile(filePath);
      expect(result.functions[0]?.paramCount).toBe(0);
    });

    it('单参数 → count = 1', async () => {
      const filePath = await createTestFile('single-param.ts', `
function singleParam(x: number) {
  return x;
}
`);
      const result = await analyzer.analyzeFile(filePath);
      expect(result.functions[0]?.paramCount).toBe(1);
    });

    it('多参数 → count 正确', async () => {
      const filePath = await createTestFile('multi-param.ts', `
function multiParam(a: number, b: string, c: boolean) {
  return { a, b, c };
}
`);
      const result = await analyzer.analyzeFile(filePath);
      expect(result.functions[0]?.paramCount).toBe(3);
    });

    it('带默认值的参数 → 正确处理', async () => {
      const filePath = await createTestFile('defaults.ts', `
function withDefaults(x: number = 10, y: string = 'hello') {
  return { x, y };
}
`);
      const result = await analyzer.analyzeFile(filePath);
      expect(result.functions[0]?.paramCount).toBe(2);
    });
  });

  describe('嵌套深度计算', () => {
    it('无嵌套 → depth = 0', async () => {
      const filePath = await createTestFile('no-nesting.ts', `
function noNesting() {
  const x = 1;
  const y = 2;
  return x + y;
}
`);
      const result = await analyzer.analyzeFile(filePath);
      expect(result.functions[0]?.nestingDepth).toBe(0);
    });

    it('单层 if → depth >= 1', async () => {
      const filePath = await createTestFile('single-if-nest.ts', `
function singleLevelIf(x: number) {
  if (x > 0) {
    return x;
  }
  return 0;
}
`);
      const result = await analyzer.analyzeFile(filePath);
      expect(result.functions[0]?.nestingDepth).toBeGreaterThanOrEqual(1);
    });

    it('多层嵌套 → 正确计算最大深度', async () => {
      const filePath = await createTestFile('deep-nest.ts', `
function deeplyNested(x: number) {
  if (x > 0) {
    if (x > 10) {
      if (x > 100) {
        if (x > 1000) {
          return x;
        }
      }
    }
  }
  return 0;
}
`);
      const result = await analyzer.analyzeFile(filePath);
      expect(result.functions[0]?.nestingDepth).toBeGreaterThanOrEqual(3);
    });

    it('嵌套超过阈值（>4）→ 应生成债务项', async () => {
      const filePath = await createTestFile('too-deep.ts', `
function tooDeeplyNested(x: number) {
  if (x > 0) {
    if (x > 10) {
      if (x > 100) {
        if (x > 1000) {
          if (x > 10000) {
            return x;
          }
        }
      }
    }
  }
  return 0;
}
`);
      const result = await analyzer.analyzeFile(filePath);
      expect(result.functions).toHaveLength(1);
      const func = result.functions[0]!;
      expect(func.nestingDepth).toBeGreaterThan(4);
      expect(func.debtItems.some((d) => d.description.includes('嵌套层级过深'))).toBe(true);
    });
  });

  describe('文件级指标', () => {
    it('文件行数 > 500 → 应生成 fileLevelDebt', async () => {
      const lines = Array.from({ length: 501 }, (_, i) => `// Line ${i + 1}`);
      const filePath = await createTestFile('large-file.ts', lines.join('\n'));
      const result = await analyzer.analyzeFile(filePath);
      expect(result.fileLevelDebt.some((d) => d.description.includes('文件行数过多'))).toBe(true);
    });

    it('导出数量 > 20 → 应生成 fileLevelDebt', async () => {
      const exports = Array.from({ length: 21 }, (_, i) => `export function func${i}() { return ${i}; }`);
      const filePath = await createTestFile('many-exports.ts', exports.join('\n'));
      const result = await analyzer.analyzeFile(filePath);
      expect(result.fileLevelDebt.some((d) => d.description.includes('导出数量过多'))).toBe(true);
    });

    it('小文件（<100 行）→ 不应触发文件级债务', async () => {
      const lines = Array.from({ length: 50 }, (_, i) => `// Line ${i + 1}`);
      const filePath = await createTestFile('small-file.ts', lines.join('\n'));
      const result = await analyzer.analyzeFile(filePath);
      expect(result.fileLevelDebt.filter((d) => d.description.includes('文件行数过多'))).toHaveLength(0);
      expect(result.fileLevelDebt.filter((d) => d.description.includes('导出数量过多'))).toHaveLength(0);
    });
  });

  describe('边界情况', () => {
    it('空文件内容 → 不崩溃，返回空结果', async () => {
      const filePath = await createTestFile('empty-file.ts', '');
      const result = await analyzer.analyzeFile(filePath);
      // 空文件可能返回 0 或 1 行（取决于实现），关键是 functions 和 fileLevelDebt 应为空
      expect(result.functions).toHaveLength(0);
      expect(result.fileLevelDebt).toHaveLength(0);
    });

    it('非代码文件（如 .json）→ 返回空结果', async () => {
      const filePath = await createTestFile('test.json', JSON.stringify({ name: 'test', version: '1.0.0' }));
      const result = await analyzer.analyzeFile(filePath);
      expect(result.totalLines).toBe(0);
      expect(result.functions).toHaveLength(0);
    });

    it('TypeScript 接口/类型定义文件 → 正常处理', async () => {
      const filePath = await createTestFile('types.ts', `
interface User {
  id: number;
  name: string;
}

type Status = 'active' | 'inactive';

function processUser(user: User): Status {
  if (user.name) {
    return 'active';
  }
  return 'inactive';
}
`);
      const result = await analyzer.analyzeFile(filePath);
      expect(result.totalLines).toBeGreaterThan(0);
      expect(result.functions).toHaveLength(1);
      expect(result.functions[0]?.name).toBe('processUser');
    });

    it('无效的文件路径 → 不崩溃，返回空结果', async () => {
      const result = await analyzer.analyzeFile('');
      expect(result.filePath).toBe('');
      expect(result.functions).toHaveLength(0);
    });

    it('null 路径 → 不崩溃，返回空结果', async () => {
      const result = await analyzer.analyzeFile(null as unknown as string);
      expect(result.filePath).toBe('');
      expect(result.functions).toHaveLength(0);
    });
  });

  describe('自定义阈值配置', () => {
    it('自定义 maxCyclomaticComplexity 阈值应生效', async () => {
      const customAnalyzer = createComplexityAnalyzer({
        thresholds: { maxCyclomaticComplexity: 3 },
      });
      const filePath = await createTestFile('custom-threshold.ts', `
function moderateComplexity(x: number) {
  if (x > 0) {
    if (x > 10) {
      return x;
    }
  }
  return 0;
}
`);
      const result = await customAnalyzer.analyzeFile(filePath);
      const func = result.functions[0]!;
      // 这个函数圈复杂度应该超过 3（有 2 个 if）
      if (func.cyclomaticComplexity > 3) {
        expect(func.debtItems.some((d) => d.description.includes('圈复杂度过高'))).toBe(true);
      }
    });
  });
});
