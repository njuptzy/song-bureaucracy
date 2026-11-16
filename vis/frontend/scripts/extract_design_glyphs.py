#!/usr/bin/env python3
"""Development-only extraction of named glyph parts, never called by the app.

Reads the preserved artwork, resolves class declarations into SVG attributes and
emits only reusable components. Original classes remain as styling hooks while
runtime views migrate; text and coordinates are used ONLY by this build tool.
"""
import argparse
import copy
import json
import re
import xml.etree.ElementTree as ET
from pathlib import Path

NS = '{http://www.w3.org/2000/svg}'
CATEGORIES = ['内廷机构', '中央机构', '路级机构', '州县机构', '军队机构']


def extract(path):
    """从设计源 SVG 的样式表与固定坐标图例锚点中提取五类历史事件（始置、罢废、复置、并入、改名）及推演图元的矢量规格。

    Args:
        path: 设计源 SVG 文件路径。

    Returns:
        含来源哈希与各图元 `viewBox`、锚点及子节点树的 `artwork.json` 字典。
    """
    root = ET.parse(path).getroot()
    parents = {child: parent for parent in root.iter() for child in parent}
    css = '\n'.join(el.text or '' for el in root.iter(NS + 'style'))
    rules = []
    for selectors, body in re.findall(r'([^{}]+)\{([^{}]*)\}', css):
        declarations = dict(re.findall(r'([\w-]+)\s*:\s*([^;]+)', body))
        rules.append((set(re.findall(r'\.([\w-]+)', selectors)), declarations))

    def find_text(x, y):
        for node in root.iter(NS + 'text'):
            position = re.search(r'translate\(([-.\d]+)[ ,]([-.\d]+)', node.get('transform', ''))
            if position and abs(float(position[1]) - x) < .1 and abs(float(position[2]) - y) < .1:
                return node
        raise ValueError(f'Missing glyph anchor {x}, {y}')

    def serial(node, part=None):
        attrs = {}
        classes = set(node.get('class', '').split())
        for selectors, declarations in rules:
            if classes & selectors:
                attrs.update(declarations)
        # Vertical text is rendered as explicit tspans in the app.
        for unsupported in ('writing-mode', 'glyph-orientation-vertical', 'text-orientation'):
            attrs.pop(unsupported, None)
        attrs.update(node.attrib)
        if part:
            attrs['data-glyph-part'] = part
        return {'tag': node.tag.removeprefix(NS), 'attrs': attrs,
                **({'text': node.text} if node.text and node.text.strip() else {}),
                **({'children': [serial(child) for child in node]} if len(node) else {})}

    title = find_text(763.56, 196.11)
    book = parents[title]
    card = parents[book]
    emperor = find_text(1141.69, 153.09)
    emperor_box = next(el for el in root.iter(NS + 'rect') if el.get('x') == '1128.61' and el.get('y') == '133.04')
    categories = {}
    for node in root.iter(NS + 'text'):
        text = ''.join(node.itertext()).strip()
        if text in CATEGORIES and parents.get(node) is not root:
            categories[text] = serial(parents[node], 'category')
    if len(categories) != 5:
        raise ValueError('Expected five category glyphs')
    result = {
        'institution': serial(book, 'institution'),
        'inlineInstitution': serial(card, 'inline-institution'),
        'rootLabel': serial(emperor, 'root-label'),
        'rootFrame': serial(emperor_box, 'root-frame'),
        'categories': categories,
    }
    # Named component parts replace coordinate lookups in the live renderer.
    def annotate(item):
        attrs = item.get('attrs', {})
        transform = attrs.get('transform', '')
        cls = attrs.get('class', '')
        if item['tag'] == 'text' and transform == 'translate(763.56 196.11)':
            attrs['data-glyph-part'] = 'institution-label'
        if item['tag'] == 'text' and cls == 'cls-64': attrs['data-glyph-part'] = 'staff-label'
        if item['tag'] == 'text' and cls == 'cls-66': attrs['data-glyph-part'] = 'duty-text'
        if item['tag'] == 'text' and cls == 'cls-67': attrs['data-glyph-part'] = 'directory-label'
        if item['tag'] == 'polygon' and cls == 'cls-25': attrs['data-glyph-part'] = 'institution-outline'
        if item['tag'] == 'rect' and attrs.get('x') == '786.04': attrs['data-glyph-part'] = 'inline-panel'
        if item['tag'] == 'line' and attrs.get('x1') == '1075.8': attrs['data-glyph-part'] = 'inline-panel-border'
        if item['tag'] == 'rect' and cls == 'cls-79': attrs['data-glyph-part'] = 'panel-track'
        if item['tag'] == 'rect' and cls == 'cls-37': attrs['data-glyph-part'] = 'panel-progress'
        if item['tag'] == 'rect' and cls == 'cls-15': attrs['data-glyph-part'] = 'staff-frame'
        if item['tag'] == 'text' and cls == 'cls-72': attrs['data-glyph-part'] = 'staff-quota'
        if item['tag'] == 'text' and cls == 'cls-74': attrs['data-glyph-part'] = 'staff-person'
        if item['tag'] == 'g':
            children = item.get('children', [])
            if any(c['tag'] == 'rect' and c.get('attrs', {}).get('x') == '794.72' for c in children):
                attrs['data-glyph-part'] = 'staff-template'
            elif any(c['tag'] == 'text' and c.get('attrs', {}).get('class') == 'cls-64' for c in children):
                attrs['data-glyph-part'] = 'staff-group'
            elif any(c['tag'] == 'text' and c.get('attrs', {}).get('class') == 'cls-66' for c in children):
                attrs['data-glyph-part'] = 'duty-group'
        for child in item.get('children', []): annotate(child)
    for key in ['institution', 'inlineInstitution']: annotate(result[key])
    for category, item in result['categories'].items():
        polygon = next(child for child in item['children'] if child['tag'] == 'polygon')
        coords = [float(value) for value in polygon['attrs']['points'].split()]
        xs, ys = coords[::2], coords[1::2]
        item['bounds'] = {'x': min(xs), 'y': min(ys), 'width': max(xs)-min(xs), 'height': max(ys)-min(ys)}
    # Remove example institution/person names: templates carry geometry only.
    for key in ['institution', 'inlineInstitution', 'rootLabel']:
        def clear_text(item):
            # This is a fixed UI unit, not an example staffing fact.
            if item.get('attrs', {}).get('data-glyph-part') == 'staff-person': return
            item.pop('text', None)
            for child in item.get('children', []):
                clear_text(child)
        clear_text(result[key])
    return result


def main():
    """命令行入口：从设计稿 SVG 提取事件与推演图元规格并输出至 `src/design/glyphs/artwork.json`。"""
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('source', type=Path)
    parser.add_argument('--out', type=Path, default=Path(__file__).resolve().parents[1] / 'src/design/glyphs/artwork.json')
    args = parser.parse_args()
    args.out.parent.mkdir(parents=True, exist_ok=True)
    args.out.write_text(json.dumps(extract(args.source), ensure_ascii=False, separators=(',', ':')) + '\n')


if __name__ == '__main__':
    main()
