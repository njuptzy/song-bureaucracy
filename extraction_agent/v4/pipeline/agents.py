"""V4 agents use isolated, read-only source packets and return data, never SQL."""
import json
import os
from pathlib import Path
import time

from dotenv import load_dotenv
from extraction_agent.graph.contract import relation_endpoint_error
from extraction_agent.llm_client import SimpleLLMClient


def client():
    load_dotenv(Path(__file__).resolve().parents[2] / ".env")
    return SimpleLLMClient(model="gpt-6-sol", api_key=os.environ["SUB2API_API_KEY"],
                           base_url=os.environ.get("SUB2API_URL") or "https://sub2api.zywingspan.com/v1/chat/completions",
                           timeout=240, max_retries=3)


def dump(value):
    return json.dumps(value, ensure_ascii=False, separators=(",", ":"))


CHANGE_RULES = """记录变化时，先判断变的是哪一件事
第 2 列如何选择“实体状态”
“实体状态”记录一个机构或官职在某一时期是否存在、何时设立或罢废，以及它本身的名称、品级或制度性质是否改变。首次见载也属于实体状态，但只能证明当时存在。
记录它承担什么职责，选“职事”。记录谁管谁、官职归哪里、某机构为某官职设多少员，或两个对象如何承继，分别选对应的关系类别。同一句话涉及多种事实时分行写，每行只选一类。
填写“实体状态”时，第 1 列写该机构或官职的编号，第 3 列填空字符串 ""，第 9 列同时填写 event_type 和 effect。
event_type 表示单个机构或官职本身发生了什么。effect 表示它的存续。action 表示双方关系或职责的动作。下列编号仅供核对，不填入输出。每项只写有证据的内容。原文只说明当时的情况时，实体状态记录用 record 与 attest，关系和职事用 attest。前后持续存在用 preserve，只有背景信息用 ignore。

A　机构和官职的存续与承继
1 设置　初设时填写实体状态记录，event_type 用 establish，effect 用 activate。原建制曾经终止且明确复设才用 restore 与 activate。保留中间停罢的时间。
2 罢废　只有明确撤销建制才记录罢废，用 abolish 与 deactivate。仅失去部分职责或不再隶属某一上级，不能推断罢废。
3 至 9 的承继关系填“前后演变”，action 用 evolve。每行只连有据的来源和后继。来源的 a_effect 按证据填 deactivate 或 preserve，后继的 b_effect 填 activate 或 preserve。只知承继、存续未明时保留见载，不能猜新设或废止。
3 机构改置　旧制终止，新制承继。多方变革只填原文能证明的对应关系。
4 分出独立机构　原机构继续存在，分出的新机构独立。新设直属下级应分别记录设置和建立隶属。
5 整体拆分　原机构终止，分别写出每个新机构与原机构的承继关系。
6 职位分拆　原职位分成多个职位，记清原职是否保留。单纯增加人数只改员额。
7 并入既有机构　被并方终止，接收方此前已存在且继续存在。
8 合成新机构　多个原机构终止，共同组成此前不存在的新机构。
9 职位合并　若干职位合成同一职位。一个人兼任多个职位不能证明职位合并。

B　机构的统属
10 划为下属　类别填“上下级机构”，先写上级再写下级。明确建立关系才用 attach。
11 转为独立　解除原关系用 detach。另有独立依据才填 independent 为 true。只知原关系结束时，后续上级仍然未知。
12 改隶　同一下属从旧上级转到新上级，分别填旧关系 detach 和新关系 attach，保留能证明是同次调整的引文。
13 多头统属与兼管　同期正式归多个上级管，每条正式关系填 control_mode 为 dual，分别记增减。先后改隶不可算多头。机构兼管另填“兼管”，兼管方在前，建立用 assign，解除用 revoke。

C　职责与编制
职事的简述只填职责的具体内容和范围。同一项职事的名称保持一致。原文明示交接才记移交，不能凭时间相近拼接。
14 机构职事增减　类别填“职事”，只写承担机构。增掌用 assign，罢掌用 revoke。
15 机构移交与共掌　填“职事”。transfer 先写移出方再写接收方。share 先写原掌方再写新加入方。unshare 先写继续掌管方再写退出方。静态同掌写双方，用 attest。
16 官职职事增减　只写承担官职，取得或失去职责分别用 assign 或 revoke。
17 官职移交与共掌　双方均为官职，顺序与动作同第 15 项。
18 增置职位　“编制隶属”先写机构再写官职，增设用 assign。只有另有官职创设证据才同时记设置。
19 省罢职位　撤除此机构内的岗位用 revoke，不连带撤销别处的同名职位。
20 官职兼领与兼任　官职兼领机构填“兼管”，官职在前。官职兼任他职填“官职兼任”，本职在前。建立用 assign，解除用 revoke。
21 官职归属变更　原职位延续时，同次记录旧机构撤去编制 revoke 和新机构接收 assign。同名新职与旧职身份不同，分别编号。

D　身份延续时的属性变化
变化前后的值分别写在 before 和 after，保留原文限定语。记录属性变化时，effect 用 preserve。原文只列属性时记状态，不推断发生了变化。
22 机构改名　同一机构用原编号，event_type 填 rename，简述写出前后名称。
23 官职改称　同一职位用原编号和 rename，区分别称、异写和正式改称。
24 员额变化　在同一条“编制隶属”上用 quota_change，quota 填新员额原话。须区分同口径人数增减和有无定额的改变。无定额不能写成零。静态员额只填 quota。quota_scope 可填 per_office（每职）、institution_total（全机构）、per_sub_unit（每下属）、indeterminate（不定）、unrecorded（未载）。
25 品级与性质变化　同一官职品级改变用 grade_change，新品级填 grade。制度性质改变用 nature_change，新性质填 nature。两项同时变化分两行。静态品级或性质只填 grade 或 nature。nature 只填有据的职事官、差遣、寄禄官、职名、勋爵、吏役，无法对应时保留原文，不强行归类。"""


