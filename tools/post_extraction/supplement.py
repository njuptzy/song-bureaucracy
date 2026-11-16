"""Read-only whole-corpus supplementation; writes only a separate candidate store.

python3 tools/post_extraction/supplement.py --help
"""
from __future__ import annotations
import argparse, concurrent.futures, fcntl, hashlib, importlib.util, json, os, re, signal, sqlite3, threading, time
from pathlib import Path
from collections import deque
from supplement_contract import build_messages, validate_result, resolve_groups
GROUPS=('attributes','staffing','duties_appointments','aliases','missing_timepoints')

def failure_kind(error):
    """区分补抽请求失败原因类别：仅明确的响应 JSON／结构错误允许将合并请求拆回单组，网络与服务端错误按传输故障退避。

    Args:
        error: 错误描述文本或异常对象。

    Returns:
        故障分类字符串（`'response'`、`'transport'` 或 `'other'`）。
    """
    value=str(error or '').lower()
    if value.startswith(('response_json_error:', 'schema_section_error:')):
        return 'response'
    if any(word in value for word in ('http error', 'bad gateway', 'gateway timeout',
           'timed out', 'timeout', 'urlerror', 'connection', 'connectionerror',
           'remote end closed', 'temporary failure', 'name resolution', 'ssl',
           'rate limit', 'too many requests')) or re.search(r'\b(?:429|50[0-9]|52[0-9])\b',value):
        return 'transport'
    # Older runner stored these parse errors without a prefix.
    if value.startswith(('expecting value:', 'expecting property name enclosed',
                         "expecting ',' delimiter:", "expecting ':' delimiter:",
                         'unterminated string starting at:', 'response must be json object')):
        return 'response'
    return 'unknown'

def ro(path):
    """以只读 URI 模式打开输入 SQLite 数据库。

    Args:
        path: 数据库文件路径。

    Returns:
        配置好 `sqlite3.Row` 的只读连接。
    """
    c=sqlite3.connect(Path(path).resolve().as_uri()+'?mode=ro',uri=True); c.row_factory=sqlite3.Row;return c

def rows(c,sql,args=()):
    """执行只读查询并将结果集转换为字典列表。

    Args:
        c: SQLite 数据库连接。
        sql: SQL 查询语句。
        args: SQL 绑定参数序列。

    Returns:
        查询结果字典列表。
    """
    return [dict(r) for r in c.execute(sql,args)]

def bundle_for(source, c):
    """为单个辞典词条组装增量补抽输入包（含词条全文、同名既有实体、时间点、关系及邻接端点时间点）。

    Args:
        source: 辞典词条原始记录字典或 Row。
        c: 结果库只读 SQLite 连接。

    Returns:
        供补抽提示词与校验器使用的词条上下文包字典。
    """
    source=dict(source);source['fields']=json.loads(source.get('fields') or '{}')
    entities=rows(c,'SELECT * FROM Entities WHERE title=?',(source['title'],))
    ids=[e['id'] for e in entities];tps=[];rels=[];neighbors=[]
    if ids:
        marks=','.join('?'*len(ids));tps=rows(c,f'SELECT * FROM Timepoints WHERE entity_id IN ({marks})',ids)
        tids=[x['id'] for x in tps]
        if tids:
            q=','.join('?'*len(tids));rels=rows(c,f'SELECT * FROM Relationships WHERE subject_id IN ({q}) OR object_id IN ({q})',tids+tids)
            nids=sorted({r[k] for r in rels for k in ('subject_id','object_id')}-set(tids))
            if nids:
                q=','.join('?'*len(nids));neighbors=rows(c,f'SELECT t.*,e.title,e.type FROM Timepoints t JOIN Entities e ON e.id=t.entity_id WHERE t.id IN ({q})',nids)
    # Full neighboring endpoints prevent an already present subordinate point being reported missing.
    return {'main_entry_id':source['id'],'sources':[source],'existing_entities':entities,
            'existing_timepoints':tps,'existing_relationships':rels,'neighbor_timepoints':neighbors,
            'existing_additional_facts':[], 'scope_note':'同名实体未自动判为同一历史身份；请按原文机构范围核对。未载时间不可借邻接时间点定年。'}

