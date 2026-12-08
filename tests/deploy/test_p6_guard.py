"""部署脚本 P6（服务器端依赖安装）防 OOM 的静态守护（2026-12-08 事故后）。"""
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]


class P6MemoryGuardTests(unittest.TestCase):
    def setUp(self):
        self.script = (ROOT / "tools/deploy/deploy-prod.sh").read_text(encoding="utf-8")
        self.notify = (ROOT / "tools/deploy/notify-result.sh").read_text(encoding="utf-8")

    def test_p6_stops_service_and_restores_old_version_on_failure(self):
        # 旧 Next + MySQL 同时运行时安装依赖会压死 1.6GB 主机；P6 必须先停应用，
        # 并用 trap 保证任何失败都会把旧版本拉回来。
        self.assertIn("systemctl stop zafu-pchospital-web", self.script)
        self.assertIn("trap restore_service EXIT", self.script)
        self.assertIn("restore_service", self.script)

    def test_p6_caps_node_memory(self):
        self.assertIn("NODE_OPTIONS=\"--max-old-space-size=256\"", self.script)
        # 应用已停，省出的内存主要留给 install/generate；不再用会绕过测试 shim 的包装命令。
        self.assertIn("pnpm install --frozen-lockfile --reporter=append-only", self.script)
        self.assertIn("pnpm db:generate", self.script)

    def test_notify_prefers_python3(self):
        # 事故中部署通知因本机只有 python3、脚本却调用 python 而失败。
        self.assertIn("command -v python3", self.notify)
        self.assertIn("NOTIFY_PYTHON=python3", self.notify)


if __name__ == "__main__":
    unittest.main()
