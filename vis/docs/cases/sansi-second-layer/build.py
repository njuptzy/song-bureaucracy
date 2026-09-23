"""Evidence-led second-layer case. Both SQLite databases are strictly read-only.

Explicit judgments below are specific to this case, not a generic classifier.
Run from any directory; outputs stay alongside this script.
"""
from collections import Counter
from pathlib import Path
import csv
import hashlib
import io
import json
import sqlite3

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[3]
DB = ROOT / 'data/database/song_bureaucracy_entries_ch1t12.db'
DICT = ROOT / 'data/database/song_bureaucracy_dictionary_ch1t12.db'


def connect(path):
    c = sqlite3.connect(path.resolve().as_uri() + '?mode=ro', uri=True)
    c.row_factory = sqlite3.Row
    return c


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


# entity IDs, dictionary entry IDs, placement, immediate parent, judgment.
# Placement is a view decision, not a rewrite of Entities.type.
AUDITS = [
    ([407,408,409],[978,1004],'direct','三司','三部分别为盐铁、度支、户部；仅在统合时期画分部关系。993年统合边界有来源差异。'),
    ([411],[1067,1068,1076],'review','三司（日期语境待核）','正称三司勾院与“三部勾院”的合称用法须区分。980—986的合院阶段跨越983年三司分治，不能把合院存续全段当成对统一三司的隶属。'),
    ([412],[1083],'direct','三司','直属有据；989年设置早于993年再统合，设置时的“三司”是否指三部合称待核。'),
    ([413],[1094],'nested','三司都磨勘司','专条明确隶都磨勘司；三司子司总目不等于直接隶属清单。992年11月为本司设置，不是三司新增直接下属。'),
    ([414],[1095],'nested','三司都磨勘司','专条明确隶都磨勘司；1001年8月始置。官员兼领信息与机构隶属证据分开。'),
    ([415,576],[1096,1097,1098],'review','三司／相应三部，分期核定','1022征欠改蠲纳、1025蠲纳改理欠为名称延续；但原三部分设与都司的对象对应尚不充分，不合并整个E575与E415为单一身份。'),
    ([416],[1102,1103,1105],'nested','都理欠司（996并归后）','专条明载隶都理欠司；991合置、996并归与“合为一司”保留同事件的不同后果描述。不能用总目制造始终直属三司的线。'),
    ([417],[1107],'direct','三司','设置、罢废和直属证据齐全，可画1051年5月23日—1058年11月22日；代之以都水监不表示都水监隶三司。'),
    ([418],[1085],'direct','三司（合置后）','早期三部各设，后来合置；1075年罢而复置有据，罢的月日未详。不可把宋初三个开拆司画成一个连续直属对象。'),
    ([419],[1088],'nested','三司开拆司','专条直接隶开拆司，起讫未详。'),
    ([420],[1089],'nested','三司开拆司','专条直接隶开拆司，起讫未详。'),
    ([421],[1090],'nested','三司开拆司','专条直接隶开拆司；与提举帐勾磨勘司下同名催驱司不自动合并。'),
    ([422],[1091],'nested','三司开拆司','专条直接隶开拆司，起讫未详。'),
    ([423],[1093],'direct','三司','宋初已有、直属有据；判开拆司官兼管不等于衙司隶开拆司。'),
    ([424,425,426],[979,980,981],'context','直接上级未证实','行在、留守、随驾是临时安排。原文不足以确认它们直接隶属于一个同时存在的常设三司；不照搬数据库上下级边。'),
    ([427],[982,983],'direct','总计司（第二统合阶段名称）','隶总计司且置废同总计司，993年10月16日—994年12月24日。'),
    ([428],[982,983,984],'direct','总计司（第二统合阶段名称）','右计条明确隶总计司并参左计；与总计司同起讫采用交叉参照，保留推定性质。'),
    ([430],[986],'exclude','不适用','原文是三司使治所名，不据此生成独立下属机构。'),
    ([503],[1040],'collective','盐铁／度支／户部','二十四案是三部分领的诸案集合；作展开分组，不能成为额外机构或把诸案全部直属三司。'),
    ([543,545,547],[1067,1068,1070,1072,1074],'review','三司／相应部，直接性待核','专条泛称隶三司，总条却说三部各置。先列勾院组并保留双方证据，不凭名称补出无争议的直接层级。'),
    ([550],[1067],'review','联合勾院的直接上级待核','972年盐铁、户部勾院合一有据；不能据合并推断对三司的直属关系。'),
    ([551],[1067,1078],'review','三司（各阶段语境待核）','多次合置、分置分别保留。992、996年合置在三部分治期；1003合置之后至1074再合之间缺失分置环节，不画连续长段。'),
    ([552],[1080,1067],'nested','左计司','总计司下分左右计、各置勾院；左计勾院在左计司下展开。'),
    ([553],[1080,1067],'nested','右计司','总计司下分左右计、各置勾院；右计勾院在右计司下展开。'),
    ([561],[1080],'collective','左计司／右计司','左、右计勾院为两院并称，不能与E552、E553重复画第三院。'),
    ([575],[1096],'collective','盐铁／度支／户部','985年三部各置征欠司，单个数据库记录承载三实例；不能画成985年新设一个统一直属司。'),
    ([580],[1103],'collective','盐铁／度支／户部','三部凭由司为各部所置凭由司集合；991年合置另记事件。'),
    ([582],[1105,1102],'review','三司（996年语境待核）','996年闰七月“合为一司”与“并归理欠司”须并存；不另补新机构身份和两来源同时灭亡。'),
    ([579],[1101],'direct','三司（998年语境待核）','998始置、1007罢；998在三部分治期，机构存续不能直接等同998—1007对统一三司的隶属。'),
    ([588],[1106,978],'direct','三司，后入内内侍省','1019年1月在三司置，1084年8月归内侍省；1082罢三司后至1084间归属未明，不能直连1019—1084。'),
    ([600],[1110,1112],'direct','三司','975年11月10日始置，不久罢；只画可定位起点，不补结束年。后来复置推勘官不等于推勘院恢复。'),
    ([605],[1114,3033],'direct','三司','宋初已有，980年1月28日分为三院。与E3414存在同名同事线索，作为共同沿革组对照，不全局合并实体。'),
    ([602],[1114,1117,3033],'direct','三司，后太府寺','980分出及罢三司时转属有据；另条列出中间库务司，具体时期未定，整段直属仍有来源缺口。'),
    ([603,604],[1114,1119,1121,3033],'direct','三司，后太府寺','980分出、983合院、其后再分；再分记端拱后／雍熙四年后，保留各主张，不补同一精确复置年。'),
    ([615],[1125],'review','机构层级与差遣用法待核','条首“差遗名”，正文又记专置提举司及附属机构。存在机构与官职混用，不能只凭原Entities.type决定第二层。'),
    ([621],[1130],'direct','三司','1006年冬创置并隶三司；季节精度，不补某月某日，终点未详。'),
    ([3010],[2835],'direct','三司（987年语境待核）','直属有据，987始置处于三部分治期；寺务司官兼领不证明机构隶寺务司。'),
    ([3096],[2901],'collective','三司，后司农寺','条目涵盖东、西、大通门等水磨务。作为类组；不把泛称与实例重复计数。'),
    ([3114,3115,3116],[2901],'direct','三司，后司农寺','作为水碾磨务实例保留先后归属证据。970／990为设置时间，不自动等于隶三司起点。'),
    ([3093],[2916],'collective','三司，后提举司、司农寺','四园苑明确是四园总称；拆成员，保留解除隶属原文，无定年不放轴上结束点。'),
    ([3201],[2957],'direct','三司；此前左藏库使，此后太府寺、户部','先后归属明确，三司起点未详；“元丰后”保留时期精度，不能一律写成1082精确转隶。'),
    ([3190],[2973],'direct','三司，后太府寺','仅先后隶属；原文无“元丰改制前”的定年依据，数据库归一化时间不作为原文。'),
    ([3260],[2977],'direct','三司，后太府寺','960是建库时间，隶属起点未载；迁址、钥匙管理变化不自动改变机构隶属。'),
    ([3273],[2981,1061],'review','分隶太府寺与三司；另见文思院／户税案','1070年12月11日“拨入文思院后直隶三司”有结构层级歧义，与两税案辖务并读，不强置单一直属关系。'),
    ([3279],[2984],'direct','三司，后都提举市易司、太府寺','仅先后归属，交帐三司不是另一次始隶事件。'),
    ([3280],[2991],'direct','三司，后太府寺','1073年10月2日为改称都提举市易司的日期；不是自动确认的改隶日期。'),
    ([3414],[3033,1114],'review','三司、都大提举在京诸司库务司、太府寺','与粮料院E605同事对照，条目又总述分院后历史；不得把汇总对象一直画到南宋或与分院重复。'),
    ([3334],[3286],'collective','三司，后提举在京诸司库务司、将作监','条目在单司与东、西二司间转换；分期显示成员／合司，不固定当成单一实体。'),
    ([3687],[3241],'review','三司与提举在京诸司库务司（分隶）','“分隶”不是“先后隶”；管理分工未明。正文还对东染院并入时间有999／1003两说，不能用一条无争议转隶线。'),
    ([3713],[3259],'collective','三司，后提举在京诸司库务司','南、北为两个作坊；1070年改称东、西，逐一对应尚需证据，不自动按名称次序配对身份。'),
    ([3701],[3262],'direct','三司，后提举在京库务司、军器监','1004合三库为一是自身结构事件；不能直接作三司隶属开始。'),
    ([3810],[3269],'direct','三司，后军器监','976是始置时间；“熙宁后”仅给转属时期语境，不能偷换成1073或1082。'),
    ([3838],[3292],'review','三司与提举在京诸司库务司（分隶）','多重管理性质待核，不能转换成单一先后关系；1011并入竹木场另记自身结构。'),
    ([3782],[3294],'review','三司与提举在京库务司（分隶）','“先分隶”保留，982创置不证明单一直属三司始点。'),
    ([3844],[3296],'review','三司，后提举在京诸司库务司、将作监','先后关系有据，但东西退材场实例与时期未清；1006省监官、兼领不等于罢场或改隶事材场。'),
    ([3850],[3299],'collective','三司，后提举在京库务司、将作监','东西两务及受纳场转成西务需分期拆开；1007罢、1009恢复不证明前后每段直属三司。'),
]


