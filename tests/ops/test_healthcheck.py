"""健康巡检与告警分发的本地替身测试（不连生产、不改系统 systemd）。"""
import json
import os
import shutil
import subprocess
import tempfile
import threading
import unittest
from datetime import datetime, timedelta, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
HEALTHCHECK = ROOT / "tools/ops/healthcheck.sh"
ALERT = ROOT / "tools/ops/zafu-alert.sh"
BASH = shutil.which("bash")
OPENSSL = shutil.which("openssl")
CURL = shutil.which("curl")


def write_exec(path, text):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text, encoding="utf-8", newline="\n")
    os.chmod(path, 0o755)


def make_cert(directory, days):
    Path(directory).mkdir(parents=True, exist_ok=True)
    key = Path(directory) / f"key-{days}.pem"
    cert = Path(directory) / f"cert-{days}.pem"
    subprocess.run(
        [
            OPENSSL,
            "req",
            "-x509",
            "-newkey",
            "rsa:2048",
            "-sha256",
            "-nodes",
            "-days",
            str(days),
            "-subj",
            "/CN=zafu-test",
            "-keyout",
            str(key),
            "-out",
            str(cert),
        ],
        check=True,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )
    return cert


@unittest.skipUnless(BASH and OPENSSL and CURL, "healthcheck tests need bash/openssl/curl")
class HealthcheckTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.shared = tempfile.TemporaryDirectory()
        cls.cert_ok = make_cert(cls.shared.name, 365)
        cls.cert_expiring = make_cert(cls.shared.name, 1)

    @classmethod
    def tearDownClass(cls):
        cls.shared.cleanup()

    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.bin = self.root / "bin"
        write_exec(
            self.bin / "systemctl",
            '#!/usr/bin/env bash\n'
            'if [ "${1:-}" != "is-active" ]; then exit 0; fi\n'
            "shift\n"
            '[ "${1:-}" = "--quiet" ] && shift\n'
            'case " ${FAKE_INACTIVE_UNITS:-} " in\n'
            '  *" ${1:-} "*) exit 3 ;;\n'
            "esac\n"
            "exit 0\n",
        )
        self.alert_log = self.root / "alert.log"
        self.hook = self.root / "hook.sh"
        write_exec(
            self.hook,
            "#!/usr/bin/env bash\n"
            'printf "%s|%s\\n" "$1" "$2" >> "${FAKE_ALERT_LOG}"\n'
            'exit "${FAKE_ALERT_EXIT:-0}"\n',
        )
        self.alert_conf = self.root / "alert.conf"
        self.alert_conf.write_text(
            f"ALERT_HOOK={self.hook}\n"
            "ALERT_DEDUP_SECONDS=3600\n"
            f"ALERT_STATE_DIR={self.root / 'alert-state'}\n",
            encoding="utf-8",
        )
        self.status_file = self.root / "backup-status.json"
        self.write_status("success", 0)
        self.servers = []

    def tearDown(self):
        for server in self.servers:
            server.shutdown()
            server.server_close()

    def write_status(self, status, age_hours):
        finished = datetime.now(timezone.utc) - timedelta(hours=age_hours)
        self.status_file.write_text(
            json.dumps(
                {
                    "status": status,
                    "finished_at": finished.strftime("%Y-%m-%dT%H:%M:%SZ"),
                    "host": "test",
                }
            )
            + "\n",
            encoding="utf-8",
        )

    def start_http(self, code=200, body=None):
        payload = (
            json.dumps({"success": True, "data": {"status": "ok", "database": "reachable"}})
            if body is None
            else body
        ).encode()

        class Handler(BaseHTTPRequestHandler):
            def do_GET(self):
                self.send_response(code)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(payload)))
                self.end_headers()
                self.wfile.write(payload)

            def log_message(self, *args):
                pass

        server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.servers.append(server)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        return f"http://127.0.0.1:{server.server_address[1]}/api/v1/health"

    def health_config(self, **overrides):
        values = {
            "HEALTH_URL": "http://127.0.0.1:1/api/v1/health",
            "HTTP_TIMEOUT_SECONDS": "3",
            "DISK_PATHS": "/",
            "DISK_MAX_PCT": "85",
            "BACKUP_STATUS_FILE": str(self.status_file),
            "BACKUP_MAX_AGE_HOURS": "26",
            "CERT_FILE": str(self.cert_ok),
            "CERT_MIN_DAYS": "14",
            "UNITS": "zafu-pweb.service nginx.service",
            "ALERT_CMD": str(ALERT),
        }
        values.update(overrides)
        path = self.root / "healthcheck.conf"
        # 配置文件会被 bash source，字符串值必须带引号（与仓库 example 一致）。
        path.write_text(
            "\n".join(f'{key}="{value}"' for key, value in values.items()) + "\n",
            encoding="utf-8",
        )
        return path

    def run_healthcheck(self, config_path, inactive_units=""):
        env = os.environ.copy()
        env.update(
            {
                "PATH": str(self.bin) + os.pathsep + env.get("PATH", ""),
                "ZAFU_HEALTHCHECK_CONFIG": str(config_path),
                "ZAFU_ALERT_CONFIG": str(self.alert_conf),
                "FAKE_INACTIVE_UNITS": inactive_units,
                "FAKE_ALERT_LOG": str(self.alert_log),
            }
        )
        return subprocess.run(
            [BASH, str(HEALTHCHECK)],
            env=env,
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=120,
        )

    def alerts(self):
        if not self.alert_log.exists():
            return []
        return self.alert_log.read_text(encoding="utf-8").splitlines()

    def test_all_checks_pass_sends_no_alert(self):
        config = self.health_config(HEALTH_URL=self.start_http())
        result = self.run_healthcheck(config)
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertIn("全部检查通过", result.stdout)
        self.assertEqual(self.alerts(), [])

    def test_failure_alerts_dedupes_and_recovery_notifies_once(self):
        config = self.health_config(HEALTH_URL=self.start_http(code=500))
        first = self.run_healthcheck(config)
        self.assertEqual(first.returncode, 1, first.stdout + first.stderr)
        self.assertEqual(len(self.alerts()), 1)
        self.assertTrue(self.alerts()[0].startswith("failure|"))
        self.assertIn("健康接口 HTTP 500", self.alerts()[0])

        # 同一失败在去重窗口内不重复外发。
        second = self.run_healthcheck(config)
        self.assertEqual(second.returncode, 1)
        self.assertEqual(len(self.alerts()), 1)

        # 恢复后补一条恢复通知；之后保持健康不再重复。
        ok_config = self.health_config(HEALTH_URL=self.start_http())
        recovered = self.run_healthcheck(ok_config)
        self.assertEqual(recovered.returncode, 0, recovered.stdout + recovered.stderr)
        self.assertEqual(len(self.alerts()), 2)
        self.assertTrue(self.alerts()[1].startswith("success|"))
        self.run_healthcheck(ok_config)
        self.assertEqual(len(self.alerts()), 2)

    def test_http_200_without_reachable_database_fails(self):
        body = json.dumps({"success": True, "data": {"status": "ok", "database": "down"}})
        config = self.health_config(HEALTH_URL=self.start_http(body=body))
        result = self.run_healthcheck(config)
        self.assertEqual(result.returncode, 1)
        self.assertIn("数据库不可达", result.stderr)

    def test_unreachable_health_endpoint_fails(self):
        config = self.health_config(HEALTH_URL="http://127.0.0.1:1/api/v1/health")
        result = self.run_healthcheck(config)
        self.assertEqual(result.returncode, 1)
        self.assertIn("健康接口不可达", result.stderr)

    def test_disk_threshold_failure(self):
        config = self.health_config(HEALTH_URL=self.start_http(), DISK_MAX_PCT="0")
        result = self.run_healthcheck(config)
        self.assertEqual(result.returncode, 1)
        self.assertIn("使用率", result.stderr)
        self.assertIn("≥ 0%", result.stderr)

    def test_stale_and_failed_backup_fails(self):
        config = self.health_config(HEALTH_URL=self.start_http())
        self.write_status("success", 30)
        stale = self.run_healthcheck(config)
        self.assertEqual(stale.returncode, 1)
        self.assertIn("超过 26h", stale.stderr)
        self.write_status("failure", 0)
        failed = self.run_healthcheck(config)
        self.assertEqual(failed.returncode, 1)
        self.assertIn("需要 success", failed.stderr)

    def test_expiring_certificate_fails(self):
        config = self.health_config(HEALTH_URL=self.start_http(), CERT_FILE=str(self.cert_expiring))
        result = self.run_healthcheck(config)
        self.assertEqual(result.returncode, 1)
        self.assertIn("不足 14 天", result.stderr)

    def test_inactive_unit_fails(self):
        config = self.health_config(HEALTH_URL=self.start_http())
        result = self.run_healthcheck(config, inactive_units="zafu-pweb.service")
        self.assertEqual(result.returncode, 1)
        self.assertIn("单元 zafu-pweb.service 非 active", result.stderr)

    def test_invalid_config_exits_64(self):
        config = self.health_config(HEALTH_URL=self.start_http(), DISK_MAX_PCT="abc")
        result = self.run_healthcheck(config)
        self.assertEqual(result.returncode, 64)