def init_store(path):
    """初始化增量补抽候选库（创建 `Requests`、`Candidates`、`Coverage` 三张表）。

    Args:
        path: 补抽候选 SQLite 文件路径。

    Returns:
        已初始化表结构的 SQLite 连接。
    """
    c=sqlite3.connect(path)
    c.executescript('''CREATE TABLE IF NOT EXISTS Requests(
      request_hash TEXT PRIMARY KEY,entry_id INTEGER,task_group TEXT,model TEXT,
      messages TEXT,status TEXT,raw TEXT,error TEXT,elapsed REAL,created_at TEXT DEFAULT CURRENT_TIMESTAMP);
    CREATE TABLE IF NOT EXISTS Candidates(
      request_hash TEXT,section TEXT,item_index INTEGER,payload TEXT,status TEXT,issues TEXT,
      PRIMARY KEY(request_hash,section,item_index));
    CREATE TABLE IF NOT EXISTS Coverage(
      single_hash TEXT PRIMARY KEY,request_hash TEXT NOT NULL,task_group TEXT NOT NULL);''');c.commit();return c

def make_request(b,g,model):
    """为指定任务组与词条上下文生成提示词消息及对应的 SHA-256 缓存键。

    Args:
        b: 词条补抽上下文包。
        g: 单个或合并任务组标识。
        model: 模型名称。

    Returns:
        二元组 `(digest, messages)`，分别为请求哈希与提示词消息列表。
    """
    messages=build_messages(g,b)
    digest=hashlib.sha256(json.dumps({'model':model,'messages':messages},sort_keys=True,ensure_ascii=False).encode()).hexdigest()
    return digest,messages

def plan_entry(bundle, groups, model, store, adaptive=True):
    """检查词条各补抽分组的缓存覆盖情况，并根据原文与上下文长度自适应规划合并或分组调用列表。

    Args:
        bundle: 词条补抽上下文包。
        groups: 请求执行的原子任务组序列。
        model: 模型名称。
        store: 补抽候选库 SQLite 连接。
        adaptive: 是否启用按长度自适应合并调度（默认 True）。

    Returns:
        二元组 `(planned_groups, cached_count)`，分别为待发送的任务组标识列表与已命中缓存的原子组数。
    """
    missing=[];cached=0;keys={};verified={}
    for group in groups:
        key,_=make_request(bundle,group,model);keys[group]=key
        direct=store.execute("SELECT 1 FROM Requests WHERE request_hash=? AND status='completed'",(key,)).fetchone()
        covered=store.execute("SELECT r.request_hash,r.task_group FROM Coverage c JOIN Requests r ON r.request_hash=c.request_hash WHERE c.single_hash=? AND r.status='completed'",(key,)).fetchone()
        reusable=bool(direct)
        if not reusable and covered:
            old_key,old_group=covered
            if old_key not in verified:verified[old_key]=make_request(bundle,old_group,model)[0]==old_key
            reusable=verified[old_key]
        if reusable:cached+=1
        else:missing.append(group)
    if not missing:return [],cached
    source_size=sum(len(str(s.get('text') or ''))+len(json.dumps(s.get('fields',{}),ensure_ascii=False)) for s in bundle.get('sources',[]))
    context_size=len(json.dumps(bundle,ensure_ascii=False))
    if not adaptive or source_size>8000 or context_size>100000:
        packs=[(g,) for g in missing]
    elif source_size<=2000 and context_size<=30000:
        packs=[tuple(missing)]
    else:
        packs=[tuple(g for g in pack if g in missing) for pack in
               [('attributes','aliases'),('staffing','duties_appointments'),('missing_timepoints',)]]
        packs=[p for p in packs if p]
    jobs=[]
    for pack in packs:
        group=pack[0] if len(pack)==1 else 'combined|'+'|'.join(pack)
        key=keys[group] if len(pack)==1 else make_request(bundle,group,model)[0]
        failed=store.execute("SELECT error FROM Requests WHERE request_hash=? AND status='failed'",(key,)).fetchone()
        if failed and failure_kind(failed[0])=='response' and len(pack)>1:
            jobs.extend((bundle,component,keys[component]) for component in pack)
        else:jobs.append((bundle,group,key))
    return jobs,cached

