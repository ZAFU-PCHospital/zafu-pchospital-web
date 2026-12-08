import type { ReactNode } from "react";

import { SessionMonitor } from "@/components/auth/SessionMonitor";

/**
 * `/account/**` 账号步骤页的会话跟随。
 *
 * 这些页面登录后仍可能被门禁拦下或会话到期，客户端跟随负责按服务端给的门禁落点
 * 整页跳转；放在持久 layout 里切页不重建，公开页则完全不再下载这段脚本。
 */
export default function AccountLayout({ children }: { children: ReactNode }) {
  return (
    <>
      <SessionMonitor />
      {children}
    </>
  );
}
