"""Read-only dictionary-backed atlas of first-layer institutional patterns."""
from pathlib import Path
import html
import json
import sqlite3

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[4]
DB = ROOT / 'data/database/song_bureaucracy_dictionary_ch1t12.db'
INK, MUTED, LINE, PAPER = '#351704', '#756156', '#563905', '#fbfaf7'
BLUE, PURPLE, RED = '#2c6596', '#80548f', '#a0432e'

CASES = [
    dict(id='rename', title='改名：同一身份连续', time='993 · 二月二十八日', entry=780, field='职源与沿革', quote='四年二月二十八日改名审官院', note='只改名称；别名不自动成为改名事件。', status='改名有据'),
    dict(id='merge', title='合并：两务合为一局', time='1072 · 四月', entry=923, field='职源与沿革', quote='熙宁五年四月两务合为一局，以“皮剥所”为名。', note='两来源建制结束；共同归入一次合并。', status='合并有据'),
    dict(id='absorb', title='并入：接收方继续', time='993 · 五月二十日', entry=779, field='职源与沿革', quote='淳化四年五月二十日并入审官院', note='审官院继续，不画成另一次新设。', status='并入有据'),
    dict(id='split', title='分拆：一司分为南、北司', time='1080 · 八月二十二日', entry=3314, field='text', quote='元丰三年八月二十二日，一分为外都水监丞南司、外都水监丞北司二司', note='结束原统一建制段；不另造一次“罢废”。', status='分拆有据'),
    dict(id='independent', title='独立化：原下级已存在', time='1011 · 独立为司', entry=2642, field='text', quote='宋初隶牛羊司，大中祥符四年(1011)至嘉祐五年(1060)独立为司存', note='独立 ≠ 新设；不能让宰杀务从此才“出生”。', status='补充情形'),
    dict(id='restore', title='省罢后复置，并采用新名', time='南宋初省罢 → 1138 复置', entry=923, field='职源与沿革', quote='南宋初省罢。绍兴八年九月三十日复置，以“行在皮剥所”为名。', note='停置有据；跨阶段身份仍需另行核定。', status='复置有据'),
    dict(id='relocate', title='迁置与改称：同次多项变化', time='1005 · 二月', entry=2748, field='text', quote='郑州养马务，收病马；真宗景德二年二月，移置京师开封，称在京养马务', note='标“迁置＋改称”，不只留下一个改名点。', status='补充情形'),
    dict(id='temporary', title='权置：临时性不等于已知期限', time='孝宗朝 · 未载具体年月', entry=2396, field='职源与沿革', quote='孝宗朝曾权置', note='事件时间在此时期内；不画满朝代的存续段。', status='时间待定'),
    dict(id='duties', title='职事转出：来源机构仍存', time='1082 · 元丰五年', entry=2885, field='职掌', quote='旧职并归户部右曹，本寺掌仓场储藏出纳', note='司农寺另掌职事；不能把职事移交画成罢寺。', status='转移有据'),
    dict(id='parents', title='并列上级：不能简化成单一改隶', time='元丰后 · 原文时期', entry=2957, field='text', quote='元丰后隶太府寺、户部', note='并列记两上级；关系性质与起讫交第二层核定。', status='关系待核'),
    dict(id='collective', title='统称：不另画一个机构实体', time='三衙 · 三个机构的合称', entry=3498, field='text', quote='通称“三衙”，互不统属，各自直隶皇帝。', note='“三衙”作为组标题，不生成第四条机构生命线。', status='补充情形'),
    dict(id='uncertain', title='“改为”：不能直接认定纯改名', time='1082 · 五月', entry=795, field='职源与沿革', quote='元丰五年五月行新官制，改为尚书省吏部尚书右选', note='变化有据、身份后果待核；不先接成连续线。', status='身份待核'),
]


def txt(x, y, value, size=18, fill=INK, anchor='start'):
    return f'<text x="{x}" y="{y}" font-size="{size}" fill="{fill}" text-anchor="{anchor}">{html.escape(value)}</text>'


def path(d, width=6, color=LINE, extra=''):
    return f'<path d="{d}" fill="none" stroke="{color}" stroke-width="{width}" stroke-linecap="butt" stroke-linejoin="round" {extra}/>'


def start(x,y):
    return f'<circle cx="{x}" cy="{y}" r="8" fill="{LINE}"/>'


