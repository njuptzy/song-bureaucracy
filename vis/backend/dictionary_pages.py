"""Read-only page scans; printed page numbers are mapped to PDF pages by OCR."""
import json
import os
import shutil
import subprocess
import tempfile
import threading
from pathlib import Path

MANIFEST=json.loads(Path(__file__).with_name('dictionary_pages.json').read_text())
_lock=threading.Lock()

def entry_pages(title, page):
    """查询指定辞典词条与起始页码所覆盖的完整原书页码列表。

    Args:
        title: 辞典词条标题。
        page: 词条起始页码。

    Returns:
        对应的整数页码列表；未收录时返回空列表。
    """
    return MANIFEST['entries'].get(f'{title}|{page}', [])

def pdftoppm_path():
    """定位系统中的 `pdftoppm` 可执行文件路径（兼容桌面或后台服务精简 `PATH` 未包含 Homebrew 目录的场景）。

    Returns:
        可执行的 `pdftoppm` 绝对路径字符串。
    """
    found=shutil.which('pdftoppm')
    if found: return found
    for candidate in ('/opt/homebrew/bin/pdftoppm','/usr/local/bin/pdftoppm'):
        if os.access(candidate, os.X_OK): return candidate
    raise FileNotFoundError('未找到 pdftoppm（poppler），无法渲染原书页图')

def page_image(page, repo):
    """将《宋代官制辞典》指定原书页按需通过 `pdftoppm` 渲染为 PNG 字节流并在临时目录缓存。

    Args:
        page: 辞典原书页码。
        repo: 当前仓库或工作区根目录路径。

    Returns:
        渲染后的 PNG 图像字节数据。
    """
    locator=MANIFEST['pages'].get(str(page))
    if not locator: raise FileNotFoundError('没有对应页图')
    common=subprocess.check_output(['git','rev-parse','--git-common-dir'],cwd=repo,text=True).strip()
    shared=(repo/common).resolve().parent
    roots=[Path(os.environ['SONG_DICTIONARY_PDF_DIR'])] if os.environ.get('SONG_DICTIONARY_PDF_DIR') else []
    roots += [repo/'data/original',shared/'data/original']
    pdf=next((root/locator['file'] for root in roots if (root/locator['file']).is_file()),None)
    if pdf is None: raise FileNotFoundError('辞典 PDF 未配置')
    cache=Path(tempfile.gettempdir())/'song-dictionary-page-images'
    cache.mkdir(exist_ok=True)
    output=cache/f'{page}-{pdf.stat().st_mtime_ns}'
    image=output.with_suffix('.png')
    with _lock:
        if not image.exists():
            subprocess.run([pdftoppm_path(),'-f',str(locator['index']),'-l',str(locator['index']),'-scale-to','2000','-singlefile','-png',str(pdf),str(output)],check=True,timeout=40,stdout=subprocess.DEVNULL,stderr=subprocess.PIPE)
    return image.read_bytes()
