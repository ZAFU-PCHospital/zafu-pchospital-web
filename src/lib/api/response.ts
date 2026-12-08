import { NextResponse } from "next/server";

import { toPublicError } from "@/lib/api/errors";
import type { PaginationMeta } from "@/types/contracts";
import type { TableGroupSummary } from "@/types/table";

export type ApiSuccess<T> = {
  success: true;
  data: T;
  meta: { requestId: string; pagination?: PaginationMeta; summary?: TableGroupSummary };
};

export type ApiFailure = {
  success: false;
  error: { code: string; message: string; fieldErrors?: unknown };
  meta: { requestId: string };
};

export function apiSuccess<T>(
  data: T,
  requestId: string,
  options: {
    status?: number;
    pagination?: PaginationMeta;
    summary?: TableGroupSummary;
    headers?: Record<string, string>;
  } = {},
) {
  return NextResponse.json<ApiSuccess<T>>(
    {
      success: true,
      data,
      meta: { requestId, pagination: options.pagination, summary: options.summary },
    },
    { status: options.status ?? 200, headers: options.headers },
  );
}

export function apiFailure(error: unknown, requestId: string) {
  const publicError = toPublicError(error);
  if (publicError.status >= 500) {
    // Error.message、cause 与堆栈首行可能含 SQL、请求内容或凭据，只记录调用位置。
    const header = error instanceof Error ? `${error.name}: ${error.message}` : "";
    const frames =
      error instanceof Error && header && error.stack?.startsWith(header)
        ? error.stack
            .slice(header.length)
            .split("\n")
            .filter((line) => /^\s+at /.test(line))
            .slice(0, 5)
        : [];
    const errorName = error instanceof Error ? error.name : "NonError";
    console.error(
      JSON.stringify({
        event: "api_error",
        requestId,
        code: publicError.code,
        status: publicError.status,
        errorName:
          /^(?:AppError|Error|TypeError|RangeError|ReferenceError|SyntaxError|URIError|EvalError|PrismaClient\w*Error)$/.test(
            errorName,
          )
            ? errorName
            : "Error",
        stack: frames.map((frame) => frame.replaceAll(process.cwd(), "<app>").trim()),
      }),
    );
  }
  return NextResponse.json<ApiFailure>(
    {
      success: false,
      error: {
        code: publicError.code,
        message: publicError.message,
        fieldErrors: publicError.fieldErrors,
      },
      meta: { requestId },
    },
    {
      status: publicError.status,
      // 失败响应同样禁止缓存，避免把成员上下文细节留在共享缓存里。
      headers: { "Cache-Control": "private, no-store" },
    },
  );
}
