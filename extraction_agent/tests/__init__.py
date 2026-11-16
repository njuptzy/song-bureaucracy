"""extraction_agent 单元测试包：确保父目录在 sys.path 中以支持直接模块导入。"""
import os
import sys

_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if _ROOT not in sys.path:
    sys.path.insert(0, _ROOT)