def store_result(c,key,entry,g,model,messages,result,raw,error,elapsed,b):
    """校验补抽模型返回结果，将请求状态、逐条候选（区分 `candidate`／`needs_review`／`quarantined`）及合并覆盖关系写入候选库。

    Args:
        c: 补抽候选库 SQLite 连接。
        key: 请求 SHA-256 哈希键。
        entry: 辞典词条 ID。
        g: 本次执行的任务组标识。
        model: 模型名称。
        messages: 请求提示词消息列表。
        result: 解析后的模型 JSON 对象（解析失败时为 None）。
        raw: 模型原始响应文本。
        error: 错误信息字符串（成功时为空或 None）。
        elapsed: 请求耗时（秒）。
        b: 词条补抽上下文包。
    """
    issues=validate_result(g,result,b) if result is not None else []
    if any(x.get('index') is None and x.get('severity')=='error' for x in issues):
        error=error or 'schema_section_error: '+json.dumps(issues,ensure_ascii=False)
    c.execute('INSERT OR REPLACE INTO Requests(request_hash,entry_id,task_group,model,messages,status,raw,error,elapsed) VALUES(?,?,?,?,?,?,?,?,?)',
              (key,entry,g,model,json.dumps(messages,ensure_ascii=False),'failed' if error else 'completed',raw,error,elapsed))
    c.execute('DELETE FROM Candidates WHERE request_hash=?',(key,))
    if result is not None:
        for section in ('items','unresolved'):
            values=result.get(section,[])
            if not isinstance(values,list):continue
            for i,item in enumerate(values):
                found=[x for x in issues if x.get('section') is None or (x.get('section')==section and (x.get('index') is None or x.get('index')==i))]
                status='quarantined' if any(x.get('severity')=='error' for x in found) else 'needs_review' if section=='unresolved' or found else 'candidate'
                c.execute('INSERT INTO Candidates VALUES(?,?,?,?,?,?)',(key,section,i,json.dumps(item,ensure_ascii=False),status,json.dumps(found,ensure_ascii=False)))
    if not error:
        for component in resolve_groups(g):
            single_key,_=make_request(b,component,model)
            c.execute('INSERT OR REPLACE INTO Coverage VALUES(?,?,?)',(single_key,key,component))
    c.commit()