@unittest.skipUnless(BASH, "alert tests need bash")
class AlertTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.log = self.root / "hook.log"
        self.hook = self.root / "hook.sh"
        write_exec(
            self.hook,
            "#!/usr/bin/env bash\n"
            'printf "%s|%s\\n" "$1" "$2" >> "${FAKE_HOOK_LOG}"\n'
            'exit "${FAKE_HOOK_EXIT:-0}"\n',
        )
        self.conf = self.root / "alert.conf"
        self.write_conf()

    def write_conf(self, hook="default"):
        if hook == "default":
            hook = self.hook
        self.conf.write_text(
            f"ALERT_HOOK={hook}\n"
            "ALERT_DEDUP_SECONDS=3600\n"
            f"ALERT_STATE_DIR={self.root / 'state'}\n",
            encoding="utf-8",
        )

    def run_alert(self, *args, hook_exit="0"):
        env = os.environ.copy()
        env.update(
            {
                "ZAFU_ALERT_CONFIG": str(self.conf),
                "FAKE_HOOK_LOG": str(self.log),
                "FAKE_HOOK_EXIT": hook_exit,
            }
        )
        return subprocess.run(
            [BASH, str(ALERT), *args],
            env=env,
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=60,
        )

    def calls(self):
        if not self.log.exists():
            return []
        return self.log.read_text(encoding="utf-8").splitlines()

    def test_two_argument_backup_contract_is_supported(self):
        result = self.run_alert("failure", "备份失败：磁盘不足")
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertEqual(self.calls(), ["failure|备份失败：磁盘不足"])

    def test_same_failure_is_deduplicated_and_recovery_sent(self):
        self.run_alert("healthcheck", "failure", "备份失败")
        self.run_alert("healthcheck", "failure", "备份失败")
        self.assertEqual(len(self.calls()), 1)
        self.run_alert("healthcheck", "success", "全部通过")
        self.run_alert("healthcheck", "success", "全部通过")
        self.assertEqual(len(self.calls()), 2)
        self.assertEqual(self.calls()[1], "success|全部通过")

    def test_changed_failure_summary_is_not_deduplicated(self):
        self.run_alert("healthcheck", "failure", "备份失败")
        self.run_alert("healthcheck", "failure", "证书不足")
        self.assertEqual(len(self.calls()), 2)

    def test_volatile_numbers_do_not_defeat_dedup(self):
        # 备份「Nh 前」、磁盘百分比、HTTP 状态码会随巡检变化；去重键应忽略数字差异，
        # 否则持续故障会每轮/每小时重复外发。
        self.run_alert("healthcheck", "failure", "备份：最近成功在 27h 前，超过 26h")
        self.run_alert("healthcheck", "failure", "备份：最近成功在 28h 前，超过 26h")
        self.run_alert("healthcheck", "failure", "磁盘 / 使用率 86% ≥ 85%")
        self.run_alert("healthcheck", "failure", "磁盘 / 使用率 87% ≥ 85%")
        self.assertEqual(len(self.calls()), 2)
        # 恢复通知仍按同源发送一次。
        self.run_alert("healthcheck", "success", "全部检查通过")
        self.assertEqual(len(self.calls()), 3)

    def test_missing_hook_exits_3_without_retry_spam(self):
        self.write_conf(hook="")
        result = self.run_alert("healthcheck", "failure", "联调")
        self.assertEqual(result.returncode, 3)
        self.assertEqual(self.calls(), [])

    def test_hook_failure_keeps_state_for_retry(self):
        result = self.run_alert("healthcheck", "failure", "联调", hook_exit="1")
        self.assertEqual(result.returncode, 2)
        self.assertEqual(len(self.calls()), 1)  # 尝试调用，但 hook 返回失败
        # 发送失败不记录状态，下一轮仍应尝试并成功。
        result = self.run_alert("healthcheck", "failure", "联调")
        self.assertEqual(result.returncode, 0)
        self.assertEqual(len(self.calls()), 2)

    def test_rejects_invalid_arguments(self):
        self.assertEqual(self.run_alert("坏来源/../x", "failure", "x").returncode, 64)
        self.assertEqual(self.run_alert("healthcheck", "weird", "x").returncode, 64)
        self.assertEqual(self.run_alert("healthcheck", "failure", "").returncode, 64)


if __name__ == "__main__":
    unittest.main()
