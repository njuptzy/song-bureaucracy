"""Import the previously downloaded, provenance-bearing JSON source records."""
import json
import re
from pathlib import Path
from bs4 import BeautifulSoup
from .alignment import normalize
from .store import digest, put_meta


def grams(text, sizes=(2,3)):
    # ASCII tokens avoid SQLite Unicode-tokenization differences on CJK strings.
    """将归一化文本切分为十六进制码点编码的字符 n-gram 词元，规避 SQLite FTS5 在 CJK 分词上的差异。

    Args:
        text: 归一化后的字符串。
        sizes: n-gram 长度元组（默认为二元与三元 `(2, 3)`）。

    Returns:
        ASCII 编码的 n-gram 词元字符串列表。
    """
    return [f'g{n}_'+''.join(f'{ord(c):x}_' for c in text[i:i+n])
            for n in sizes for i in range(len(text)-n+1)]


def chapter_number(title):
    """将《宋会要辑稿·职官》分卷标题（如“职官一二”）解析为整数卷号。

    Args:
        title: 原始分卷标题字符串。

    Returns:
        解析得到的整数分卷号。
    """
    digits={'一':'1','二':'2','三':'3','四':'4','五':'5','六':'6','七':'7','八':'8','九':'9','○':'0','〇':'0','零':'0'}
    tail=re.sub(r'[\s"“”]','',title).removeprefix('职官')
    if not tail or any(c not in digits for c in tail):
        raise ValueError(f'Unexpected chapter label: {title}')
    return int(''.join(digits[c] for c in tail))


def import_corpus(conn, root):
    """从语料根目录导入《宋史》与《宋会要辑稿》JSON 原文，切分重叠检索段落并写入 `documents`、`passages` 与 `passage_fts` 表。

    Args:
        conn: 旁路库 SQLite 连接。
        root: 包含古籍来源 JSON 目录的根路径。

    Returns:
        按古籍标识映射已导入有序卷号列表的覆盖率字典。
    """
    root=Path(root).resolve()
    groups=[('songshi',root/'来源记录'),('huiyao',root/'宋会要来源记录')]
    files=[]
    for book,folder in groups:
        paths=sorted(folder.glob('*.json'))
        if not paths:
            raise ValueError(f'Missing source JSON files: {folder}')
        for path in paths:
            data=json.loads(path.read_text(encoding='utf-8'))
            if book=='songshi':
                chapter=int(re.search(r'卷(\d+)',data['title']).group(1))
                soup=BeautifulSoup(data['html'],'html.parser')
                for node in soup.select('script,style,.mw-editsection'):
                    node.decompose()
                # Preserve paragraph text, not line breaks artificially inserted at inline tags.
                chunks=[node.get_text('',strip=False).strip() for node in soup.find_all(['p','h2','h3','h4'])]
                raw='\n\n'.join(x for x in chunks if x)
                url=data['source'];revision=data.get('revid')
                edition='维基文库网络录入；出版底本未确认'
            else:
                chapter=chapter_number(data['title'])
                raw='\n\n'.join(data['paragraphs']);url=data['url'];revision=None
                edition='中华典藏网络录入；出版底本未确认，存在缺字与校注混排'
            if not raw.strip():
                raise ValueError(f'Empty chapter: {path}')
            raw_hash=digest(raw)
            doc_id=digest(json.dumps([book,chapter,url,revision,raw_hash],ensure_ascii=False))
            conn.execute('INSERT INTO documents VALUES (?,?,?,?,?,?,?,?,?)',
                         (doc_id,book,chapter,data['title'],url,str(revision) if revision else None,edition,raw,raw_hash))
            # Character windows with overlap retain evidence across paragraph boundaries.
            for start in range(0,len(raw),600):
                end=min(len(raw),start+1200);part=raw[start:end];norm,_=normalize(part)
                row=conn.execute('INSERT INTO passages(document_id,start,end,raw,normalized) VALUES (?,?,?,?,?)',
                                 (doc_id,start,end,part,norm))
                conn.execute('INSERT INTO passage_fts(rowid,grams) VALUES (?,?)',(row.lastrowid,' '.join(grams(norm))))
                if end==len(raw):break
            files.append({'file':path.name,'book':book,'chapter':chapter,'source':url,
                          'source_file_sha256':digest(path.read_text(encoding='utf-8')),'document_id':doc_id})
    coverage={b:[r[0] for r in conn.execute('SELECT chapter FROM documents WHERE book=? ORDER BY chapter',(b,))] for b,_ in groups}
    put_meta(conn,'corpus_files',files);put_meta(conn,'coverage',coverage)
    put_meta(conn,'normalization','NFKC + characterwise OpenCC t2s + alphanumeric; original offsets retained')
    return coverage