def main():
    before = {str(p.relative_to(ROOT)): digest(p) for p in (DB,DICT)}
    c, s = connect(DB), connect(DICT)
    entities = {r['id']: dict(r) for r in c.execute('SELECT * FROM Entities')}
    entries = {}
    evidence = []

    def entry(eid):
        if eid not in entries:
            r = dict(s.execute('SELECT * FROM chapter1t12 WHERE id=?',(eid,)).fetchone())
            r['fields'] = json.loads(r['fields'] or '{}')
            entries[eid] = r
        return entries[eid]

    def quote(eid, field='text', fragment=None):
        r = entry(eid)
        value = r['text'] if field == 'text' else r['fields'][field]
        if fragment is None:
            fragment = value
        assert fragment and fragment in value, (eid,field,fragment)
        old = next((q for q in evidence if (q['entry_id'],q['field'],q['quotation']) == (eid,field,fragment)),None)
        if old:
            return old['id']
        qid = f'Q{len(evidence)+1:03}'
        evidence.append(dict(id=qid,entry_id=eid,title=r['title'],page=r['page'],field=field,quotation=fragment,
                             verification='exact_substring_in_dictionary',source_level='辞典正文／辞典转引；未另核所引古籍原本'))
        return qid

    raw = [dict(r) for r in c.execute('''SELECT r.*,a.entity_id source_entity_id,b.entity_id target_entity_id,
        a.time raw_source_time,b.time raw_target_time FROM Relationships r
        JOIN Timepoints a ON a.id=r.subject_id JOIN Timepoints b ON b.id=r.object_id
        WHERE a.entity_id IN (406,410) AND r.relation_type='上下级机构' ORDER BY r.id''')]
    for r in raw:
        r['citations'] = [dict(q) for q in c.execute("SELECT * FROM Citations WHERE target_table='Relationships' AND target_id=? ORDER BY id",(r['id'],))]
    targets = {r['target_entity_id'] for r in raw}
    assert len(raw)==75 and len(targets)==66
    audits = []
    for ids,eids,placement,parent,reason in AUDITS:
        refs = []
        for eid in eids:
            r = entry(eid)
            refs.append(quote(eid))
            # Retain all original fields for review; no automatic semantic inference.
            for key,value in r['fields'].items():
                if isinstance(value,str) and value:
                    refs.append(quote(eid,key))
        for eid in ids:
            audits.append(dict(id=f'A-E{eid}',source_entity_id=eid,title=entities[eid]['title'],
                original_type=entities[eid]['type'],placement=placement,immediate_parent=parent,
                decision=reason,evidence=refs,source_relationship_ids=[r['id'] for r in raw if r['target_entity_id']==eid],
                assertion_ids=[],event_ids=[]))
    assert len(audits)==66 and {a['source_entity_id'] for a in audits}==targets

    events=[]
    def event(key,label,time,participants,eid,field,fragment,consequence,raw_ids=(),precision='原文精度',calendar=None):
        q=quote(eid,field,fragment)
        obj=dict(id=key,label=label,time=dict(label=time,precision=precision,calendar=calendar,calendar_system='历史纪年；月日未转公历'),
            participants=participants,evidence=[q],source_timepoint_ids=list(raw_ids),relation_consequence=consequence)
        events.append(obj)
        for a in audits:
            if a['source_entity_id'] in participants:a['event_ids'].append(key)
        return key

    # Complete routing of the 33 original L2 candidates; one event can have several consequences.
    gou=[
        ('G972','盐铁、户部勾院合一','972年12月',[543,547,550], '②开宝五年（972）十二月，盐铁、户部二勾院合并为盐铁、户部勾院，度支勾院仍为一院',1105),
        ('G980','三部勾院合为三司勾院','980年10月',[543,545,547,550,411],'③太平兴国五年（980）十月，三部勾院合而为一，称三司勾院',1106),
        ('G986','勾院再分三院','986年8月',[411,543,545,547],'④雍熙三年（986）八月，又分为盐铁勾院、度支勾院、户部勾院',1107),
        ('G992','三部勾院合为三司都勾院','992年7月1日',[543,545,547,551],'⑤淳化三年七月一日，三部勾院合为三司都勾院',1108),
        ('G993M5','都勾院分为三部勾院','993年5月',[551,543,545,547],'⑥淳化四年五月又分为三部勾院',1109),
        ('G993M10','三部勾院改置左右计勾院','993年10月—994年12月的安排',[543,545,547,552,553],'⑦淳化四年十月至五年十二月，罢三部勾院为左计勾院、右计勾院',None),
        ('G994','再分为三部勾院','994年12月25日',[552,553,543,545,547],'⑧淳化五年十二月二十五日又分为三部勾院',1110),
        ('G996','复并为三司都勾院','996年10月27日',[543,545,547,551],'⑨至道二年（996）十月二十七日复并三部勾院为三司都勾院',1111),
        ('G997','复分三部勾院','997年11月5日',[551,543,545,547],'⑩至道三年十一月五日复分为三部勾院',1112),
        ('G1003','三部勾院合为一院','1003年7月16日',[543,545,547,411],'⑪咸平六年（1003）七月十六日，三部勾院合为一院',1113),
        ('G1074','三部勾院再合为都勾院','1074年',[543,545,547,551],'⑫熙宁七年（1074），又合盐铁、度支、户部三勾院为三司都勾院',1114)]
    for key,label,time,ps,frag,tid in gou:
        event(key,label,time,ps,1067,'职源与沿革',frag,'结构变化有据；直接上级及与统一三司阶段的对应另核，不直接生成隶属起止。',[] if tid is None else [tid])
    event('Q985','三部分置征欠司','985年',[575],1096,'职源','雍熙二年（985），三司盐铁、度支、户部三部始各置征欠司','三部各置，作为下一层实例；不是一个统一直属司。',[1163])
    event('Q1022','征欠司改名蠲纳司','1022年',[575,576],1097,'职源','乾兴元年（1022），避仁宗赵祯讳，改征欠司为蠲纳司','名称变更本身不切断隶属；多实例对应保留待核。',[1166])
    event('Q1025','蠲纳司改名理欠司','1025年6月26日',[576,415],1098,'职源与沿革','①天圣三年（1025）六月二十六日改三司蠲纳司为理欠司','纯改名不生成隶属起止端点。',[1167])
    event('P991','三部凭由司合为都凭由司','991年',[580,416],1102,'职源与沿革','淳化二年(991)合三司三部凭由司为三司都凭由司','合置有据；991处于三部分治期，统一三司直属边界待核。',[1175])
    event('P996','都理欠司、凭由司合并／并归','996年闰7月',[415,416,582],1105,'text','北宋太宗至道二年闰七月，并都理欠司、凭由司为一司','结合并归与后续隶理欠司记录；不自动判凭由司灭亡或新身份出生。',[1179])
    events[-1]['evidence'] += [quote(1102,'职源与沿革','至道二年(996)，都凭由司并归都理欠司'),quote(1096,'别称')]
    event('B998','勾簿司始置','998年',[579],1101,'职源与沿革','咸平元年(998)始置','设司事实明确；统一三司在998的上级身份语境待核。',[1185])
    event('B1007','勾簿司罢废','1007年',[579],1101,'职源与沿革','景德四年（1007）废罢','本司罢，若对应隶属关系当时有效，则关系终止；不补998—1007无争议直属长线。')
    event('Y1019','在三司置承受御宝凭由司','1019年1月',[588],1106,'职源与沿革','天禧三年（1019）正月，罢入内内侍省御宝凭由司，在三司置承受御宝凭由司','可画三司→承受御宝凭由司的开始端点；旧司与新司身份连续未定。',[1194])
    event('Y1084','承受御宝凭由司归入内内侍省','1084年8月',[588],1106,'职源与沿革','元丰七年（1084）八月归隶入内内侍省管','1082—1084上级未明；1084只确认接收方归属，不能当作三司隶属终点。')
    event('H1051','河渠司始置','1051年5月23日',[417],1107,'职源与沿革','北宋皇祐三年五月二十三日始置','直属关系开始。',[1196],calendar=[1051,5,23])
    event('H1058','罢河渠司，代以都水监','1058年11月22日',[417],1107,'职源与沿革','嘉祐三年十一月二十二日罢，代之以都水监','三司→河渠司关系结束；都水监不据此作为三司下级。',calendar=[1058,11,22])
    event('T975','推勘院始置','975年11月10日',[600],1110,'职源与沿革','太祖开宝八年(975)十一月十日始置','直属开始端点。',[1202],calendar=[975,11,10])
    event('TEND','推勘院不久罢','975始置后不久，确切时间未详',[600],1110,'职源与沿革','不久即罢院','不可把不久罢强制落在975年；未定年结束保留注记。')
    event('L980','粮料院分为三院','980年1月28日',[605,602,603,604],1114,'职源与沿革','②太平兴国五年正月二十八日粮料院一分为三院：诸司粮料院、马军粮料院、步军粮料院','旧单院关系结束，三个分院关系开始；后续直属全段须结合其他来源。',[1214],calendar=[980,1,28])
    event('L983','马军、步军粮料院合院','983年，月日未详',[603,604,606],1114,'职源与沿革','③太平兴国八年，合马军粮料院与步军粮料院为马步军粮料院','合院有据，与同年三司分治先后未定；不把两事件合并。')
    event('LRESPLIT','马、步粮料院再分','端拱后／雍熙四年后，来源表述有异',[603,604,606],1114,'职源与沿革','④端拱（988—989）后，马、步粮料院复分为二院','保留两个时间约束，均不是确切再分日期；不用中点，不补990年。')
    events[-1]['evidence'].append(quote(3033,'职源与沿革','雍熙四年后又分为三粮料院'))
    event('L1082','三粮料院归太府寺','罢三司时；据三司条定位1082年5月',[602,603,604],1114,'职源与沿革','直至罢三司，三粮料院归隶太府寺','终止对三司的归属，接收方太府寺；中间库务司管理时期另核。')
    events[-1]['evidence'].append(quote(978,'职源与沿革','元丰五年五月行新官制，罢三司归户部'))
    event('Z1072','置提举帐勾磨勘司','1072年11月11日',[615],1125,'职源与沿革','熙宁五年（1072）十一月十一日始置','先区分差遣与机构，暂作待核结构注记。',[1252])
    event('Z1080','罢提举帐勾磨勘司','1080年',[615],1125,'职源与沿革','元丰三年罢','对象类型待核，不画三司罢废。',[1253])
    event('J1006','金耀门书库创置','1006年冬',[621],1130,'职源','北宋景德三年冬创置','直属关系开始具季节精度，不转成某日。',[1263])
    event('K1075END','开拆司曾罢','1075年内，12月12日复置以前',[418],1085,'职源与沿革','熙宁八年曾废罢，十二月十二日复置','罢有据，月日未详；以结束时间约束表达，不补全年停置。')
    event('K1075RESTORE','开拆司复置','1075年12月12日',[418],1085,'职源与沿革','十二月十二日复置','可画恢复隶属起点，前后不连线。',calendar=[1075,12,12])
    event('U992','主辖支收司始置','992年11月',[413],1094,'职源','淳化三年（992）十一月，始置','展开都磨勘司后绘其下属开始。')
    event('U1001','拘收司始置','1001年8月',[414],1095,'职源','咸平四年（1001）八月始置','展开都磨勘司后绘其下属开始。')
    event('W1070','斗秤务拨入文思院后直隶三司','1070年12月11日',[3273],2981,'text','熙宁三年十二月十一日拨入文思院后直隶三司','原文的直属主语与中间层级待核；不生成确定的三司直接隶属起点。')
    event('S1073','京师市易务改称都提举市易司','1073年10月2日',[3280],2991,'职源','六年十月二日，改为都提举市易司','事件是改称／改制，不能用这个日期代替隶三司起点。',[6598])

    dates={
        'G972':(972,12,None),'G980':(980,10,None),'G986':(986,8,None),'G992':(992,7,1),
        'G993M5':(993,5,None),'G994':(994,12,25),'G996':(996,10,27),'G997':(997,11,5),
        'G1003':(1003,7,16),'G1074':(1074,None,None),'Q985':(985,None,None),'Q1022':(1022,None,None),
        'Q1025':(1025,6,26),'P991':(991,None,None),'P996':(996,7,None),'B998':(998,None,None),
        'B1007':(1007,None,None),'Y1019':(1019,1,None),'Y1084':(1084,8,None),'H1051':(1051,5,23),
        'H1058':(1058,11,22),'T975':(975,11,10),'L980':(980,1,28),'L983':(983,None,None),
        'L1082':(1082,5,None),'Z1072':(1072,11,11),'Z1080':(1080,None,None),
        'K1075RESTORE':(1075,12,12),'U992':(992,11,None),'U1001':(1001,8,None),
        'W1070':(1070,12,11),'S1073':(1073,10,2)}
    for e in events:
        t=e['time']
        t['gregorian_date']=None
        t['is_leap_month']=e['id']=='P996'
        t['raw_evidence_ids']=e['evidence']
        if e['id'] in dates:
            date=dates[e['id']];t['calendar']=list(date)
            t['precision']='day' if date[2] is not None else 'month' if date[1] is not None else 'year'
            t['kind']='dated_event'
            t['basis']='cross_reference_inference' if e['id']=='L1082' else 'historical_reign_year_mapping'
        elif e['id']=='J1006':
            t.update(kind='season',precision='season',calendar=[1006,None,None],season='冬')
        elif e['id']=='G993M10':
            t.update(kind='arrangement_period',precision='month_range',bounds=[[993,10,None],[994,12,None]],
                     note='原文给左右计勾院安排的时期；不是把整个时期当作改置事件的日期范围。')
        elif e['id']=='K1075END':
            t.update(kind='event_time_constraint',precision='range',year=1075,before_event_id='K1075RESTORE',
                     note='1075年内且复置之前，未补具体罢废日。')
        elif e['id']=='TEND':
            t.update(kind='relative_undated',precision='relative',after_event_id='T975',relation='不久后')
        elif e['id']=='LRESPLIT':
            t.update(kind='multiple_source_constraints',precision='relative',claims=[
                dict(evidence_id=e['evidence'][0],relation='端拱后',reign_context=[988,989]),
                dict(evidence_id=e['evidence'][1],relation='雍熙四年后',year_context=987)],
                note='两个下界表述并不互斥；都不能推出确切复分年份。')
        else:raise AssertionError(e['id'])

    assertions=[]
    def assertion(key,eids,parent,kind,label,refs,draw,start=None,end=None,start_event=None,end_event=None,reason='',basis='explicit',extra=None):
        obj=dict(id=key,source_entity_ids=eids,parent=parent,relation_type='机构隶属',extent_kind=kind,
            period_label=label,start=start,end=end,start_event_id=start_event,end_event_id=end_event,
            evidence=refs,render=draw,basis=basis,reason=reason,independent_of_entity_lifespan=True)
        if extra:obj.update(extra)
        assertions.append(obj)
        for a in audits:
            if a['source_entity_id'] in eids:a['assertion_ids'].append(key)
        return obj

    qthree=quote(1004,'text','①宋初至太平兴国八年（960—983）三月，咸平六年六月至元丰五年五月（1003—1082），盐铁、度支、户部三部为三司的分部，均不置使。')
    qsplit=quote(978,'职源与沿革','太平兴国八年三月七日，分三司为三部治事')
    qend=quote(978,'职源与沿革','元丰五年五月行新官制，罢三司归户部')
    # The early period is attested, not a precise establishment at year 960.
    for eid in [407,408,409]:
        assertion(f'D{eid}-EARLY',[eid],'三司','attested_period','宋初已属—983年3月7日分治',[qthree,qsplit],
            'period_segment',start=dict(label='宋初',precision='period',boundary_role='already_attested',calendar=None),
            end=dict(label='983年3月7日',precision='day',boundary_role='relationship_end',calendar=[983,3,7]),
            end_event='SS-983-SPLIT',reason='不在960画新建隶属圆点；三部分治表示不再受统一三司统辖，并非机构罢废。')
        assertion(f'D{eid}-LATE',[eid],'三司','closed_interval','1003年6月丁亥—1082年5月',[qthree,qend,quote(1004,'text','丁亥，始并盐铁、度支、户部为一使。')],
            'period_segment',start=dict(label='1003年6月丁亥',precision='sexagenary_day',boundary_role='relationship_start',calendar=[1003,6,None]),
            end=dict(label='1082年5月',precision='month',boundary_role='relationship_end',calendar=[1082,5,None]),
            start_event='SS-1003-REUNITE',end_event='SS-1082-END',reason='月日仍为历史历法，丁亥未换算成月内数字日期。')
        assertion(f'D{eid}-993',[eid],'三司／总计司','conflicting_period','993年5月统合说与分治至10月说并存',[quote(978,'职源与沿革'),quote(1004)],
            'review_annotation',reason='不把三部在总计司阶段的结构自动恢复成三条直接隶属线；需核左、右计与三部配置。')
    qtotal=quote(982)
    for eid,entry_id in [(427,983),(428,984)]:
        assertion(f'LR{eid}',[eid],'总计司〔三司第二统合阶段〕','closed_interval','993年10月16日—994年12月24日',
            [qtotal,quote(983),quote(entry_id)],'period_segment',
            start=dict(label='993年10月16日',precision='day',calendar=[993,10,16],boundary_role='relationship_start'),
            end=dict(label='994年12月24日',precision='day',calendar=[994,12,24],boundary_role='relationship_end'),
            start_event='SS-993-RENAME',end_event='SS-994-SPLIT',basis='explicit_cross_reference' if eid==427 else 'cross_reference_inference',
            reason='左计置废同总计司；右计据参左计及左右计共置记载采用同段，须显示交叉参照推定。')
    assertion('RIVER',[417],'三司','closed_interval','1051年5月23日—1058年11月22日',[quote(1107),quote(1107,'职源与沿革')],
        'period_segment',start=dict(label='1051年5月23日',precision='day',calendar=[1051,5,23],boundary_role='relationship_start'),
        end=dict(label='1058年11月22日',precision='day',calendar=[1058,11,22],boundary_role='relationship_end'),
        start_event='H1051',end_event='H1058',reason='专条隶三司，起讫齐全；依无中途改隶记载的条目连续叙述采用关系段。',basis='entry_continuity_inference')
    # Endpoint-only claims do not license drawing a ray to the viewport edge.
    for key,eid,parent,label,date,event_id,entry_id,field in [
        ('TREVIEW',600,'三司','975年11月10日',[975,11,10],'T975',1110,'职源与沿革'),
        ('YBEGIN',588,'三司','1019年1月',[1019,1,None],'Y1019',1106,'职源与沿革'),
        ('JBEGIN',621,'三司','1006年冬',None,'J1006',1130,'职源'),
        ('KRESTORE',418,'三司','1075年12月12日',[1075,12,12],'K1075RESTORE',1085,'职源与沿革'),
        ('UBEGIN',413,'三司都磨勘司','992年11月',[992,11,None],'U992',1094,'职源'),
        ('CBEGIN',414,'三司都磨勘司','1001年8月',[1001,8,None],'U1001',1095,'职源')]:
        assertion(key,[eid],parent,'open_boundary',label+'起，终点未定',[quote(entry_id),quote(entry_id,field)],'endpoint_only',
            start=dict(label=label,calendar=date,precision='season' if date is None else 'month' if date[2] is None else 'day',boundary_role='relationship_start'),
            start_event=event_id,basis='explicit' if eid==588 else 'entry_context_inference',reason='起点有据；不因终点未知而延伸到1082或画面边界。')
    assertion('Y-GAP',[588],'1082—1084的直接上级未知','source_gap','1082罢三司—1084年8月归内侍省',
        [quote(1106,'职源与沿革'),qend],'review_annotation',reason='三司终止是最迟约束，不证明该司一直隶三司至1082；也不补1082临时上级。')
    assertion('GOU-980',[411],'三司（条目用语）','source_interval_with_context_conflict','980年10月—986年8月',
        [quote(1076),qsplit],'review_annotation',reason='这是合院阶段的直接记述，但983—986与统一三司阶段不吻合。先保存来源主张，不画成已确认的焦点隶属段。')
    assertion('GOU-MISSING',[411,551],'三司','source_gap','1003年合一之后—1074年再合之前',
        [quote(1067,'职源与沿革')],'review_annotation',reason='1074再合意味着中间曾分；具体分置何时未载，不推断1003—1074一直合一。')
    assertion('LIANG-ORIGIN',[605],'三司','attested_period','宋初已属—980年1月28日分三院',
        [quote(1114),quote(1114,'职源与沿革'),quote(3033,'职源与沿革')],'period_segment',
        start=dict(label='宋初',precision='period',calendar=None,boundary_role='already_attested'),
        end=dict(label='980年1月28日',precision='day',calendar=[980,1,28],boundary_role='relationship_end'),
        end_event='L980',reason='只绘原单院阶段；E3414保留为对照来源，未合并数据库身份。',basis='entry_continuity_inference')
    for eid in [602,603,604]:
        assertion(f'LIANG-{eid}',[eid],'三司','multiple_stage_claims','980分出；983合分及其后恢复；罢三司时归太府寺',
            [quote(1114,'职源与沿革'),quote(3033),quote(3033,'职源与沿革')],'review_annotation',reason='每次合分独立保存，983年内先后、复分时间和中间库务司管理未明；暂不贯穿全期。')
        assertion(f'LIANG-{eid}-BEGIN',[eid],'三司','open_boundary','980年1月28日分出，开始隶属三司',
            [quote(1114),quote(1114,'职源与沿革')],'endpoint_only',
            start=dict(label='980年1月28日',precision='day',calendar=[980,1,28],boundary_role='relationship_start'),
            start_event='L980',basis='entry_context_inference',reason='初分时隶属有据；开始端点不许可连接到1082。')
        assertion(f'LIANG-{eid}-END',[eid],'三司','open_boundary','罢三司时，归隶太府寺',
            [quote(1114,'职源与沿革'),qend],'endpoint_only',
            end=dict(label='1082年5月〔据罢三司同步定年〕',precision='month',calendar=[1082,5,None],boundary_role='relationship_end'),
            end_event='L1082',basis='cross_reference_inference',reason='据粮料院条的终点主张定位；中间隶属库务司的时期未明，不能把本端点反向补成连续关系。')
    # Non-dated relation statements are useful data, not missing objects.
    for a in audits:
        if a['assertion_ids']:continue
        kind = 'undated_membership' if a['placement'] in ('direct','nested') else 'classification_review'
        assertion('U-E'+str(a['source_entity_id']),[a['source_entity_id']],a['immediate_parent'],kind,'关系存在或归属语境有据；起讫另核',
            a['evidence'],'undated_record' if kind=='undated_membership' else 'review_annotation',reason=a['decision'])

    # Add genuinely omitted members as source-derived candidates, without forged DB edges.
    supplements=[]
    for ids,eid,parent,why in [
        ([606],1114,'三司语境，精确时期待核','补入马步军合院参与者；原三司75条直接候选边中没有此对象。'),
        ([569],1092,'开拆司','补入帐籍司；991设置、993兼领不自动等于993新建隶属。'),
        ([3129,3130,3131,3132],2916,'三司，后提举司、司农寺','四园成员替代统称行；只有集体归属证据，没有各自精确起讫。'),
        ([3711,3712],3259,'三司，后提举在京诸司库务司','南北作坊拆两成员；不强行对应后来的东西作坊身份。'),
        ([3561,3562],3286,'三司，后提举在京诸司库务司、将作监','东西八作司按分合阶段显示；总条不能额外画第三条并行生命线。'),
        ([3851,3852],3299,'三司，后提举在京库务司、将作监','东西窑务拆成员；1007罢、1009复置／受纳场改置需要不同身份判断。'),
        ([3264],2978,'三司度支部百官案','药蜜库为更深层关系，不放三司直接下属主列表。')]:
        for eid2 in ids:
            supplements.append(dict(id=f'S-E{eid2}',source_entity_id=eid2,title=entities[eid2]['title'],parent=parent,
                evidence=[quote(eid)],decision=why,source_relationship_ids=[],edge_status='source_derived_not_claimed_as_database_edge',render='expanded_context_no_invented_dates'))

    comp=json.loads((HERE.parent/'record-comparison/comparison-data.json').read_text())
    original=next(v for v in comp['cases'] if v['id']=='E406')
    focal=[r for r in original['records'] if r['origin']=='focal' and 'L2' in r['destinations']]
    coverage=[]
    # Remaining affiliation-only TPs have no independently confirmed start event.
    tp_entity={6453:3201,6531:3190,6548:3260,6579:3279,6598:3280,6817:3414,7831:3687,7911:3713,7977:3701,8055:3810}
    for r in focal:
        live = dict(c.execute('SELECT * FROM Timepoints WHERE id=?',(r['id'],)).fetchone())
        assert all(live[k]==r[k] for k in ['entity_id','time','event','quotation']),r['id']
        ev=[e['id'] for e in events if r['id'] in e['source_timepoint_ids']]
        ps=set(p for e in events if e['id'] in ev for p in e['participants'])
        if r['id'] in tp_entity:ps.add(tp_entity[r['id']])
        mapped=[a['id'] for a in audits if a['source_entity_id'] in ps]
        assert ev or mapped,r['id']
        coverage.append(dict(timepoint_id=r['id'],original_time=r['time'],original_event=r['event'],
            event_ids=ev,audit_ids=mapped,status='reviewed_routing_with_explicit_uncertainty'))

    external=json.loads((HERE.parent/'sansi-first-layer/data.json').read_text())
    known_events={e['id'] for e in events}|{e['id'] for e in external['events']}
    known_q={q['id'] for q in evidence}
    for a in assertions:
        assert a['evidence'] and set(a['evidence'])<=known_q
        for key in ['start_event_id','end_event_id']:
            assert not a[key] or a[key] in known_events,(a['id'],a[key])
        if a['render']=='period_segment':
            assert a['start'] and a['end']
            assert a['start']['boundary_role'] in ('already_attested','relationship_start')
        if a['render']=='endpoint_only':assert (a['start'] is None)!=(a['end'] is None)
    assert len(coverage)==33
    assert len({e['id'] for e in events})==len(events)
    assert not any(a['render']=='period_segment' and a['source_entity_ids']==[588] for a in assertions)
    assert all(a['placement']=='nested' for a in audits if a['source_entity_id'] in [413,414,419,420,421,422])

    # Typed endpoint references are separate from readable parent/sequence prose.
    # Ambiguous candidates remain candidates, not multiple simultaneous parent edges.
    for a in assertions:
        eid=a['source_entity_ids'][0]
        parent_ids=([412] if eid in [413,414] else [418] if eid in [419,420,421,422] else
                    [427] if eid==552 else [428] if eid==553 else [415] if eid==416 else
                    [410] if eid in [427,428] else [406])
        ambiguous=eid in [411,415,576,543,545,547,550,551,582,615,3273,3687,3838,3782,3844]
        if a['extent_kind']=='classification_review' or a['id']=='Y-GAP':
            parent_ids=[]
        a['parent_ref']=dict(entity_ids=parent_ids,status='candidate_context' if ambiguous or not parent_ids else 'source_supported',
            note='目标是制度对象；source_entity_ids保留数据库记录映射。顺序归属与多个管理方见正文，不能把文字中的所有上级同时画边。')
        a['source_relationship_ids']=sorted({rid for audit in audits if audit['source_entity_id'] in a['source_entity_ids'] for rid in audit['source_relationship_ids']})
    linked_external=sorted({a[k] for a in assertions for k in ['start_event_id','end_event_id'] if a[k] and a[k].startswith('SS-')})
    unresolved=[
        dict(id='I993',kind='source_conflict',entities=[407,408,409],question='993年5月至10月三部统合／分治如何并存表述？总计司左右计与三部的关系如何配置？',evidence=[quote(978,'职源与沿革'),quote(1004),quote(982)]),
        dict(id='IGOU',kind='parent_identity_context',entities=[411,412,551,579,3010],question='983—1003分治期内的“三司”是统称、共同管理体系还是另有统合机构？',evidence=[quote(1004),quote(1076),quote(1078),quote(1101,'职源与沿革'),quote(1083,'职源'),quote(2835,'职源')]),
        dict(id='IGOU-GAP',kind='missing_transition',entities=[411,551],question='1003合勾院之后，何时再次分院，以至1074再合？',evidence=[quote(1067,'职源与沿革')]),
        dict(id='IQ',kind='instance_identity',entities=[575,576,415,416,582],question='三部分设、都司、并归后的名称与机构身份如何逐一对应？996“理欠司”为追称，不能认定当时已用此名。',evidence=[quote(1096,'别称'),quote(1098,'职源与沿革'),quote(1105)]),
        dict(id='IY',kind='source_gap',entities=[588],question='1082罢三司至1084归内侍省间的隶属是什么？不得画作持续直属三司。',evidence=[quote(1106,'职源与沿革'),qend]),
        dict(id='IL',kind='time_constraints_and_parent_gap',entities=[605,3414,602,603,604,606],question='再分的“端拱后”与“雍熙四年后”是不同下界表述而非互斥日期；中间库务司管理期、原单院与汇总条目身份仍待核。',evidence=[quote(1114,'职源与沿革'),quote(3033),quote(3033,'职源与沿革')]),
        dict(id='IZ',kind='object_type',entities=[615],question='条首差遣称谓与正文提举司机构应拆为哪些对象？',evidence=[quote(1125),quote(1125,'职掌'),quote(1125,'编制')]),
        dict(id='IMULTI',kind='relation_semantics',entities=[3273,3687,3838,3782],question='分隶各方分别承担何种管理？斗秤务“拨入文思院后直隶三司”的主语及层级是什么？',evidence=[quote(2981),quote(3241),quote(3292),quote(3294)]),
        dict(id='IXI',kind='source_conflict',entities=[3687],question='西染院条的并入时间记为咸平二年与六年，分置时间也有开宝九年／太平兴国三年两种表述，需进一步校原书。',evidence=[quote(3241,'职源与沿革'),quote(3241,'简称')]),
    ]

    # Full-text discovery is retained as an index, never automatically converted into edges.
    discovery=[dict(r) for r in s.execute("SELECT id,title,page FROM chapter1t12 WHERE text LIKE '%三司%' OR fields LIKE '%三司%'")]
    raw_tps=[dict(r) for r in c.execute('SELECT * FROM Timepoints WHERE entity_id IN ('+','.join('?'*len(targets))+') ORDER BY id',sorted(targets))]
    c.close();s.close()
    after={str(p.relative_to(ROOT)):digest(p) for p in (DB,DICT)}
    assert before==after,'Source databases changed during read-only curation'
    counts=dict(raw_hierarchy_edges=len(raw),database_targets=len(targets),original_L2_records=len(coverage),
        supplemented_members=len(supplements),events=len(events),relation_assertions=len(assertions),
        render_modes=dict(Counter(a['render'] for a in assertions)),placements=dict(Counter(a['placement'] for a in audits)),
        dictionary_entries=len(entries),quotation_fragments=len(evidence))
    data=dict(schema_version=1,status='本轮候选范围已逐项判读；绘图许可逐条给出，待核项未伪造为确定关系',
        focus=dict(entity_ids=[406,410],title='三司统合建制沿革组',identity_rule='总计司仅在第二阶段作为名称状态；不合并三部、统称或跨停置阶段身份'),
        scope='75条三司／总计司出向上下级候选边、66个数据库目标、原33条L2记录，补查专条及13个成员。不是全库所有深层关系的最终审校。',
        line_semantics='上级机构→下级机构的有效关系；与机构存续、官员兼领、职掌监管分别存储',
        counts=counts,audits=audits,relation_assertions=assertions,events=events,supplemented_members=supplements,unresolved=unresolved,
        referenced_first_layer_events=[dict(id=e['id'],label=e['label'],time=e['time'],
            source_file='../sansi-first-layer/data.json',source_event_id=e['id']) for e in external['events'] if e['id'] in linked_external],
        identity_links=[dict(source_entity_id=576,target_entity_id=415,event_id='Q1025',kind='same_identity_name_change',
            scope='1025年此项改名中的蠲纳司→理欠司；不自动解决更早三部分设实例',evidence=[quote(1098,'职源与沿革')]),
            dict(source_entity_id=575,target_entity_id=576,event_id='Q1022',kind='same_identity_name_change_with_unresolved_instance_mapping',
            scope='改名不变身份，但E575覆盖三部分设，禁止全局合并为一个机构',evidence=[quote(1097,'职源')]),
            dict(source_entity_id=605,target_entity_id=3414,kind='related_account_identity_unresolved',scope='共同粮料院沿革组；分院后E3414的概括用法需另拆',evidence=[quote(1114,'职源与沿革'),quote(3033,'职源与沿革')])],
        original_record_coverage=coverage,evidence=evidence,
        rendering_contract=dict(default_rows='placement=direct且关系证据明确；其余按展开／待核／统称／排除处理；direct并不自动许可长线',
            segment_rule='仅render=period_segment画段；起点为already_attested时无开始圆点。basis含inference必须保留推定说明。',
            endpoint_rule='endpoint_only只画有据的开始或结束端点与文字，不向未知另一端延伸；季节、时期和干支日期不得补精确公历坐标。',
            unknown_rule='undated_record进入未定年区；review_annotation保留问题说明，不自动补段。',
            event_rule='同年不自动归组；改名不切断隶属；主图直接标事件文字，结构详情再画合分完整关系。',
            collective_rule='collective作组标题，成员分别显示；同一时段不同时画统称行和成员行。'),
        provenance=dict(source_hashes=before,database_access='mode=ro; before/after SHA256 identical',baseline_commit='0cab3e2',
            entry_evidence_level='逐字核对本地辞典；没有宣称重新核对辞典所引古籍',method='具名案例的显式判断，不以数据库日期、event_type或共享引用自动推出关系有效期'))
    def write(name,obj):
        (HERE/name).write_text(json.dumps(obj,ensure_ascii=False,indent=2)+'\n')
    write('data.json',data)
    write('source-entries.json',sorted(entries.values(),key=lambda x:x['id']))
    web=HERE.parent/'record-comparison/second-layer'
    web.mkdir(parents=True,exist_ok=True)
    for name,obj in [('data.json',data),('sources.json',sorted(entries.values(),key=lambda x:x['id'])),('raw-relations.json',raw)]:
        (web/name).write_text(json.dumps(obj,ensure_ascii=False,indent=2)+'\n')
    write('raw-records.json',dict(hierarchy_edges=raw,candidate_entity_timepoints=raw_tps,original_L2_records=focal,
        dictionary_discovery_index=discovery,discovery_note='全文含三司的检索索引，含官职、散阶等噪声；不代表全部为机构关系'))
    out=io.StringIO();writer=csv.writer(out,lineterminator='\n')
    writer.writerow(['对象ID','对象','绘图去向','直接上级','判读结论','证据词条','原关系ID','关系断言ID'])
    labels={'direct':'直接下属候选','nested':'展开下一级','collective':'统称分组','review':'待核区','context':'制度背景','exclude':'不画机构行'}
    for a in audits:
        writer.writerow([a['source_entity_id'],a['title'],labels[a['placement']],a['immediate_parent'],a['decision'],
            '、'.join(map(str,sorted({q['entry_id'] for q in evidence if q['id'] in a['evidence']}))),
            '、'.join(map(str,a['source_relationship_ids'])),'、'.join(a['assertion_ids'])])
    (HERE/'review.csv').write_text('\ufeff'+out.getvalue())
    lines=['# 三司第二层：逐项审查表','',f'本轮核对 {len(raw)} 条候选边、{len(audits)} 个数据库对象；33 条原第二层候选记录全部有去向。','',
        '“直接下属候选”表示直属记载成立，不表示起讫已齐全。每条线能否绘制由 data.json 的 render 决定。','',
        '| 对象 | 去向 | 直接上级 | 判读 | 辞典条目 |','| --- | --- | --- | --- | --- |']
    for a in audits:
        refs=sorted({q['entry_id'] for q in evidence if q['id'] in a['evidence']})
        lines.append(f'| E{a["source_entity_id"]} {a["title"]} | {labels[a["placement"]]} | {a["immediate_parent"]} | {a["decision"]} | '+', '.join('#'+str(i) for i in refs)+' |')
    lines+=['','## 可绘关系段','', '| 关系 | 时段 | 起止性质与依据 |','| --- | --- | --- |']
    for a in assertions:
        if a['render']=='period_segment':
            names='、'.join(entities[i]['title'] for i in a['source_entity_ids'])
            lines.append(f'| {a["parent"]} → {names} | {a["period_label"]} | {a["reason"]} 依据类型：{a["basis"]} |')
    lines+=['','## 事件目录','', '| 事件 | 时间 | 隶属后果 |','| --- | --- | --- |']
    for e in events:lines.append(f'| {e["id"]} {e["label"]} | {e["time"]["label"]} | {e["relation_consequence"]} |')
    (HERE/'review.md').write_text('\n'.join(lines)+'\n')
    print(json.dumps(counts,ensure_ascii=False,indent=2))


if __name__=='__main__':main()
