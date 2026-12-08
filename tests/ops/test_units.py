"""systemd unit 模板的静态校验（不安装、不启动任何服务）。"""
import re
import shutil
import subprocess
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
SYSTEMD_ANALYZE = shutil.which("systemd-analyze")


def read(relative):
    return (ROOT / relative).read_text(encoding="utf-8")


def calendar_of(relative):
    match = re.search(r"^OnCalendar=(.+)$", read(relative), re.MULTILINE)
    assert match, f"{relative} 缺少 OnCalendar"
    return match.group(1).strip()


class UnitWiringTests(unittest.TestCase):
    def test_failure_units_route_to_alert_template(self):
        for relative in (
            "tools/backup/zafu-backup.service",
            "tools/docs-sync/docs-sync.service",
            "tools/deploy/systemd/pchospital-account-notifications.service",
        ):
            with self.subTest(unit=relative):
                self.assertIn("OnFailure=zafu-alert@%n.service", read(relative))

    def test_alert_template_installs_under_ops(self):
        template = read("tools/ops/zafu-alert@.service")
        self.assertIn("ExecStart=/usr/local/bin/zafu-alert", template)
        self.assertIn('"%i"', template)
        self.assertIn("failure", template)

    def test_healthcheck_timer_is_five_minutes(self):
        self.assertEqual(calendar_of("tools/ops/zafu-healthcheck.timer"), "*:0/5")

    def test_docs_sync_timer_is_two_hours(self):
        # 注意：不能写 *:0/120（分钟字段步进上限 59，systemd 直接解析失败）。
        self.assertEqual(calendar_of("tools/docs-sync/docs-sync.timer"), "*-*-* 0/2:00:00")

    def test_account_notification_timer_is_five_minutes(self):
        self.assertEqual(
            calendar_of("tools/deploy/systemd/pchospital-account-notifications.timer"), "*:0/5"
        )

    def test_docs_sync_service_has_limits(self):
        service = read("tools/docs-sync/docs-sync.service")
        self.assertIn("MemoryMax=256M", service)
        self.assertIn("TimeoutStartSec=8min", service)

    @unittest.skipUnless(SYSTEMD_ANALYZE, "需要 systemd-analyze 才能校验日历表达式")
    def test_calendar_expressions_parse(self):
        for relative in (
            "tools/ops/zafu-healthcheck.timer",
            "tools/docs-sync/docs-sync.timer",
            "tools/deploy/systemd/pchospital-account-notifications.timer",
        ):
            with self.subTest(timer=relative):
                expression = calendar_of(relative)
                result = subprocess.run(
                    [SYSTEMD_ANALYZE, "calendar", expression],
                    capture_output=True,
                    text=True,
                    encoding="utf-8",
                    errors="replace",
                    timeout=30,
                )
                self.assertEqual(result.returncode, 0, result.stderr or result.stdout)


if __name__ == "__main__":
    unittest.main()