def main():
    """命令行入口：支持单进程多路并发增量补抽、自适应请求合并與拆包回退、服务异常暂停恢复及断点续跑。

    Returns:
        运行结束时的统计与进度摘要字典。
    """
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument('--entries-db',required=True);p.add_argument('--dictionary-db',required=True)
    p.add_argument('--output',required=True);p.add_argument('--ids',help='comma-separated dictionary IDs')
    p.add_argument('--limit',type=int,default=100);p.add_argument('--offset',type=int,default=0)
    p.add_argument('--groups',default=','.join(GROUPS));p.add_argument('--workers',type=int,default=3)
    p.add_argument('--fixed-groups',action='store_true',help='use legacy one-call-per-group scheduling')
    p.add_argument('--model',default='gpt-5.6-sol');p.add_argument('--llm-helper',required=True)
    p.add_argument('--attempts',type=int,default=2,help='maximum provider attempts per request')
    p.add_argument('--failure-threshold',type=int,default=5,help='consecutive service failures before pausing dispatch')
    p.add_argument('--initial-pause',type=float,default=30,help='initial service recovery pause in seconds')
    p.add_argument('--max-pause',type=float,default=600,help='maximum service recovery pause in seconds')
    p.add_argument('--dry-run',action='store_true');a=p.parse_args()
    if a.workers<1 or a.attempts<1:p.error('workers/attempts must be positive')
    if a.failure_threshold<1 or a.initial_pause<=0 or a.max_pause<a.initial_pause:
        p.error('failure-threshold/initial-pause must be positive; max-pause >= initial-pause')
    output=Path(a.output).resolve()
    inputs=[Path(a.entries_db).resolve(),Path(a.dictionary_db).resolve()]
    if output in inputs or (output.exists() and any(output.samefile(x) for x in inputs)):
        p.error('候选库不能是输入库')
    output.parent.mkdir(parents=True,exist_ok=True)
    lock_file=open(str(output)+'.lock','a+')
    try:fcntl.flock(lock_file.fileno(),fcntl.LOCK_EX|fcntl.LOCK_NB)
    except BlockingIOError:p.error('此候选库已有批跑进程；请等待或使用独立输出')
    groups=a.groups.split(',')
    if any(g not in GROUPS for g in groups):p.error('unknown group')
    with ro(a.dictionary_db) as d:
        if a.ids:
            ids=[int(x) for x in a.ids.split(',')];sources=rows(d,'SELECT * FROM chapter1t12 WHERE id IN ('+','.join('?'*len(ids))+') ORDER BY id',ids)
        else:sources=rows(d,'SELECT * FROM chapter1t12 ORDER BY id LIMIT ? OFFSET ?',(a.limit,a.offset))
    with ro(a.entries_db) as d:bundles=[bundle_for(s,d) for s in sources]
    with ro(a.dictionary_db) as d:
        for b in bundles:
            primary=b['sources'][0]
            text=primary['text']+' '+json.dumps(primary['fields'],ensure_ascii=False)
            titles=set(re.findall(r'(?:详参|参见|详见|参)[“「《\"]([^”」》\"]+)[”」》\"]',text))
            for title in sorted(titles):
                for aux in rows(d,'SELECT * FROM chapter1t12 WHERE title=?',(title,)):
                    if aux['id']==primary['id']:continue
                    aux['fields']=json.loads(aux.get('fields') or '{}');aux['source_role']='explicit_cross_reference';b['sources'].append(aux)
    store=init_store(output);jobs=[];cached=0
    for b in bundles:
        entry_jobs,entry_cached=plan_entry(b,groups,a.model,store,adaptive=not a.fixed_groups)
        jobs.extend(entry_jobs);cached+=entry_cached
    print(json.dumps({'entries':len(bundles),'scheduled_calls':len(jobs),'cached_groups':cached,'adaptive':not a.fixed_groups,'output':str(output)},ensure_ascii=False),flush=True)
    if a.dry_run:return
    spec=importlib.util.spec_from_file_location('supplement_model_helper',a.llm_helper);api=importlib.util.module_from_spec(spec);spec.loader.exec_module(api)
    secret=api.read_env_key('SUB2API_API_KEY')
    if not secret:raise RuntimeError('SUB2API_API_KEY missing')
    def call(job):
        b,g,key=job;msg=build_messages(g,b);start=time.monotonic();raw=''
        try:
            raw=api.call_model(msg,url=api.DEFAULT_URL,key=secret,model=a.model,attempts=a.attempts)
        except Exception as exc:
            return job,None,raw,str(exc).replace(secret,'[REDACTED]')[:500],time.monotonic()-start
        try:
            if not isinstance(raw,str):
                raw=str(raw)
                raise ValueError('response must be JSON text')
            start_json=raw.find('{');end_json=raw.rfind('}');result=json.loads(raw[start_json:end_json+1])
            if not isinstance(result,dict):raise ValueError('response must be JSON object')
            return job,result,raw,None,time.monotonic()-start
        except (ValueError,TypeError) as exc:
            return job,None,raw,'response_json_error: '+str(exc).replace(secret,'[REDACTED]')[:450],time.monotonic()-start
    started=time.time();finished=0;failures=0;succeeded=0;stop_requested=False
    stop_event=threading.Event()
    consecutive_failures=0;last_error=None;last_failure_kind=None
    queue=deque(jobs);retries=deque();queued={j[2] for j in jobs};known=set(queued)
    pending={};terminal_failures=set();circuit_open=False;probing=False
    pause_seconds=a.initial_pause;pause_until=None
    def request_stop(signum,frame):
        nonlocal stop_requested
        stop_requested=True
        stop_event.set()
    signal.signal(signal.SIGINT,request_stop)
    signal.signal(signal.SIGTERM,request_stop)
    progress_path=Path(str(output)+'.progress.json')
    def progress(state):
        data={'pid':os.getpid(),'state':state,'entries':len(bundles),'workers':a.workers,
              'scheduled':len(jobs),'cached_groups':cached,'finished':finished,'failed':failures,
              'succeeded':succeeded,'failed_attempts':failures,
              'pending':len(queue)+len(retries)+len(pending),'retry_pending':len(retries),
              'in_flight':len(pending),'unresolved_failures':len(terminal_failures),
              'pausing':circuit_open and not probing,'consecutive_service_failures':consecutive_failures,
              'last_error':last_error,'last_failure_kind':last_failure_kind,
              'retry_after_seconds':round(max(0,pause_until-time.monotonic()),1) if pause_until else None,
              'adaptive':not a.fixed_groups,'stop_requested':stop_requested,
              'started_at_epoch':started,'updated_at_epoch':time.time(),'elapsed_seconds':round(time.time()-started,1)}
        temp=progress_path.with_suffix('.tmp');temp.write_text(json.dumps(data,ensure_ascii=False,indent=2));temp.replace(progress_path)
    progress('running')
    def enqueue(job,retry=False):
        key=job[2]
        if key in queued or any(j[2]==key for j in pending.values()):return
        if key not in known:known.add(key);jobs.append(job)
        (retries if retry else queue).append(job);queued.add(key)
    def submit(pool,job):
        queued.discard(job[2]);pending[pool.submit(call,job)]=job
    # Failed service requests remain in a distinct queue. A pause drains all
    # in-flight requests, then probes with exactly one actual pending request.
    with concurrent.futures.ThreadPoolExecutor(max_workers=a.workers) as pool:
        while pending or queue or retries:
            if stop_requested and not pending:break
            if not stop_requested:
                if not circuit_open and not queue and retries and not pending:
                    circuit_open=True;pause_until=None;pause_seconds=a.initial_pause
                if circuit_open and not pending:
                    if pause_until is None:
                        pause_until=time.monotonic()+pause_seconds
                        progress('pausing')
                    remaining=pause_until-time.monotonic()
                    if remaining>0:
                        stop_event.wait(min(remaining,1));continue
                    probing=True;pause_until=None
                    submit(pool,retries.popleft() if retries else queue.popleft())
                    progress('probing')
                elif not circuit_open:
                    while queue and len(pending)<a.workers:submit(pool,queue.popleft())
            if not pending:continue
            done,_=concurrent.futures.wait(pending,timeout=0.5,return_when=concurrent.futures.FIRST_COMPLETED)
            for future in done:
                pending.pop(future)
                job,result,raw,error,elapsed=future.result()
                b,g,key=job;msg=build_messages(g,b)
                store_result(store,key,b['main_entry_id'],g,a.model,msg,result,raw,error,elapsed,b)
                saved,saved_error=store.execute('SELECT status,error FROM Requests WHERE request_hash=?',(key,)).fetchone()
                finished+=1;failures+=int(saved=='failed')
                kind=failure_kind(saved_error) if saved=='failed' else None
                was_probe=probing
                if saved=='failed':last_error=saved_error;last_failure_kind=kind
                if kind=='transport':
                    enqueue(job,retry=True);consecutive_failures+=1
                    if was_probe or consecutive_failures>=a.failure_threshold:
                        circuit_open=True;probing=False;pause_until=None
                        pause_seconds=min(a.max_pause,pause_seconds*2) if was_probe else a.initial_pause
                else:
                    # A real response, including a format failure, proves the
                    # service is reachable. Format fallback remains independent.
                    consecutive_failures=0
                    if was_probe:
                        circuit_open=False;probing=False;pause_until=None;pause_seconds=a.initial_pause
                        while retries:queue.appendleft(retries.pop())
                    if saved=='completed':succeeded+=1;terminal_failures.discard(key)
                    else:terminal_failures.add(key)
                if kind=='response' and len(resolve_groups(g))>1:
                    fallback,_=plan_entry(b,resolve_groups(g),a.model,store,adaptive=False)
                    terminal_failures.discard(key)
                    for fallback_job in fallback:enqueue(fallback_job)
                progress('draining' if stop_requested else 'probing' if probing else 'pausing' if circuit_open else 'running')
                print(json.dumps({'entry':b['main_entry_id'],'group':g,'status':saved,'finished':finished,'succeeded':succeeded,'failed_attempts':failures,'failure_kind':kind,'total':len(jobs),'items':len(result.get('items',[])) if result and isinstance(result.get('items'),list) else 0,'seconds':round(elapsed,1)},ensure_ascii=False),flush=True)
    progress('stopped' if stop_requested else 'completed_with_failures' if terminal_failures else 'completed')
    print(json.dumps({'candidate_status_counts':store.execute('SELECT status,count(*) FROM Candidates GROUP BY status').fetchall()},ensure_ascii=False),flush=True)
    store.close()
    return 2 if terminal_failures and not stop_requested else 0
if __name__=='__main__':raise SystemExit(main())
