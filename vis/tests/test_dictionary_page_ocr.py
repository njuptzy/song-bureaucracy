#!/usr/bin/env python3
"""辞典扫描页引文逐句划线定位与持久化缓存单元测试（纯 mock，不依赖本机 Vision 调用）。"""

from __future__ import annotations

import os
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

BACKEND_DIR = Path(__file__).resolve().parents[1] / "backend"
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

import dictionary_page_ocr as ocr  # noqa: E402


def _make_line(text: str, x: float, y: float, w: float, h: float) -> dict:
    n = max(1, len(text))
    chars = [[round(x + w * i / n, 4), round(x + w * (i + 1) / n, 4)] for i in range(n)]
    return {"text": text, "bbox": [x, y, w, h], "chars": chars}


class TestDictionaryPageOcr(unittest.TestCase):
    def test_two_column_multiline_exact_alignment_uses_char_bounds(self):
        # 构造双栏排版：页眉 + 左栏 + 右栏跨 3 行引文
        ocr_data = {
            "lines": [
                _make_line("第五编 元丰正名后中枢机构类之二", 0.35, 0.02, 0.30, 0.015),  # 页眉应跳过
                _make_line("七寺 宋代九寺，以太常寺地位略高。", 0.08, 0.18, 0.38, 0.018),
                _make_line("会要·职官》22之17）。②仁宗康定元年（1040）", 0.50, 0.37, 0.40, 0.016),
                _make_line("十一月，改判礼院事为判太常寺事，兼礼仪事，太", 0.50, 0.39, 0.40, 0.016),
                _make_line("常寺从礼院收回部分职事。“先是，谢绛判礼院，", 0.50, 0.41, 0.40, 0.018),
            ]
        }
        quote = "②仁宗康定元年（1040）十一月，改判礼院事为判太常寺事，兼礼仪事，太常寺从礼院收回部分职事。"
        boxes = ocr.locate_quotes_in_ocr(ocr_data, [quote], entry_title="太常寺")
        self.assertEqual(len(boxes), 3)
        # 第一行从“仁宗…”起（x > 0.65，而非整行起点 0.50）
        self.assertGreater(boxes[0]["x"], 0.65)
        self.assertAlmostEqual(boxes[0]["y"], 0.37, places=3)
        # 第二行接近整行
        self.assertAlmostEqual(boxes[1]["x"], 0.50, places=2)
        self.assertGreater(boxes[1]["w"], 0.38)
        # 第三行在“收回部分职事”处截断（不覆盖后面“先是，谢绛判礼院”）
        self.assertAlmostEqual(boxes[2]["x"], 0.50, places=2)
        self.assertLess(boxes[2]["w"], 0.25)
        self.assertTrue(all(b["kind"] == "line" for b in boxes))

    def test_fragment_split_and_single_char_ocr_typo_tolerance(self):
        ocr_data = {
            "lines": [
                _make_line("太常寺 官司名。官额：太常寺博士四人，主簿、协律郎、奉礼部、太祝各一人。", 0.50, 0.25, 0.40, 0.018),
                _make_line("隆兴元年七月光禄寺并入太常寺。", 0.50, 0.30, 0.40, 0.018),
            ]
        }
        # 1) 单字 OCR 错字（原文“奉礼郎”识别为“奉礼部”）仍能容错命中
        typo_boxes = ocr.locate_quotes_in_ocr(
            ocr_data,
            ["太常寺博士四人，主簿、协律郎、奉礼郎、太祝各一人。"],
        )
        self.assertEqual(len(typo_boxes), 1)
        self.assertAlmostEqual(typo_boxes[0]["y"], 0.25, places=3)

        # 2) 带省略号删节的引文按分段命中两行
        ellipsis_boxes = ocr.locate_quotes_in_ocr(
            ocr_data,
            ["太常寺博士四人……隆兴元年七月光禄寺并入太常寺"],
        )
        self.assertEqual(len(ellipsis_boxes), 2)

    def test_entry_title_disambiguates_duplicate_short_quote(self):
        ocr_data = {
            "lines": [
                _make_line("光禄寺 兼礼仪事，设官如故。", 0.08, 0.20, 0.38, 0.018),
                _make_line("太常寺 康定元年十一月，兼礼仪事，设官如故。", 0.50, 0.40, 0.40, 0.018),
            ]
        }
        boxes = ocr.locate_quotes_in_ocr(ocr_data, ["兼礼仪事，设官如故"], entry_title="太常寺")
        self.assertEqual(len(boxes), 1)
        self.assertAlmostEqual(boxes[0]["y"], 0.40, places=3)

    def test_persistent_cache_skips_second_ocr_invocation(self):
        with tempfile.TemporaryDirectory() as tmp:
            tmp_path = Path(tmp)
            fake_img = tmp_path / "297-1.png"
            fake_img.write_bytes(b"PNGFAKE")
            cache_dir = tmp_path / "ocr-cache"
            calls = []

            def fake_runner(_img, _cache):
                calls.append(1)
                return {
                    "width": 1000,
                    "height": 1500,
                    "lines": [_make_line("咸平元年五月五日始置有职事太庙宫闱令", 0.10, 0.30, 0.38, 0.016)],
                }

            ocr._MEM_CACHE.clear()
            with patch.dict(os.environ, {"SONG_PAGE_OCR_CACHE_DIR": str(cache_dir)}), \
                 patch.object(ocr, "page_image_path", return_value=fake_img):
                res1 = ocr.locate_page_highlights(
                    297, tmp_path, ["咸平元年五月五日始置有职事太庙宫闱令"], ocr_runner=fake_runner
                )
                self.assertEqual(res1["source"], "vision")
                self.assertFalse(res1["cached"])
                self.assertEqual(len(res1["boxes"]), 1)
                self.assertEqual(len(calls), 1)

                # 清空内存缓存，验证直接命中磁盘缓存而不重跑 OCR
                ocr._MEM_CACHE.clear()
                res2 = ocr.locate_page_highlights(
                    297, tmp_path, ["咸平元年五月五日始置有职事太庙宫闱令"], ocr_runner=fake_runner
                )
                self.assertTrue(res2["cached"])
                self.assertEqual(len(res2["boxes"]), 1)
                self.assertEqual(len(calls), 1)


if __name__ == "__main__":
    unittest.main()
