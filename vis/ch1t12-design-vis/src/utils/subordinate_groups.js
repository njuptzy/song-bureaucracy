// 下级机构虚拟分组。三司下级机构原按职能分入“三部与本司”等五个虚拟分组，
// 现已取消：三司的下级机构直接挂在三司之下。层级视图仍保留通用的分组处理，
// 以后若要为某个机构重新分组，在这里返回分组名即可。

export function subordinateGroupId(parentId, group) {
  return `subordinate-group:${parentId}:${group}`;
}

export function subordinateGroupFor() {
  return null;
}

export function buildSubordinateGroupNodes() {
  return null;
}
