"""防止 compose 卷挂载目标退回镜像 datadir 之外（2026-12-08 丢库事故）。"""
import re
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]


def mount_target(relative):
    text = (ROOT / relative).read_text(encoding="utf-8")
    match = re.search(r"greatsql-data:([^\s]+)", text)
    assert match, f"{relative} 缺少 greatsql-data 卷挂载"
    return match.group(1).strip()


class ComposeDatadirTests(unittest.TestCase):
    def test_compose_files_mount_image_datadir(self):
        # 固定镜像的 @@datadir 是 /data/GreatSQL；挂到 /var/lib/mysql 会得到空卷，
        # 数据只存在容器可写层，重建容器即丢库。
        for relative in ("compose.greatsql.yml", "compose.greatsql.wsl.yml"):
            with self.subTest(compose=relative):
                self.assertEqual(mount_target(relative), "/data/GreatSQL")

    def test_compose_files_never_mount_var_lib_mysql(self):
        for relative in ("compose.greatsql.yml", "compose.greatsql.wsl.yml"):
            with self.subTest(compose=relative):
                text = (ROOT / relative).read_text(encoding="utf-8")
                self.assertNotIn("greatsql-data:/var/lib/mysql", text)


if __name__ == "__main__":
    unittest.main()
