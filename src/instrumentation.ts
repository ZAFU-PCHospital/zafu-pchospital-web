export async function register() {
  if (
    process.env.NEXT_RUNTIME === "nodejs" &&
    process.env.NEXT_PHASE !== "phase-production-build"
  ) {
    const { validateProductionEnv } = await import("./lib/env");
    try {
      validateProductionEnv();
    } catch (error) {
      // Next 15 会捕获 register 的拒绝并继续监听；显式退出，让 systemd 判定启动失败。
      // 校验器的消息只含变量名和固定要求，不含环境变量值。
      console.error(
        JSON.stringify({
          event: "startup_config_error",
          code: "INTERNAL_ERROR",
          message: error instanceof Error ? error.message : "启动配置校验失败",
        }),
      );
      process.exit(1);
    }
  }
}
