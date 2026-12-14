// 宋历相邻两日只有 1 / (26 × 32) 年；仅用浮点误差容限判定相等。
export const MOMENT_EPS = 1e-6;

export const isStructural = tr => tr.shape !== "duty" && tr.shape !== "duty_shared";