READ = """请通读当前辞典词条的正文和全部栏目。整理有原文依据的制度事实，让读者能按时间查清机构的上下级、内部编制和沿革。每项判断都要能追溯到本条原文。

一、确定记载的对象
区分机构、官职和职事。每个具体机构或官职在本条内使用唯一编号。职事写明谁承担什么职责。
判断身份是否延续时，核对名称、时代、职掌和所属机构。改名、独立或改隶本身不足以另立身份。同名但有证据表明各自独立的对象分别编号。不要抽取别称。
遇到泛称、合称或名称指代不清，先查询相关专条。其他词条只用于辨认。泛称和合称不能作为额外的具体机构参与层级。分别保留有证据的具体机构和合并后正式设立的机构。

二、分别判断存续、隶属和编制
存续回答机构或官职何时开始存在、何时终止。首次出现的记载只证明当时存在。认定恢复须有先前终止和重新设置的依据。机构分合、权责转移、改名和设置官职，均不能单独证明机构设立或罢废。
隶属回答某一时期谁直接管谁。按每个下属、每段时期分别记录。区分隶属状态、建立隶属和解除隶属。改隶时分别记录有证据的旧关系解除和新关系建立。上级消失后，下属的存续和新归属分别判断。去向未载时保留未知，不推断独立、罢废或自动改隶原上级的上级。
编制回答每个机构在各时期设哪些官职、各有多少员。官职不能当作下属机构。分别记录原有编制、增置和省罢。保留员额的原话和适用范围。总额不得拆分到各项，人数未载不得填零。

三、记录变化的前后关系
明确区分同一对象的变化与不同对象之间的承继。承继双方须有原文依据。只移交部分职责时，不推断整个机构被并入。一个变革涉及多个对象时，分别记录每项变化，保留能说明属于同次变革的原文和纪年。不能只写一段概述，也不要按同年强行合并。

四、保留时间和证据
每条事实记录自己的时间。保留年号、月日、闰月、相对纪年和模糊措辞。公元年有据才填，单年两值相同，区间分别填起止年。无法确定时两个年份均填 null。完全没有纪年时，原文纪年填“原文未载”。
若纪年明确承接本栏上文，可在第九项另写 anchor_time，逐字摘录所承接的完整纪年字符串。此时起止年留空，由程序换算。指代不明则省略。
每行引文从本条正文或同一栏目连续逐字摘录，不加栏目名、冒号或省略号。关系的引文必须能支持双方及关系方向。多行可以共用原句。证据不足时只记能确定的部分，异说分别保留。

五、选择记录类型和字段
""" + CHANGE_RULES + """
官职上下级只记录有明确上下级依据的官职对。统称与实例只用于记录明确的统称和具体成员。两类均用 attest。

六、提交格式
最终只交一个 JSON 对象。以下是字段模板。尖括号内写的是类型或含义，请换成实际值。第 5、6 项有年份时直接填整数，不加引号。
{
  "entities": {
    "<条内编号>": ["<正式名称>", "<机构或官职>"]
  },
  "facts": [
    ["<主体编号>", "<类别>", "<对方编号或空字符串>", "<原文纪年>", null, null, "<简述>", "<逐字引文>", {}]
  ]
}

顶层字段
entities｜首次提交必填｜对象。每个编号是非空字符串，只在本条内有效。每个值是长度为 2 的数组，依次为正式名称和类型。类型只能填“机构”或“官职”。没有对象时填 {}。
facts｜每次提交必填｜数组。每条事实占一行。没有可抽取的事实时填 []。
empty_reason｜整条没有事实时必填｜非空字符串，说明原因。有事实时省略。
修正被退回的行时仍提交 facts，只交修正的行。原编号继续有效。仅需新增编号时补交 entities，不能改变已有编号的含义。

每行九项，位置不能省略
1 主体编号｜必填｜字符串，必须能在 entities 中找到。
2 类别｜必填｜只选一个。实体状态、职事、上下级机构、编制隶属、前后演变、兼管、官职兼任、官职上下级、统称与实例。
3 对方编号｜按类别填写｜实体状态记录和单方职事填 ""。其余填另一个已声明的编号。职事移交、加入共掌、退出共掌和双方静态同掌均须写双方，双方同为机构或同为官职。
4 原文纪年｜必填｜非空字符串。确实未载才填“原文未载”。
5 起年｜必填位置｜公元年整数或 null。
6 止年｜必填位置｜公元年整数或 null。两年必须同时有值或同时为 null，起年不得晚于止年。单年两处填相同整数。
7 简述｜必填｜非空字符串。职事行只写职责内容和范围。
8 逐字引文｜必填｜本条一个字段内的连续原文字符串。不要填词条号、页码或引文数组。
9 补充属性｜必填位置｜JSON 对象。没有适用字段时填 {}。下列字段只放在这里。不适用或无据的可选字段直接省略。

第 9 列　补充属性
每条事实最后一列都要保留一对花括号 {}。里面只写这条事实需要的字段。先按第 2 列选类别，再按原文确定填哪些字段。没有适用字段就填 {}。下面的字段名写在花括号内，中文说明不用输出。

按第 2 列选择填法
实体状态｜必填 event_type、effect｜改名、品级或性质变化时，有据才写 before、after。涉及品级填 grade，涉及制度性质且能归类时填 nature。这里不用 action。
职事｜职责有变化时必填 action｜单方增掌用 assign，罢掌用 revoke，移交用 transfer，加入共掌用 share，退出共掌用 unshare。只记当时的职责可填 {}。
上下级机构｜建立或解除隶属时必填 action｜建立用 attach，解除用 detach。明确独立再填 independent。统属方式有据时填 control_mode。只记已有隶属且无其他信息可填 {}。
编制隶属｜编制或员额变化时必填 action｜增置用 assign，省罢用 revoke。人数或定额方式改变用 quota_change，同时填 quota，前后值有据时填 before、after。静态编制有员额也填 quota。计数范围用 quota_scope。无变化也无员额信息可填 {}。
前后演变｜必填 action、a_effect、b_effect｜action 固定填 evolve。分别说明原来的对象和后继对象是否继续存在。
兼管｜开始或解除时必填 action｜开始兼管用 assign，解除用 revoke。只记当时的兼管关系可填 {}。
官职兼任｜开始或解除时必填 action｜开始兼任用 assign，解除用 revoke。只记当时的兼任关系可填 {}。
官职上下级｜填 {}｜仅记录有据的上下级状态。
统称与实例｜填 {}｜仅记录统称与具体成员的对应关系。

常用字段各自表示什么
event_type｜发生了什么事｜设立 establish，恢复设置 restore，罢废 abolish，改名 rename，品级改变 grade_change，性质改变 nature_change，一般记载 record。
effect｜这个机构或官职是否仍然存在｜设立和复置填 activate，罢废填 deactivate，改名、品级或性质变化填 preserve。一般记载中，只知当时有它填 attest，明确前后延续填 preserve，仅作背景无法判断填 ignore。
action｜关系或职责发生了什么变化｜按上面的类别选值。只说明当时的关系或职责可填 attest，也可以省略此字段。省略时按 attest 处理。
a_effect｜原来的机构或官职后来怎样｜针对第 1 列的对象。终止填 deactivate，继续存在填 preserve，只能证实当时存在填 attest。
b_effect｜后继机构或官职从何时存在｜针对第 3 列的对象。这次新设填 activate，此前已经存在并延续填 preserve，只能证实当时存在填 attest。
independent｜解除隶属后是否明确独立｜原文明确独立才填布尔值 true。去向未载时省略。
control_mode｜上级以什么方式管辖｜实际统辖 actual，名义统辖 nominal。明确同期多头统属时，每条相关关系都填 dual。
quota｜有多少员｜照抄人数及限定语。发生变化时写新规定。无定额不能写成零。
quota_scope｜人数按什么范围计算｜每职 per_office，全机构 institution_total，每个下属单位 per_sub_unit，人数不定 indeterminate，未载 unrecorded。
grade｜官职品级｜照抄品级。发生变化时写新品级。
nature｜官职的制度性质｜只选职事官、差遣、寄禄官、职名、勋爵、吏役。无法对应就省略，原话保留在简述和引文中。
before｜变化前的值｜填原名称、原员额、原品级或原性质。原文未载就省略。
after｜变化后的值｜填新名称、新员额、新品级或新性质。原文未载就省略。与 quota、grade 或 nature 同时填写时须指向同一新值。
除 independent 使用布尔值外，其他字段的值均为字符串。无据的可选字段省略，不填空字符串或 null。
不输出数据库编号、事件分组号、派生类别编号或工具调用记录。"""

