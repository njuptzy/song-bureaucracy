"""Build scan locators from OCR printed page numbers and verbatim entry fragments."""
import json, re, sqlite3, sys
from collections import Counter
from pathlib import Path

def normalize(text):
    return re.sub(r'[^\w\u3400-\u9fff]', '', text)

def content(node):
    if isinstance(node, dict):
        return str(node.get('content', '')) + ''.join(content(v) for k,v in node.items() if k != 'content')
    if isinstance(node, list):
        return ''.join(map(content,node))
    return ''

def build(root, db):
    pages, texts = {}, {}
    for path in sorted((root/'ocr-results').glob('MinerU_*.json')):
        match = re.match(r'MinerU_(\d+)-', path.name)
        prefix = match[1] if match else ('08-10' if '482_615' in path.name else None)
        if prefix is None or prefix == '00': continue
        pdf = next((root/'original').glob(f'{prefix}-*.pdf'), None)
        if not pdf: continue
        records = json.loads(path.read_text())['pdf_info']
        offsets = Counter()
        for page in records:
            for block in page.get('discarded_blocks', []):
                value=content(block).strip()
                if block.get('type')=='page_number' and value.isdigit(): offsets[int(value)-page['page_idx']]+=1
        if not offsets: continue
        offset=offsets.most_common(1)[0][0]
        for page in records:
            number=page['page_idx']+offset
            pages[str(number)]={'file':pdf.name,'index':page['page_idx']+1}
            texts[number]=normalize(content(page.get('para_blocks',[])))
    entries={}
    with sqlite3.connect(db) as conn:
        for title,page,text,fields in conn.execute('SELECT title,page,text,fields FROM chapter1t12'):
            if not str(page).isdigit(): continue
            start=int(page); found={start}
            sections=[text]+[v for v in json.loads(fields or '{}').values() if isinstance(v,str)]
            for section in sections:
                normalized=normalize(section)
                # Long fragments avoid matching incidental short names in another entry.
                for pos in range(0,len(normalized)-39,32):
                    fragment=normalized[pos:pos+40]
                    for number in range(start,start+9):
                        if fragment in texts.get(number,''):
                            found.add(number);break
            entries[f'{title}|{page}']=[n for n in range(start,max(found)+1) if str(n) in pages]
    return {'pages':pages,'entries':entries}

if __name__=='__main__':
    result=build(Path(sys.argv[1]),sys.argv[2])
    Path(sys.argv[3]).write_text(json.dumps(result,ensure_ascii=False,separators=(',',':')))
