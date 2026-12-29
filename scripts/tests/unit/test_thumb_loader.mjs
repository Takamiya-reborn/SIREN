// 侧栏缩略图文件名匹配单测。
import { suite } from "../helpers/suite.mjs";
import { resolveShipyardIconName } from "../../../src/mobile/thumbLoader.js";

const { eq, section, finish } = suite("侧栏缩略图匹配");

section("resolveShipyardIconName 大小写、双形态与 _asmr 回退");
{
  const iconMap = new Map([
    ["nuomandi_2", "nuomandi_2"],
    ["lafeiii_3", "lafeiII_3"],
    ["yunlong_2", "yunlong_2"],
    ["hu_2", "hu_2"],
  ]);
  eq("精确小写命中", resolveShipyardIconName("nuomandi_2", iconMap), "nuomandi_2");
  eq("大小写不敏感还原原文件名", resolveShipyardIconName("lafeiII_3", iconMap), "lafeiII_3");
  eq("双形态基底缺失时回退 alt 名", resolveShipyardIconName("yunlong_3", iconMap, "yunlong_2"), "yunlong_2");
  eq("ASMR 变体剥离 _asmr 后缀命中", resolveShipyardIconName("hu_2_asmr", iconMap), "hu_2");
  eq("不存在返回 null", resolveShipyardIconName("not_exist", iconMap), null);
}

finish();