def end(x,y):
    return path(f'M{x} {y-12}V{y+12}')


def change(x,y):
    return path(f'M{x} {y-8}L{x+8} {y}L{x} {y+8}L{x-8} {y}Z',2.5)


def ring(x,y):
    return f'<circle cx="{x}" cy="{y}" r="7" fill="none" stroke="{LINE}" stroke-width="4"/>'


def branch_event(x, y, left, right, spread, split=False):
    """Same-time composition for the audited merge/split examples and legend."""
    upper, lower = y-spread, y+spread
    if split:
        lines = path(f'M{left} {y}H{x}M{x} {upper}H{right}M{x} {lower}H{right}')
        marks = end(x,y)+start(x,upper)+start(x,lower)
        links = path(f'M{x} {upper+8}V{y-12}M{x} {y+12}V{lower-8}',2)
    else:
        lines = path(f'M{left} {upper}H{x}M{left} {lower}H{x}M{x} {y}H{right}')
        marks = end(x,upper)+end(x,lower)+start(x,y)
        links = path(f'M{x} {upper+12}V{y-8}M{x} {y+8}V{lower-12}',2)
    return lines+marks+links


def sketch(key):
    if key=='rename':
        return txt(26,90,'磨勘京朝官院')+txt(304,90,'审官院')+path('M26 118H217M233 118H433')+change(225,118)+txt(225,155,'改名 · 身份连续',17,LINE,'middle')
    if key=='merge':
        return txt(26,76,'内剥马务')+txt(26,135,'外剥马务')+branch_event(225,120,26,433,30)+txt(271,105,'皮剥所')+txt(272,149,'合为一局',16,MUTED)
    if key=='absorb':
        return txt(26,77,'差遣院')+path('M26 95H225M26 150H217M233 150H433')+end(225,95)+change(225,150)+path('M225 107V142',2)+txt(26,134,'审官院')+txt(271,134,'审官院继续')+txt(263,97,'并入',17,LINE)
    if key=='split':
        return txt(26,103,'外都水监丞司')+branch_event(225,120,26,433,33,split=True)+txt(249,69,'外都水监丞南司',17)+txt(249,135,'外都水监丞北司',17)
    if key=='independent':
        return txt(26,76,'牛羊司')+path('M26 92H433M26 151H217M233 151H433')+txt(26,135,'宰杀务（原隶牛羊司）',17)+change(225,151)+txt(274,135,'独立为司',17)+txt(276,76,'继续存在',16,MUTED)
    if key=='restore':
        return txt(26,91,'皮剥所')+txt(286,91,'行在皮剥所')+path('M26 119H147M286 119H433')+end(147,119)+start(286,119)+txt(215,112,'停置',18,RED,'middle')+txt(147,153,'南宋初',16,MUTED,'middle')+txt(334,153,'1138 · 九月三十日',16,MUTED,'middle')
    if key=='relocate':
        return txt(26,88,'郑州养马务')+txt(289,88,'在京养马务')+path('M26 118H217M233 118H433')+change(225,118)+txt(225,154,'迁至开封 ＋ 改称',18,LINE,'middle')
    if key=='temporary':
        return txt(225,83,'教坊 · 曾权置',20,LINE,'middle')+path('M58 110V134M58 122H398M398 110V134',3)+txt(225,153,'孝宗朝：发生时间范围，非存续时长',16,MUTED,'middle')
    if key=='duties':
        return txt(26,76,'司农寺')+path('M26 93H433')+txt(276,76,'另掌仓场等职事',16,MUTED)+txt(226,164,'户部右曹〔接收方〕',18,INK,'middle')+path('M226 98V140M219 132L226 140L233 132',2,BLUE)+txt(246,124,'原有职事移交',17,BLUE)
    if key=='parents':
        return txt(26,81,'左藏库')+path('M26 107H433')+txt(225,145,'旁注：“隶太府寺、户部”',18,LINE,'middle')+txt(225,170,'仅保留关系记载，此处不添加变化点',15,MUTED,'middle')
    if key=='collective':
        return txt(26,80,'三衙〔组标题〕',18,PURPLE)+txt(26,108,'殿前司',17)+txt(26,137,'侍卫亲军马军司',17)+txt(26,166,'侍卫亲军步军司',17)+path('M208 104H433M208 133H433M208 162H433')
    if key=='uncertain':
        return txt(26,86,'审官西院')+txt(239,86,'吏部尚书右选')+ring(225,112)+txt(225,148,'“改为”有据 · 身份是否连续待核',17,PURPLE,'middle')
    raise ValueError(key)


