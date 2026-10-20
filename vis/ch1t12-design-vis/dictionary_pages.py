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
    return MANIFEST['entries'].get(f'{title}|{page}', [])

def pdftoppm_path():
    """服务可能由精简 PATH 的进程启动（如桌面应用、launchd），不含 Homebrew 目录；按 PATH 找不到时再试常见安装位置。"""
    found=shutil.which('pdftoppm')
    if found: return found
    for candidate in ('/opt/homebrew/bin/pdftoppm','/usr/local/bin/pdftoppm'):
        if os.access(candidate, os.X_OK): return candidate
    raise FileNotFoundError('未找到 pdftoppm（poppler），无法渲染原书页图')

def page_image(page, repo):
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
