#!/usr/bin/env python3
"""Compile named UI glyphs from the preserved artboards (development only).

No example institution, staffing or historical timeline survives in the shell.
Original class declarations remain for the existing data-driven SVG renderers.
"""
import argparse
import base64
import copy
import hashlib
import json
import re
from pathlib import Path
import xml.etree.ElementTree as ET

NS = '{http://www.w3.org/2000/svg}'
XLINK = '{http://www.w3.org/1999/xlink}'
CATEGORIES = ['内廷机构', '中央机构', '路级机构', '州县机构', '军队机构']


def node_spec(node, slot=None, blank=False):
    """将单个 SVG ElementTree 节点递归转换为前端可声明式渲染的标签、属性与子节点字典。

    Args:
        node: XML ElementTree 节点。
        slot: 可选注入到 `data-slot` 属性的插槽名称。
        blank: 为 True 时忽略节点内原有静态文本。

    Returns:
        包含 `'tag'`、`'attrs'` 及可选 `'text'`／`'children'` 的结构字典。
    """
    attrs = {key.replace(XLINK, ''): value for key, value in node.attrib.items()}
    if slot:
        attrs['data-slot'] = slot
    result = {'tag': node.tag.removeprefix(NS), 'attrs': attrs}
    if not blank and node.text and node.text.strip():
        result['text'] = node.text
    if len(node):
        result['children'] = [node_spec(child, blank=blank) for child in node]
    return result


