// 三司沿革图的层级树（嵌套版与 SplitStreams 版共用）。同一节点内的几个实体须前后相接（如三司与总计司、盐铁与左计司），共用一条子带。
// head：有下级时，本机构自身所占的顶层厚度；leaf：无下级时的子带厚度。
const node = (titles, children = [], extra = {}) => ({ titles: [].concat(titles), children, ...extra });
const grouped = (group, items) => items.map((item) => ({ ...item, group }));
export const TREE = node(["三司", "总计司"], [
  ...grouped("三部", [
  node(["盐铁", "左计司"], [node("盐铁凭由司"), node(["三司盐铁勾院", "左计勾院"])]),
  node("度支", [
    node("度支凭由司"), node("发运案"), node("百官案", [node("药蜜库")]), node("骑案"), node("斛斗案"), node("三司度支勾院"),
  ]),
  node(["户部", "右计司"], [
    node("户部凭由司"), ...["衣料案", "两税案", "夏税案", "秋税案", "修造案", "曲案", "衣粮案", "上供案", "东上供案", "西上供案", "竹木案", "仓案"]
      .map((title) => node(title)),
    node(["三司户部勾院", "右计勾院"]),
  ]),
  ]),
  ...grouped("勾院", [node("盐铁、户部勾院"), node(["三司勾院", "三司都勾院"])]),
  ...grouped("子司", [
  node("三司开拆司", ["发放司", "勾凿司", "催驱司", "受事司", "帐籍司"].map((title) => node(title))),
  node("三司都磨勘司", [node("主辖支收司"), node("拘收司")]),
  node(["三司都凭由司", "三司都理欠、凭由司"]),
  node(["征欠司", "蠲纳司", "三司都理欠司"]),
  node("提举三司帐司、勾院磨勘司", [node("印司"), node("知杂司")]),
  node(["勾簿司", "三司承受御宝凭由司"]),
  ...["三司衙司", "三司使厅", "三司推勘院", "课利司", "行在三司", "金耀门书库", "三司河渠司"].map((title) => node(title)),
  ]),
  ...grouped("库务", [
  node("左藏库", ["左藏钱库", "左藏金银库", "左藏丝绵库", "左藏生色匹帛、杂色匹帛库", "左藏南库", "左藏北库"].map((title) => node(title))),
  node(["粮料院", "马军粮料院"]), node("马步军粮料院"),
  node("步军粮料院"),
  node("东、西八作司", [node("东八作司"), node("西八作司")]),
  ...["祗候库", "布库", "在京斗秤务", "西染院", "作坊物料库", "京西河洛抽税竹木务", "事材场", "东西退材场",
    "东水碾磨务", "西水碾磨务", "大通门水磨务", "弓弩院"].map((title) => node(title)),
  ]),
  ...grouped("市易", [node("都提举市易司", ["诸路州军市易务", "在京市易东务上界", "抵当所"].map((title) => node(title)))]),
], { trunk: true });

// 同一色系内按分组略调色相：[有下级者的顶层, 一级子带, 二级子带, 三级子带]
export const GROUP_FILL = {
  三部: ["#852720", "#9b3a2f", "#b0564a", "#c07266"],
  勾院: ["#8d3027", "#a0463a", "#b35e51", "#c3786c"],
  子司: ["#80302a", "#98463b", "#ad6155", "#bd7b70"],
  库务: ["#8a3a24", "#a2513a", "#b56b52", "#c4846c"],
  市易: ["#7a3f28", "#93563d", "#a86f56", "#b98870"],
};
export const GROUP_GAP = 4;

export function headHeight(item) {
  if (item.trunk) return 30;
  if (!item.children.length) return item.depth >= 2 ? 9.5 : 11;
  return item.depth === 1 && ["盐铁", "度支", "户部"].includes(item.titles[0]) ? 17 : 13;
}