OPTIONS = {"effect", "event_type", "grade", "quota", "action", "a_effect", "b_effect", "before", "after",
           "nature", "quota_scope", "control_mode", "independent"}
EFFECTS = {"activate", "deactivate", "attest", "preserve", "ignore"}
STATE_EFFECTS = {
    "establish": {"activate"}, "restore": {"activate"}, "abolish": {"deactivate"},
    "rename": {"preserve"}, "grade_change": {"preserve"}, "nature_change": {"preserve"},
    "record": {"attest", "preserve", "ignore"},
}


def check(f, entities):
    if not f["summary"] or not f["time"]:
        raise ValueError("缺少简述或时间")
    a = entities[f["a"]]
    kind = f["kind"]
    action = f.get("action", "attest")
    if kind == "实体状态":
        if f.get("b"):
            raise ValueError("实体状态只填主体")
        if f.get("effect") not in STATE_EFFECTS.get(f.get("event_type"), set()):
            raise ValueError("实体状态须同时填写相符的 event_type 和 effect，静态见载用 record 与 attest")
    elif kind == "前后演变":
        if (action != "evolve" or f.get("a_effect") not in {"deactivate", "preserve", "attest"}
                or f.get("b_effect") not in {"activate", "preserve", "attest"}):
            raise ValueError("前后演变须填 action=evolve、a_effect 和 b_effect，存续不明的一方用 attest")
    elif kind == "职事":
        if action in ("transfer", "share", "unshare") and not f.get("b"):
            raise ValueError("职事移交或共掌需要双方")
        if f.get("b") and (f["a"] == f["b"] or entities[f["b"]]["type"] != a["type"]
                           or action in ("assign", "revoke")):
            raise ValueError("职事双方需要两个不同的同类主体，单方增减仅填主体")
    if kind not in ("实体状态", "职事"):
        error = relation_endpoint_error(kind, a["type"], entities[f["b"]]["type"],
                                        same_entity=f["a"] == f["b"])
        if error:
            raise ValueError(error)
    start, end = f.get("start"), f.get("end")
    if (start, end) != (None, None) and not (type(start) is type(end) is int and start <= end):
        raise ValueError("年份须为有序整数对或全部空")
    for key in ("effect", "a_effect", "b_effect"):
        if key in f and f[key] not in EFFECTS:
            raise ValueError("存废标签无效")
    allowed = {"上下级机构": {"attach", "detach"}, "编制隶属": {"assign", "revoke", "quota_change"},
               "职事": {"assign", "revoke", "transfer", "share", "unshare"},
               "官职兼任": {"assign", "revoke"}, "兼管": {"assign", "revoke"},
               "前后演变": {"evolve"}}
    if f.get("action", "attest") not in {"attest"} | allowed.get(kind, set()):
        raise ValueError("关系动作错误")


