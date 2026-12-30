import antd from "antd/package.json" with { type: "json" };

export const minimumAntd = antd.version === "5.0.0";
export const semanticPopup = Number(antd.version.split(".")[1]) >= 25;
