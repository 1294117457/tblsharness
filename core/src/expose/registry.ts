import type { OperationName, OperationSpec } from '../protocol/operations.js';
import { OPERATIONS } from '../protocol/operations.js';

export type OperationHandler<TCtx = unknown, TInput = unknown, TOutput = unknown> = (
  input: TInput,
  ctx: TCtx,
) => Promise<TOutput> | TOutput;

/**
 * 服务端操作绑定路由器 —— 把 `protocol/operations.ts` 中声明的操作绑定到具体 Service 处理函数，
 * 供 HTTP 路由分发与契约完整性测试共同消费。
 */
export class OperationRouter<TCtx = unknown> {
  private readonly handlers = new Map<OperationName, OperationHandler<TCtx, unknown, unknown>>();

  bind<TInput = Record<string, unknown>, TOutput = unknown>(
    name: OperationName,
    handler: OperationHandler<TCtx, TInput, TOutput>,
  ): this {
    this.handlers.set(name, handler as OperationHandler<TCtx, unknown, unknown>);
    return this;
  }

  has(name: OperationName): boolean {
    return this.handlers.has(name);
  }

  boundNames(): OperationName[] {
    return [...this.handlers.keys()];
  }

  matchHttp(
    method: string,
    pathname: string,
  ): { spec: OperationSpec; handler: OperationHandler<TCtx, unknown, unknown> } | undefined {
    const verb = method.toUpperCase();
    for (const [name, handler] of this.handlers) {
      const spec = OPERATIONS[name];
      if (!spec.expose.http) continue;
      if (spec.method === verb && spec.path === pathname) {
        return { spec, handler };
      }
    }
    return undefined;
  }
}