def extract(packet, entries, ask):
    facts, entities = [], {}
    sections = [packet["text"], *[v for k, v in packet["fields"].items()
                                if not k.startswith("_") and isinstance(v, str)]]
    while True:
        answer = ask(READ, packet)
        if "entities" in answer:
            for key, (title, typ) in answer["entities"].items():
                if not title or typ not in ("机构", "官职"):
                    raise ValueError("实体类型须为机构或官职")
                if key in entities and entities[key] != dict(title=title, type=typ):
                    raise ValueError("不可覆盖实体键")
                entities[key] = dict(title=title, type=typ)
        rejected = []
        for row in answer["facts"]:
            try:
                a, kind, b, raw, start, end, summary, quote, options = row
                options = options.copy()
                anchor = options.pop("anchor_time", None)
                if not quote or not any(quote in s for s in sections if s):
                    raise ValueError("引文不在原字段内")
                if set(options) - OPTIONS:
                    raise ValueError("属性键不支持")
                f = dict(a=a, kind=kind, time=raw, start=start, end=end, summary=summary,
                         evidence=[dict(id=packet["id"], quote=quote)], **options)
                if anchor:
                    if not any(s and quote in s and anchor in s[:s.index(quote) + len(quote)] for s in sections):
                        raise ValueError("anchor_time 须摘自本栏上文")
                    f["time_anchor"] = dict(id=packet["id"], time=anchor)
                if b:
                    f["b"] = b
                check(f, entities)
                if f not in facts:
                    facts.append(f)
            except (KeyError, ValueError, TypeError) as error:
                rejected.append([row, str(error)])
        if rejected:
            ask.feedback = dump(dict(entities=entities, rejected=rejected,
                                     instruction="只返回修正后的被拒行，沿用已有实体键，可补新键。"))
            continue
        if not facts and not answer.get("empty_reason"):
            raise ValueError("没有事实须说明 empty_reason")
        return dict(entities=entities, facts=facts)