def extract(path, hierarchy):
    """从设计师导出的层级或编制视图 SVG 源稿中按锚点提取画板标题、分类栏、图例及交互控件骨架规格。

    Args:
        path: 当前视图（层级或编制）的源 SVG 文件路径。
        hierarchy: 层级视图根 SVG 节点（用于复用编制稿中未重复绘制的公共控件）。

    Returns:
        当前视图模式的画板壳层元素规格字典。
    """
    root = ET.parse(path).getroot()
    nodes = list(root.iter())
    def first(tag, **attrs):
        return next(el for el in nodes if el.tag == NS + tag and all(el.get(k) == v for k, v in attrs.items()))
    def at(x, y):
        for el in nodes:
            if el.tag != NS + 'text': continue
            m = re.search(r'translate\(([-.\d]+)[ ,]([-.\d]+)', el.get('transform', ''))
            if m and abs(float(m[1])-x)<.1 and abs(float(m[2])-y)<.1: return el
        raise ValueError(f'Missing text anchor: {x},{y}')
    def text(value):
        return next(el for el in nodes if el.tag == NS+'text' and ''.join(el.itertext()).strip() == value)
    specs = {}
    for name, node in {
        'project-title': text('中国古代职官体系'), 'category-heading': text('机构分类'),
        'dynasty': text('宋朝'), 'detail-title': at(99.85,505.87), 'detail-year': at(189.74,502.91),
        'view-hierarchy-label': text('层级视图'), 'view-composition-label': text('编制视图'),
        'view-hierarchy-tab': first('rect', x='1543.53', y='79.99'),
        'view-composition-tab': first('rect', x='1688.53', y='79.99'),
        'header-rule': first('line', x1='79.61', y1='122.52'),
        'category-rule': first('line', x1='88.53', y1='319.8'),
    }.items():
        specs[name] = node_spec(node, name, blank=name.startswith('detail-'))
    for node in root:
        if node.tag == NS+'polyline':
            points=node.get('points','')
            if points.startswith('92.34 497.57'): specs['detail-border-left']=node_spec(node,'detail-border-left')
            if '475.49 497.57 308.55 497.57' in points: specs['detail-border-right']=node_spec(node,'detail-border-right')
    for i, y in enumerate(['547.33', '760.82', '856.49']):
        specs[f'detail-divider-{i}']=node_spec(first('line', y1=y),f'detail-divider-{i}')
    # Both modes share the hierarchy title/control geometry, as the old alignment did.
    hnodes=list(hierarchy.iter())
    for name in ['project-title','dynasty','view-hierarchy-label','view-composition-label']:
        label={'project-title':'中国古代职官体系','dynasty':'宋朝','view-hierarchy-label':'层级视图','view-composition-label':'编制视图'}[name]
        match=next(n for n in hnodes if n.tag==NS+'text' and ''.join(n.itertext()).strip()==label)
        specs[name]['attrs']['transform']=match.get('transform')
    arrows=[n for n in hnodes if n.tag==NS+'path' and re.match(r'M(?:659|681)',n.get('d',''))]
    mode_arrows=[n for n in nodes if n.tag==NS+'path' and re.match(r'M(?:659|681|749|771)',n.get('d',''))]
    for name,node,source in zip(['dynasty-previous','dynasty-next'],mode_arrows,arrows):
        specs[name]=node_spec(node,name); specs[name]['attrs']['d']=source.get('d')
    rule=next(n for n in hnodes if n.tag==NS+'line' and n.get('x1')=='546.47')
    mode_rule=next(n for n in nodes if n.tag==NS+'line' and n.get('x1') in ['546.47','636.47'])
    specs['dynasty-rule']=node_spec(mode_rule,'dynasty-rule')
    for key in ['x1','x2','y1','y2']: specs['dynasty-rule']['attrs'][key]=rule.get(key)
    for i,y in enumerate(['909.73','944.28','986.42','1024']):
        specs[f'timeline-rule-{i}']=node_spec(first('line', x1='191.96', y1=y),f'timeline-rule-{i}')
    # Timeline tool icons are permanent chrome, distinct from time-dependent data.
    for i,node in enumerate(list(root)):
        if node.tag==NS+'g' and any(c.get('d','').startswith('M1739.') for c in node.iter()):
            specs['timeline-tool-first']=node_spec(node,'timeline-tool-first')
    # Explicit authored tool geometry, identified offline (no runtime geometric search).
    for index, node in enumerate(list(root)):
        if node.tag==NS+'path' and node.get('d','').startswith('M1774.'):
            specs[f'timeline-tool-path-{index}']=node_spec(node,f'timeline-tool-path-{index}')
        if node.tag==NS+'g' and any(c.tag==NS+'rect' and c.get('x') in ['1799.32','1781.87'] for c in node):
            key='timeline-tool-'+next(c.get('x') for c in node if c.tag==NS+'rect' and c.get('x') in ['1799.32','1781.87'])
            specs[key]=node_spec(node,key)
    history={
        'tick': first('line', y1='1018'),
        'triangle': next(n for n in nodes if n.tag==NS+'path' and n.get('d','').startswith('M837.34,1027.81')),
        'year': at(844.37,1035.22),
        'year-label': at(210.2,1008.07),
        'emperor-label': at(323.38,964.71),
        'era-label': at(237.03,982.24),
        'emperor-separator': first('line',y1='951.49',y2='969.8'),
        'era-separator': first('line',y1='973.55',y2='984.96'),
        'event-label': at(205.1,931.02),
        'event-point': first('line',y1='909.59',y2='916.43'),
        'event-range': first('rect',y='909.83',height='2.95'),
    }
    style='\n'.join(n.text or '' for n in nodes if n.tag==NS+'style')
    style=re.sub(r'\s*(writing-mode|glyph-orientation-vertical|text-orientation)\s*:[^;]+;', '',style)
    return {'style':style,'slots':specs,'history':{name:node_spec(node,blank=True) for name,node in history.items()}}


def main():
    """命令行入口：解析层级与编制两份设计源 SVG，导出纸张底纹 PNG 与带源稿哈希的 `chrome.json`。"""
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('hierarchy',type=Path); parser.add_argument('composition',type=Path)
    parser.add_argument('--out',type=Path,default=Path(__file__).resolve().parents[1]/'src/design/glyphs')
    args=parser.parse_args(); args.out.mkdir(parents=True,exist_ok=True)
    hierarchy=ET.parse(args.hierarchy).getroot()
    data={mode:extract(path,hierarchy) for mode,path in [('hierarchy',args.hierarchy),('composition',args.composition)]}
    image=next(n for n in hierarchy if n.tag==NS+'image')
    paper=base64.b64decode(image.get(XLINK+'href').split(',',1)[1])
    (args.out/'canvas-paper.png').write_bytes(paper)
    data['paper']={k:v for k,v in image.attrib.items() if k != XLINK+'href'}
    data['provenance']={'hierarchySha256':hashlib.sha256(args.hierarchy.read_bytes()).hexdigest(),'compositionSha256':hashlib.sha256(args.composition.read_bytes()).hexdigest()}
    (args.out/'chrome.json').write_text(json.dumps(data,ensure_ascii=False,separators=(',',':'))+'\n')

if __name__=='__main__': main()