def build():
    conn=sqlite3.connect(DB.resolve().as_uri()+'?mode=ro',uri=True)
    conn.row_factory=sqlite3.Row
    for case in CASES:
        row=dict(conn.execute('SELECT * FROM chapter1t12 WHERE id=?',(case['entry'],)).fetchone())
        fields=json.loads(row['fields'] or '{}')
        source=row['text'] if case['field']=='text' else fields[case['field']]
        assert case['quote'] in source,case['id']
        case.update(entry_title=row['title'],page=row['page'],source_text=source)
    # Context supporting recipient/source persistence is retained separately.
    context=[]
    for eid in [783,2628]:
        row=dict(conn.execute('SELECT * FROM chapter1t12 WHERE id=?',(eid,)).fetchone())
        row['fields']=json.loads(row['fields'] or '{}');context.append(row)
    conn.close()
    (HERE/'sources.json').write_text(json.dumps(dict(cases=CASES,context=context,boundary='逐字引文已核；局部绘图提案，不是全量制度身份审核。'),ensure_ascii=False,indent=2)+'\n')

    svg=['<svg xmlns="http://www.w3.org/2000/svg" width="1980" height="1080" viewBox="0 0 1980 1080" role="img" aria-label="第一层机构沿革，其他机构的十二种记载情形及图形画法">',
         '<style>text{font-family:"Songti SC","STSong","Noto Serif SC",serif}[data-case]{cursor:pointer}[data-case]:focus{outline:2px solid #2c6596}[data-case]:hover .case-hit{fill:#f5f3ec}</style>',
         f'<rect width="1980" height="1080" fill="{PAPER}"/>',
         txt(28,39,'第一层机构沿革 · 三司之外的 12 种情形',29),
         '<g id="second-layer-link" role="link" tabindex="0" style="cursor:pointer" aria-label="打开第二层下属机构数据">'+txt(1952,36,'第二层下属机构数据 →',19,BLUE,'end')+'</g>',
         path('M28 57H1952',1,'#d9d0c3')]
    legends=[('阶段开始',start(18,26)+path('M18 26H60')),('阶段结束',path('M0 26H42')+end(42,26)),('延续中变化',path('M0 26H22M38 26H60')+change(30,26)),('记载／后果待核',ring(30,26)),('合流（合并示例）',branch_event(30,26,0,60,24)),('分流（分拆示例）',branch_event(30,26,0,60,24,split=True)),('职事转移',path('M0 26H60M50 18L60 26L50 34',2,BLUE))]
    for i,(label,body) in enumerate(legends):
        x=34+i*278
        svg.append(f'<g transform="translate({x} 69)">{body}'+txt(74,32,label,19)+'</g>')
    svg.append(txt(28,148,'粗线＝建制阶段；细竖线＝同一时刻的事件参与；蓝箭头＝职事去向。合流／分流由线与端点组合，开始、结束或延续须分别据史料判定。',17,MUTED))
    for i,c in enumerate(CASES):
        x=28+(i%4)*488;y=158+(i//4)*250
        color=PURPLE if '待' in c['status'] else BLUE if c['status']=='补充情形' else MUTED
        body=f'<rect class="case-hit" x="0" y="0" width="466" height="239" fill="{PAPER}"/>'
        body+=txt(0,25,c['title'],22)+txt(0,51,c['time'],17,MUTED)
        body+=sketch(c['id'])+txt(0,203,c['note'],17)+txt(0,230,f'《{c["entry_title"]}》#{c["entry"]} · p.{c["page"]}',15,MUTED)+txt(463,230,c['status'],15,color,'end')
        svg.append(f'<g data-case="{c["id"]}" role="button" tabindex="0" aria-label="查看{html.escape(c["title"])}的原文" transform="translate({x} {y})">{body}</g>')
        if i<8:svg.append(path(f'M{x} {y+243}H{x+466}',1,'#d9d0c3'))
    svg.append(path('M28 916H1952',1,'#d9d0c3'))
    svg.append(txt(28,942,'还需区分的 4 项辅助图例',21))
    aux=[('阶段线与间断',path('M0 28H66M107 28H170')+txt(205,34,'停置有据才断；未详写明',17)),
         ('事件发生范围',path('M0 17V39M0 28H170M170 17V39',3)+txt(205,34,'范围内发生，不取中点',17)),
         ('来源冲突',path('M0 28H60')+path('M60 28H113',6,LINE,'stroke-dasharray="5 5"')+path('M113 28H170')+txt(205,34,'有分歧的短段＋文字',17)),
         ('画面外仍延续',path('M14 28H170')+f'<path d="M28 20L42 36M42 20L56 36" stroke="{PAPER}" stroke-width="5"/>'+txt(205,34,'边界裁切，不是历史断档',17))]
    for i,(label,body) in enumerate(aux):
        svg.append(f'<g transform="translate({28+i*488} 964)">'+txt(0,0,label,18)+body+'</g>')
    svg.append(txt(28,1054,'新增情形不自动增加 icon：独立化、权置、迁置并改称、统称与实例，首先改变的是判读与组合规则。',19))
    svg.append(txt(1952,1054,'点击任一案例查看原文',16,MUTED,'end')+'</svg>')
    drawing=''.join(svg)
    (HERE/'atlas.svg').write_text(drawing+'\n')
    encoded=json.dumps(CASES,ensure_ascii=False).replace('<','\\u003c')
    page='''<!doctype html><html lang="zh-CN"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>第一层机构沿革 · 类型对照</title><style>html,body{margin:0;width:100%;height:100%;overflow:hidden;background:#fbfaf7;color:#351704;font-family:"Songti SC","STSong",serif}body>svg{display:block;width:100%;height:100dvh}dialog{max-width:780px;width:calc(100% - 64px);max-height:80dvh;border:1px solid #d9d0c3;background:#fbfaf7;color:#351704;padding:24px;font-size:18px;line-height:1.8}dialog::backdrop{background:#35170455}dialog h2{font-size:24px;font-weight:500;margin:0}dialog button{float:right;font:inherit;background:transparent;border:1px solid #d9d0c3;cursor:pointer;padding:2px 12px;color:inherit}dialog blockquote{margin:18px 0;padding-left:14px;border-left:1px solid #d9d0c3;white-space:pre-wrap}dialog p{margin:10px 0}dialog small{color:#756156}</style></head><body>'''+drawing+'''<dialog id="evidence"><button type="button" id="close-evidence">关闭</button><h2 id="case-title"></h2><small id="source-label"></small><blockquote id="quotation"></blockquote><p id="judgment"></p><details><summary>查看该字段完整原文</summary><blockquote id="full-source"></blockquote></details><small>引文来自本地辞典；图中线段仅示意局部编码，不提供新的起讫断言。</small></dialog><script type="application/json" id="case-data">'''+encoded+'''</script><script>(()=>{const cases=JSON.parse(document.getElementById('case-data').textContent),dialog=document.getElementById('evidence');document.querySelectorAll('[data-case]').forEach(el=>el.addEventListener('click',e=>{e.preventDefault();const c=cases.find(c=>c.id===el.dataset.case);document.getElementById('case-title').textContent=c.title;document.getElementById('source-label').textContent='《'+c.entry_title+'》#'+c.entry+' · p.'+c.page+' · '+c.field;document.getElementById('quotation').textContent=c.quote;document.getElementById('judgment').textContent=c.note;document.getElementById('full-source').textContent=c.source_text;dialog.showModal();}));document.querySelectorAll('[data-case]').forEach(el=>el.addEventListener('keydown',e=>{if(e.key==='Enter'||e.key===' '){e.preventDefault();el.dispatchEvent(new MouseEvent('click',{bubbles:true}));}}));document.getElementById('close-evidence').addEventListener('click',()=>dialog.close());})();</script></body></html>'''
    page=page.replace('</body>','<script>const nextLayer=document.getElementById("second-layer-link");nextLayer.addEventListener("click",()=>location.href="../second-layer/");nextLayer.addEventListener("keydown",e=>{if(e.key==="Enter"){location.href="../second-layer/";}});</script></body>')
    (HERE/'index.html').write_text(page+'\n')
    print(f'{len(CASES)} cases, exact quotation checks passed; {HERE / "atlas.svg"}')


if __name__=='__main__':
    build()
