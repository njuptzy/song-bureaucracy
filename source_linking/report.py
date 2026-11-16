"""Static offline evidence report. Generated text is always HTML escaped."""
from html import escape
import json

LABELS={'auto_matched':'自动文本匹配（未人工确认）','ambiguous':'多个相近候选','needs_review':'待复核',
        'corpus_missing':'所引章节未收录','locator_only':'仅有出处／未识别直接引文',
        'not_found_in_available_corpus':'已收录文本中未找到'}

def highlight(raw,spans):
    """按给定的字符起止跨度对原始文本做 HTML 转义并包裹 `<mark>` 高亮标签。

    Args:
        raw: 原始文本字符串。
        spans: 含 `'start'` 与 `'end'` 键的区间字典列表。

    Returns:
        安全的 HTML 片段字符串。
    """
    output=[];position=0
    for span in sorted(spans,key=lambda x:x['start']):
        start,end=span['start'],span['end']
        if start<position or end>len(raw) or start>=end:continue
        output.extend([escape(raw[position:start]),'<mark>',escape(raw[start:end]),'</mark>']);position=end
    output.append(escape(raw[position:]));return ''.join(output)


def write_report(conn,run,path):
    """读取指定匹配批次的全部引文对齐结果与人工审阅记录，生成独立可浏览的 HTML 核验报告（拒绝覆盖已有文件）。

    Args:
        conn: 旁路库只读 SQLite 连接。
        run: 运行批次整数 ID。
        path: 目标 `.html` 输出文件路径。
    """
    if path.suffix.lower()!='.html':raise ValueError('Report output must have .html extension.')
    if path.exists():raise FileExistsError('Report exists; choose a new output path.')
    meta=conn.execute('SELECT * FROM runs WHERE id=?',(run,)).fetchone()
    if not meta:raise ValueError('No such run.')
    rows=conn.execute('''SELECT r.*,c.entry_id,c.entry_title,c.field,c.field_text FROM results r
    JOIN citations c ON c.id=r.citation_id WHERE r.run_id=? ORDER BY c.entry_id,c.field,c.id''',(run,)).fetchall()
    sections=[]
    for row in rows:
        result=json.loads(row['payload']);c=result['citation'];qs=c.get('quote_start');qe=c.get('quote_end')
        if qs is not None:
            start=max(0,qs-140);end=min(len(row['field_text']),qe+140)
            left=highlight(row['field_text'][start:end],[{'start':qs-start,'end':qe-start}])
        else:left=escape(row['field_text'][max(0,c['citation_start']-80):c['citation_end']+120])
        candidates=[]
        for rank,cand in enumerate(result['candidates'],1):
            a=cand['alignment'];context=highlight(cand['raw'],a['spans'])
            candidates.append(f'''<details {'open' if rank==1 else ''}><summary>候选 {rank} · {escape(cand['title'])} · 引文覆盖 {a['coverage']:.1%} · 对齐一致 {a['identity']:.1%}</summary>
            <p class="small">{escape(a['method'])} · {escape(cand['edition'])} · <a href="{escape(cand['source'],quote=True)}">原文来源</a></p>
            <pre>{context}</pre><p class="small">差异计数 {escape(json.dumps(a['edits'],ensure_ascii=False))}<br>对齐提示 {escape(str(a.get('warnings',[])))}<br>候选 ID {cand['candidate_id']}</p></details>''')
        review=conn.execute('SELECT action,reason FROM decisions WHERE run_id=? AND citation_id=? ORDER BY id DESC LIMIT 1',(run,row['citation_id'])).fetchone()
        review_text='尚未人工确认' if not review else f"人工记录：{review['action']} · {review['reason']}"
        sections.append(f'''<article><h2>#{row['entry_id']} {escape(row['entry_title'])} · {escape(row['field'])}</h2>
        <p><strong>{LABELS[row['status']]}</strong> · {escape(review_text)}</p>
        <p class="small">{escape(c.get('locator_raw',''))} · 提示 {escape(str(result['warnings']))}</p>
        <div class="columns"><div><h3>辞典引文及上下文</h3><pre>{left}</pre></div><div><h3>古籍候选及上下文</h3>{''.join(candidates) or '<p>无候选。请查看上方状态。</p>'}</div></div>
        <p class="small">引用 ID {row['citation_id']}</p></article>''')
    mode=json.loads(meta['config']).get('hybrid',False)
    document=f'''<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>辞典引文原文关联 · 第{run}次试跑</title>
    <style>body{{font-family:system-ui;max-width:1450px;margin:30px auto;padding:0 24px;color:#24313b;background:#fafafa}}article{{border-top:1px solid #ccc;padding:24px 0}}.columns{{display:grid;grid-template-columns:1fr 1fr;gap:28px}}pre{{font-family:serif;white-space:pre-wrap;overflow-wrap:anywhere;line-height:1.9;font-size:18px}}mark{{background:#f9e6a5}}.small{{font-size:13px;color:#58636c;overflow-wrap:anywhere}}details{{margin:12px 0;padding:12px;background:white}}summary{{cursor:pointer}}@media(max-width:850px){{.columns{{grid-template-columns:1fr}}}}</style>
    <h1>辞典引文 → 古籍原文</h1><p>第{run}次试跑 · {'BM25＋本地向量＋RRF' if mode else 'BM25 字符检索＋文本对齐'} · {len(rows)}处引用</p>
    <p>这是候选证据报告。网络底本未逐字校勘；自动文本匹配不等于人工确认或史实验证。缺收章节不判为引用错误。</p>
    <p>{escape(meta['summary'] or '')}</p>{''.join(sections)}</html>'''
    path.parent.mkdir(parents=True,exist_ok=True);
    with path.open('x',encoding='utf-8') as stream:stream.write(document)