class Session:
    def __init__(self, llm, entries, name, references=None):
        self.references = references or entries
        self.llm, self.entries, self.name = llm, entries, name
        self.feedback, self.tools = "", []
        self.rounds = 0

    def __call__(self, instruction, data):
        while self.rounds < 7:
            self.rounds += 1
            prompt = (instruction + "\n每轮只返回一个 JSON 对象。查词时提交单键对象，search 的值是词名片段，read 的值是词条编号。查完后再按上面的格式提交结果。\n本轮材料：\n"
                      + dump(data) + "\n工具结果：" + dump(self.tools) + self.feedback)
            raw = self.llm.chat(prompt)
            try:
                result = json.loads(raw[raw.index("{"):raw.rindex("}")+1])
            except ValueError:
                self.feedback += "\n上次格式错误。请仅返回一个完整JSON对象。"
                continue
            if "search" in result:
                self.tools.append([(e["id"], e["title"]) for e in self.references if result["search"] in e["title"]][:60])
            elif "read" in result:
                self.tools.append(next((e for e in self.references if str(e["id"]) == str(result["read"])), "超出本次范围"))
            else:
                return result
        raise RuntimeError(f"{self.name} 未通过校验 {self.feedback[:160]}")

    def run(self, fn):
        before = time.monotonic()
        for _ in range(7):
            try:
                result = fn(self)
                return dict(result=result, rounds=self.rounds, lookups=len(self.tools),
                            seconds=round(time.monotonic() - before, 2))
            except (ValueError, TypeError, KeyError, IndexError) as error:
                self.feedback = "按原格式重新提交完整结果。错误：" + str(error)[:200]
        raise RuntimeError(self.name)
